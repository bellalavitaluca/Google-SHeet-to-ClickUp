# Sheets ↔ ClickUp Sync

A Google Sheets add-on that keeps a ClickUp list (or a saved ClickUp view) in
sync with a tab of your spreadsheet — in both directions. Built as a Google
Apps Script project, so it runs inside your Google Workspace account with no
server, no hosting bill, and no third party holding your ClickUp token.

It is a working equivalent of the commercial "ClickUp to Sheets" add-on:
list syncs, view syncs, scheduled syncs, two-way editing, live sync via
webhook, and a time-tracking export.

## What it does

| Feature | Behaviour |
| --- | --- |
| **List sync** | A ClickUp list becomes a sheet tab. One row per task, one column per field. |
| **View sync** | Same, but sourced from a saved ClickUp view, so its filters and sort decide what lands in the sheet. |
| **Two-way sync** | Edit a cell, and the change is pushed back to ClickUp about a minute later. |
| **Scheduled sync** | Hourly, every 3/6 hours, or daily — runs whether or not the file is open. |
| **Live sync** | A ClickUp webhook posts task events to the script's web app; the sheet catches up within a minute. |
| **Custom fields** | Every writable ClickUp field type: text, number, currency, date, checkbox, dropdown, labels, users, task relations, rating. |
| **Conflict handling** | Per field, not per row. When both sides changed, your chosen policy decides and the cell is highlighted. |
| **New rows → new tasks** | Type a row with no Task ID and it is created in ClickUp on the next sync. |
| **Time export** | Time entries for a date range into their own tab, on demand or weekly/monthly. |

## How the two-way sync works

Each row carries a hidden snapshot of its values as of the last time the sheet
and ClickUp agreed. On every sync the engine compares three versions of each
field — the snapshot, the cell now, and ClickUp now — and can therefore tell
*who* changed *what*:

| Snapshot | Sheet | ClickUp | Result |
| --- | --- | --- | --- |
| `Open` | `Done` | `Open` | pushed to ClickUp |
| `Open` | `Open` | `Done` | pulled into the sheet |
| `Open` | `Done` | `Done` | nothing to do |
| `Open` | `Done` | `Blocked` | conflict — policy decides, cell highlighted amber |

The policies are **ClickUp wins** (default), **Sheet wins**, and **Most recent
wins**. Read-only fields (formulas, rollups, tracked time, task URL) are always
restored from ClickUp if someone types over them.

## Setup

See [docs/SETUP.md](docs/SETUP.md) for the full walkthrough. In short:

```bash
npm install
npx clasp login
npx clasp create --type sheets --title "Sheets ClickUp Sync" --rootDir src
npm run push
```

Then open the spreadsheet → **Extensions → Apps Script → Deploy** for live
sync, and **ClickUp Sync → Open sidebar** in the sheet to connect your token.

## Layout

```
src/
  Code.js            Menu, sidebar, and the API the sidebar calls
  Config.js          Constants: endpoints, limits, property keys
  Auth.js            ClickUp token storage and workspace selection
  ClickUpClient.js   HTTP client: rate limiting, retries, endpoints
  Schema.js          Which columns a sync has, built-in and custom
  FieldCodec.js      ClickUp JSON ↔ cell values, per field type   (pure)
  RowState.js        Snapshots, three-way diff, conflict policy    (pure)
  SheetIO.js         All range reads and writes, formatting, flags
  SyncConfig.js      Per-file sync definitions + cross-file index
  SyncEngine.js      The sync pass itself
  Triggers.js        Scheduled, edit and resume triggers
  LiveSync.js        ClickUp webhooks and the web app endpoint
  TimeExport.js      Time-entry export
  Sidebar.html       Sidebar markup  (+ Stylesheet.html, JavaScript.html)
tests/               Node tests for the pure logic
```

`FieldCodec` and `RowState` hold the rules that are easy to get subtly wrong,
so they are free of Apps Script services and covered by tests:

```bash
npm test
```

## Limits worth knowing

- **Live sync is near-instant, not instant.** Apps Script cannot run arbitrary
  code from a web app request against a specific spreadsheet, so the webhook
  enqueues and a one-minute trigger applies the change.
- **Apps Script cannot read request headers**, so ClickUp's `X-Signature` HMAC
  is unavailable. A high-entropy secret in the webhook URL takes its place, and
  every event is re-read from the ClickUp API before it is trusted.
- **Execution time.** A run stops at 4.5 minutes, saves its place, and resumes
  from a one-off trigger. Very large lists take a couple of passes to settle.
- **Latest Comment costs one API call per task**, so it is off by default and
  capped at 250 tasks per run when switched on.
- **Rate limit.** The client self-throttles to 90 requests/minute, under
  ClickUp's 100/minute per token.
- **Exporting other people's time entries** requires workspace-admin rights in
  ClickUp; without them the export covers only the connected user.
