# Deploying

About an hour the first time. You need a Google Cloud project, a Google
Workspace account, and a ClickUp account.

Throughout, `PROJECT` is your GCP project id and `REGION` a region near you
(`europe-west1` for Italy).

## 1. Database

Any Postgres 13+ works — Cloud SQL, Neon, Supabase, or your own.

```bash
export DATABASE_URL='postgresql://user:pass@host:5432/clickup_sync'
npm install
npm run migrate
```

The service also runs migrations at boot, so a deploy and its schema change
land together. Set `RUN_MIGRATIONS_ON_BOOT=false` if you would rather run them
yourself in CI.

## 2. Secrets

```bash
openssl rand -base64 32   # ENCRYPTION_KEY — encrypts ClickUp tokens at rest
openssl rand -hex 32      # SCHEDULER_TOKEN — guards the /jobs/* endpoints
```

Losing `ENCRYPTION_KEY` means every stored ClickUp token becomes unreadable and
users have to reconnect. Keep it in Secret Manager, not in the image.

## 3. Deploy the service

```bash
gcloud run deploy clickup-sync \
  --source . \
  --region "$REGION" \
  --allow-unauthenticated \
  --cpu-boost \
  --no-cpu-throttling \
  --min-instances=1 \
  --set-secrets=ENCRYPTION_KEY=clickup-sync-key:latest,SCHEDULER_TOKEN=clickup-sync-scheduler:latest \
  --set-env-vars=PUBLIC_URL=https://PLACEHOLDER,DATABASE_URL=...,GOOGLE_PROJECT_ID=$PROJECT,ADDON_SERVICE_ACCOUNT_EMAIL=...
```

`--allow-unauthenticated` is required: ClickUp's webhooks and Google's add-on
requests both arrive without a Google identity of the Cloud Run kind. Every
route does its own check — add-on requests must carry a Google-signed ID token
for your service account, webhooks must carry a valid HMAC, and `/jobs/*` needs
the scheduler token.

`--no-cpu-throttling --min-instances=1` is what makes live sync land in seconds
rather than up to a minute. Without it, work scheduled after a response may not
run until the next request, and the every-minute drain job becomes the floor.

Take the service URL it prints and redeploy with `PUBLIC_URL` set to it exactly
(no trailing slash). Webhook endpoints and the OAuth redirect are derived from
it, so a mismatch breaks both.

## 4. OAuth client for background sync

Card actions use the short-lived token Google attaches to each add-on request.
Scheduled and webhook-driven syncs have no request to borrow from, so they need
an offline grant.

1. **APIs & Services → Credentials → Create credentials → OAuth client ID →
   Web application.**
2. Authorised redirect URI: `https://YOUR-SERVICE-URL/oauth/google/callback`.
3. Put the id and secret into `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`.
4. On the OAuth consent screen, choose **Internal** while this is for your own
   Workspace domain. Internal apps skip Google's verification review entirely,
   which is the main reason to start here rather than in public mode.

## 5. Enable the APIs and publish the add-on

```bash
gcloud services enable \
  sheets.googleapis.com drive.googleapis.com gsuiteaddons.googleapis.com \
  run.googleapis.com cloudscheduler.googleapis.com --project "$PROJECT"
```

Give the Workspace Add-ons service agent permission to call your service, then
create the deployment:

```bash
# Substitute your service URL into the manifest first.
sed -i "s|PUBLIC_URL|https://YOUR-SERVICE-URL|g" deploy/addon-deployment.json

gcloud workspace-add-ons deployments create clickup-sync \
  --deployment-file=deploy/addon-deployment.json --project "$PROJECT"

gcloud workspace-add-ons deployments install clickup-sync --project "$PROJECT"
```

`deployments install` installs it for you alone, which is what you want while
testing. Open any spreadsheet and the add-on appears in the right side panel.

Find the service account Google signs add-on requests with — it is shown on the
deployment, and looks like
`service-PROJECTNUMBER@gcp-sa-gsuiteaddons.iam.gserviceaccount.com` — and set
it as `ADDON_SERVICE_ACCOUNT_EMAIL`. Requests from anything else are refused.

> **Check on first deploy.** Google's response envelope for HTTP add-ons is the
> `renderActions` wrapper in `src/addon/responses.ts`. If cards do not render,
> that file is the single place to adjust — the card payloads themselves are
> standard. Nothing else in the codebase repeats the shape.

## 6. Scheduler

```bash
./deploy/cloud-scheduler.sh https://YOUR-SERVICE-URL "$SCHEDULER_TOKEN" "$REGION"
```

Three jobs:

| Job | Default | What it governs |
| --- | --- | --- |
| `drain-live` | every minute | Floor for how long a ClickUp change can take to reach the sheet |
| `run-due` | every 5 minutes | Wakes syncs whose cadence has come round |
| `poll-edits` | every 2 minutes | How long a hand edit takes to reach ClickUp |

Tighten `poll-edits` if sheet edits should propagate faster; each tick costs one
Drive metadata call per two-way sync.

## 7. Connect and sync

1. Open a spreadsheet, open the add-on.
2. Paste a ClickUp personal API token — avatar → **Settings** → **Apps** →
   **API Token** → Generate. It is encrypted before it is stored.
3. Pick a workspace if you belong to more than one.
4. **Authorise background sync** — the one-time offline grant. Until this is
   done, scheduled and live sync show **Action needed**.
5. **+ List sync**, pick a space and a list, choose direction and cadence.

## Going public later

The build is multi-tenant already: every row hangs off an account, and nothing
assumes a single user. To open it up:

1. **ClickUp OAuth** instead of pasted tokens. Set `CLICKUP_CLIENT_ID` /
   `CLICKUP_CLIENT_SECRET`; the client already sends OAuth tokens as a Bearer
   and connections carry an `auth_mode`.
2. **Narrow the Google scopes.** Swap `spreadsheets` for `drive.file`, which is
   non-sensitive but grants access only to files the user opens with the add-on
   — so you must handle the per-file scope request. This is the single biggest
   lever on how painful verification is.
3. **OAuth verification**, and a security assessment if you keep any restricted
   scope. Budget weeks, and money if an assessment is required.
4. **Marketplace listing**, billing, and a trial. The add-on already renders a
   status area where a trial banner naturally sits.
5. **Per-account rate limiting.** The limiter is per-process today, which is
   fine for one workspace and not for many.

## Troubleshooting

**Cards do not render.** See the response-envelope note in step 5.

**"Add-on identity token failed verification."** `PUBLIC_URL` does not match the
URL in the deployment manifest, or `ADDON_SERVICE_ACCOUNT_EMAIL` is wrong.

**Live sync will not turn on.** ClickUp returns the webhook signing secret only
at creation. If it comes back without one, the code deletes the webhook rather
than accepting unverifiable deliveries — check the response shape against
ClickUp's current API if this happens.

**A hand edit did not sync.** Edits are noticed through Drive's `modifiedTime`.
There is a known ~1 second window right after a sync writes to the sheet where
an edit can be absorbed into the timestamp we record and go unnoticed until the
next edit or scheduled run.

**"Background sync needs Google authorisation."** The offline grant is missing
or was revoked. Re-authorise from the add-on.

**Everything is slow.** Check `sync_runs` — it holds a row per run with stats
and errors.
