# WhatsApp connector for Claude

An MCP server that lets Claude **read and reply to WhatsApp messages** through the official
[WhatsApp Business Cloud API](https://developers.facebook.com/docs/whatsapp/cloud-api) (Meta).
Add it to Claude as a custom connector and ask things like:

> "Who messaged me on WhatsApp today?" · "Reply to Maria that the order is ready for pickup" ·
> "Send the `order_update` template to +44 7700 900123 with her name"

## How it fits together

```
 WhatsApp user ──► Meta Cloud API ──(webhook POST /webhook)──► this server ──► inbox (data/messages.json)
                                                                   ▲   │
 Claude (web / desktop / Cowork) ──(MCP  POST /mcp)────────────────┘   └──► Graph API /messages (send)
```

One process serves both endpoints: `/webhook` receives incoming messages from Meta, `/mcp` is what
Claude talks to. WhatsApp's API has no "read history" call, so the inbox holds every message received
since the webhook was connected plus everything Claude sends.

## Tools

| Tool | What it does |
|---|---|
| `whatsapp_list_chats` | Conversations, unread counts, and whether the 24h window is open |
| `whatsapp_get_messages` | Read one conversation (paged) |
| `whatsapp_search_messages` | Full-text search across the inbox |
| `whatsapp_send_text` | Free-form text, optional quote-reply and link preview |
| `whatsapp_send_template` | Approved template with `{{1}}…` parameters (for contacts outside the 24h window) |
| `whatsapp_send_media` | Image / video / audio / document / sticker by public URL |
| `whatsapp_send_buttons` | Up to 3 quick-reply buttons |
| `whatsapp_send_reaction` | Emoji reaction on a message |
| `whatsapp_mark_as_read` | Blue ticks + clears unread |
| `whatsapp_list_templates` | Templates on your WhatsApp Business Account |
| `whatsapp_get_media` | Metadata + short-lived URL for an incoming attachment |
| `whatsapp_get_business_profile` | Your number, verified name, quality rating, profile |

> **The 24-hour rule.** WhatsApp only allows free-form messages to someone who wrote to you in the last
> 24 hours. Otherwise you must send an approved template. `whatsapp_list_chats` shows 🟢/⚪ for each chat,
> and a blocked send returns a hint telling Claude to use a template.

## Setup

### 1. Meta / WhatsApp side (≈15 min)
1. Create an app at <https://developers.facebook.com/apps> → type **Business** → add the **WhatsApp** product.
2. In **WhatsApp → API Setup** copy the **Phone number ID** and **WhatsApp Business Account ID**.
   You can start with Meta's free test number (add your own phone as an allowed recipient) and add a real number later.
3. Create a permanent token: **Business Settings → Users → System users → Add** → *Generate token* for your app
   with `whatsapp_business_messaging` and `whatsapp_business_management`. (The 24h token on the API Setup page is fine for a first test.)
4. **App settings → Basic → App secret** → copy it.

### 2. Run the server
It needs a public HTTPS URL (Meta must reach `/webhook`; Claude's cloud must reach `/mcp`).
Any Node host works — Render, Railway, Fly.io, a VPS, or Cloud Run.

```bash
cp .env.example .env      # fill in the values
npm install && npm run build
npm run start:http        # listens on $PORT
```
or with Docker:
```bash
docker build -t whatsapp-mcp .
docker run -p 3000:3000 --env-file .env -v wa-data:/data whatsapp-mcp
```
Mount a persistent volume on `DATA_DIR` so the inbox survives restarts.

For a quick local try, expose it with `cloudflared tunnel --url http://localhost:3000` or `ngrok http 3000`.

### 3. Connect the webhook
In **WhatsApp → Configuration → Webhook**: Callback URL `https://YOUR-HOST/webhook`, Verify token = your
`WHATSAPP_WEBHOOK_VERIFY_TOKEN` → **Verify and save**, then subscribe to the **messages** field.

### 4. Add it to Claude
**Settings → Connectors → Add custom connector**, URL:
```
https://YOUR-HOST/mcp/YOUR_MCP_AUTH_TOKEN
```
(the token in the path is the password — keep the URL private). Clients that support headers can instead
use `https://YOUR-HOST/mcp` with `Authorization: Bearer YOUR_MCP_AUTH_TOKEN`.

**Claude Desktop, local only (stdio):**
```json
{
  "mcpServers": {
    "whatsapp": {
      "command": "node",
      "args": ["/absolute/path/to/whatsapp-mcp-server/dist/index.js"],
      "env": {
        "WHATSAPP_ACCESS_TOKEN": "…",
        "WHATSAPP_PHONE_NUMBER_ID": "…",
        "WHATSAPP_BUSINESS_ACCOUNT_ID": "…",
        "DATA_DIR": "/absolute/path/to/data"
      }
    }
  }
}
```
In stdio mode, set `WEBHOOK_PORT` (plus the app secret / verify token) to also receive messages locally,
or point `DATA_DIR` at the same folder a hosted webhook instance writes to.

## Security
- Always set `MCP_AUTH_TOKEN` — without it anyone with the URL can message people as your business.
- Always set `WHATSAPP_APP_SECRET` — incoming webhooks are then verified with `X-Hub-Signature-256`.
- `messages.json` contains your customers' messages; treat the data volume as personal data (GDPR).

## Development
```bash
npm test     # builds, then runs an end-to-end test against a fake Graph API
npx @modelcontextprotocol/inspector node dist/index.js
```

## Limits
- Business API only: this connects a **WhatsApp Business number**, not your personal WhatsApp app chats
  (Meta offers no official API for personal accounts).
- History starts when the webhook is connected; older chats are not importable.
