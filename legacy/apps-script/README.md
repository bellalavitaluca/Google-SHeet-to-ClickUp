# Apps Script build (superseded)

The first version of this integration, written as a Google Apps Script editor
add-on with an HTML sidebar. It works, and it is kept here as a reference and a
fallback — but the project moved to a TypeScript service on Cloud Run, which is
what the root README describes.

Why it was replaced:

- Apps Script cannot read request headers, so ClickUp's `X-Signature` HMAC
  cannot be verified. Live sync had to rely on a secret in the URL.
- A 6-minute execution ceiling meant large lists synced across several passes.
- Almost none of it could be tested outside a live spreadsheet.

What it still does better: `onEdit`. Apps Script is told the moment someone
types in a cell, which no server-side integration can match — the replacement
polls Drive's `modifiedTime` instead.

Setup instructions for this build are in [SETUP.md](SETUP.md). Its own tests
run with `node --test tests/*.test.js` from this directory.
