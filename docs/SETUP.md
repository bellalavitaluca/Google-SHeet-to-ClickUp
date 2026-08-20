# Setup

Fifteen minutes end to end. You need a Google account that can create Apps
Script projects and a ClickUp account.

## 1. Get a ClickUp API token

In ClickUp: avatar (bottom left) → **Settings** → **Apps** → **API Token** →
**Generate**. Copy the `pk_…` value.

The token inherits your own ClickUp permissions — the add-on can see exactly
what you can see, nothing more. It is stored in Apps Script's *user* property
store, which is private to your Google account and never written into the
spreadsheet.

## 2. Create the Apps Script project

```bash
git clone https://github.com/bellalavitaluca/Google-SHeet-to-ClickUp.git
cd Google-SHeet-to-ClickUp
npm install
npx clasp login
```

**Option A — bound to one spreadsheet** (simplest; recommended to start):

```bash
npx clasp create --type sheets --title "Sheets ClickUp Sync" --rootDir src
npm run push
```

This creates a new spreadsheet with the script attached. Open it with
`npx clasp open --addon`, or from Google Drive.

**Option B — attach to a spreadsheet you already have:**

Open the spreadsheet → **Extensions → Apps Script**. Copy the script ID from
the URL, then:

```bash
cp .clasp.json.example .clasp.json
# paste the script ID into .clasp.json
npm run push
```

## 3. Connect ClickUp

Reload the spreadsheet. A **ClickUp Sync** menu appears → **Open sidebar**.
Grant the permissions Google asks for, paste your token, and pick a workspace
if you belong to more than one.

## 4. Create your first sync

**+ List sync** → pick a space → pick a list. Choose:

- **Direction** — Two-way, ClickUp → Sheet, or Sheet → ClickUp.
- **Schedule** — Manual, hourly, every 3/6 hours, or daily.
- **Include closed tasks / subtasks.**

The sync runs immediately and creates a tab named after the list.

**+ View sync** does the same from a saved ClickUp view, which is the way to
sync a filtered or cross-list set of tasks. A view sync needs a target list id
if you want new sheet rows to become ClickUp tasks — a view has no single home.

## 5. Enable live sync (optional)

Live sync needs a web app deployment so ClickUp has somewhere to post.

1. **Extensions → Apps Script → Deploy → New deployment.**
2. Type: **Web app**.
3. Execute as: **Me**.
4. Who has access: **Anyone**.
5. Deploy, and approve the warning about an unverified app — it is your own
   script.

Back in the sidebar, open a sync's **⚙ settings** and switch on **Live sync**.
That registers a ClickUp webhook pointing at the deployment, with a secret in
the URL. Turning it off deletes the webhook.

> "Anyone" access means the URL is reachable without a Google login — that is
> the only way an external service can call it. The endpoint does nothing
> without the secret, and it never returns data: it only enqueues a task id.

## 6. Time export (optional)

**Open time export** in the sidebar. Pick a range, a tab name, and optionally a
weekly (Monday 06:00) or monthly (1st, 06:00) schedule.

Reading other people's entries requires workspace-admin rights in ClickUp. Tick
**Only my own entries** if you do not have them.

## Working with the sheet

- **Do not delete or rename the hidden last column** (`__clickup_sync_state__`).
  It holds the per-row snapshot that makes two-way sync safe. If it is lost,
  the next sync treats ClickUp as the truth and refreshes every row.
- **Reordering and hiding columns is fine.** Columns are matched by their
  header text, not their position.
- **Amber cells with a note** are conflicts: both sides changed the same field
  since the last sync. The note says which policy resolved it.
- **Adding a row**: fill in at least the Task Name and leave Task ID blank. The
  next sync creates the task and fills in the id.
- **Read-only columns** (Task ID, Tracked, Latest Comment, ClickUp Link,
  formula and rollup fields) are restored from ClickUp if edited.

## Troubleshooting

**"Action needed" next to a feature.** A trigger is missing — usually after
copying the file, which does not copy triggers. Click **Fix what's missing**.

**Live sync says action needed.** There is no web app deployment yet, or it was
archived. Redeploy (step 5) and re-toggle live sync so the webhook picks up the
new URL.

**"ClickUp rejected the API token."** The token was revoked or regenerated.
Disconnect in the sidebar footer and reconnect with a fresh one.

**A sync reports "Partial".** It ran out of Apps Script execution time and
scheduled a continuation a minute later, or a field could not be written back.
The sync card shows the reason.

**A column will not push.** Some ClickUp field types are read-only through the
API (formula, rollup, automatic progress, attachment, location). They render
into the sheet but edits are reverted on the next sync.

**Two people editing at once.** The engine takes a document lock, so a second
sync waits rather than interleaving. If it waits more than 30 seconds it gives
up and reports that a sync is already running.
