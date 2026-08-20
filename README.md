# Sheets ↔ ClickUp Sync

A real Google Workspace add-on — TypeScript on Cloud Run, no Apps Script —
that keeps a ClickUp list or saved view in two-way sync with a tab of a Google
Sheet.

It does what the commercial "ClickUp to Sheets" add-on does, but it is your
code: versioned, tested, deployed from CI, and running in your own project with
your own database.

```
Google Sheets  ──add-on card actions──▶  Cloud Run (this service)  ──▶  ClickUp API
      ▲                                          │   ▲
      └──────────Sheets API writes───────────────┘   └──webhooks (HMAC verified)
                                          Postgres: syncs, row snapshots, events
```

## What it does

| Feature | Behaviour |
| --- | --- |
| **List sync** | A ClickUp list becomes a sheet tab: one row per task, one column per field. |
| **View sync** | Same, from a saved ClickUp view, so its filters decide what lands in the sheet. |
| **Two-way sync** | Edit a cell and the change is pushed back to ClickUp. |
| **Scheduled sync** | Every 15 min, hourly, 3h, 6h, or daily — runs whether or not the file is open. |
| **Live sync** | ClickUp webhooks, signature-verified, applied within seconds. |
| **Custom fields** | Every writable ClickUp type: text, number, currency, date, checkbox, dropdown, labels, users, task relations, rating. |
| **Conflict handling** | Per field, not per row. Contested cells are highlighted amber with a note. |
| **New rows → new tasks** | A row with no Task ID becomes a ClickUp task on the next sync. |
| **Time export** | Time entries for a date range into their own tab. |

## How two-way sync decides

Postgres keeps a snapshot of each row as of the last time the sheet and ClickUp
agreed. Comparing three versions of every field attributes each change to a
side, so only genuinely contested fields reach the conflict policy:

| Snapshot | Sheet | ClickUp | Result |
| --- | --- | --- | --- |
| `Open` | `Done` | `Open` | pushed to ClickUp |
| `Open` | `Open` | `Done` | pulled into the sheet |
| `Open` | `Done` | `Done` | nothing to do |
| `Open` | `Done` | `Blocked` | conflict — policy decides, cell highlighted |

Policies: **ClickUp wins** (default), **Sheet wins**, **Most recent wins**.
Read-only fields (formulas, rollups, tracked time, task URL) are restored from
ClickUp if someone types over them.

The snapshot lives in the database rather than a hidden column, so the sheet
stays clean and deleting a column cannot corrupt the sync state.

## What changed by dropping Apps Script

Worth being precise about, because it is not all upside.

**Better**

- **Real webhook verification.** ClickUp signs each delivery with an HMAC in
  `X-Signature`. Apps Script never sees request headers, so it cannot check it.
  Here every delivery is verified before it is trusted.
- **No execution limit.** Apps Script stops at ~6 minutes; a large list took
  several passes to settle. A Cloud Run request finishes the job.
- **Testable.** 139 tests, including the whole conflict matrix, every custom
  field type, and the server's auth guards. The Apps Script build could only
  really be tested by running it against a live spreadsheet.
- **Correct time zones.** Sheets serial dates are wall-clock in the
  spreadsheet's zone. Apps Script hid the conversion; here it is explicit,
  daylight-saving aware, and covered by tests.
- **One deployment serves every file and user**, with a real database, run
  history, and structured logs.

**Worse**

- **No `onEdit`.** This is the real cost. Apps Script gets told the moment
  someone types in a cell. The Sheets API has no change feed, so a hand edit is
  noticed by polling Drive's `modifiedTime` — one cheap metadata call per sync
  per tick, and a full sync only when it actually moved. Sheet → ClickUp is
  therefore as fast as the poll interval (2 minutes by default), where Apps
  Script managed about one minute.
- **Cards, not HTML.** A Workspace add-on served over HTTP renders Google's
  Card JSON. The layout carries over; pixel-level styling does not.
- **It needs infrastructure**: a Cloud Run service, a Postgres database, three
  Cloud Scheduler jobs, and a GCP project. Roughly $0–15/month at this size.
- **Background syncs need a second consent.** Card actions borrow the
  short-lived token Google attaches to each request; scheduled and webhook runs
  have no request to borrow from, so the user grants offline access once. Until
  they do, the add-on shows "Action needed" against those features.

## Layout

```
src/
  index.ts            Cloud Run entrypoint
  server.ts           Routes: add-on, webhooks, OAuth callback, jobs
  config.ts           Environment, validated at boot
  addon/              Card JSON: widgets, cards, event parsing, action dispatch
  auth/               Add-on request verification, offline grant, sessions
  clickup/            Typed API client: rate limiting, retries, paging
  sheets/             Sheets + Drive access, grid parsing, formatting
  sync/               schema · fieldCodec · rowState · reconcile · push · engine
  jobs/               Scheduled, live-drain and edit-poll runners
  store/              Postgres pool, migrations, repositories
legacy/apps-script/   The earlier Apps Script build, kept as a reference
```

The sync's decision-making (`reconcile`) is a pure function: given what the
sheet holds, what ClickUp holds, and what they last agreed on, it returns the
final grid, the pushes, the creations, and the conflicts. All the IO lives in
`engine.ts` around it.

## Running it

```bash
npm install
cp .env.example .env      # fill it in
npm run migrate
npm run dev
npm test
```

Deployment — Cloud Run, the add-on manifest, Cloud Scheduler, and the two OAuth
setups — is in **[docs/DEPLOY.md](docs/DEPLOY.md)**.

## Status

The sync core, API clients, card rendering, and route guards are covered by
tests and run clean. The service has **not yet been deployed against a live
Google Workspace add-on deployment or a real ClickUp workspace** — the first
deploy is where the response-envelope shape and the ClickUp webhook secret
field want checking against live behaviour. `docs/DEPLOY.md` flags both.
