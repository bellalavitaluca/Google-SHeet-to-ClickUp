// End-to-end: starts a fake Graph API, runs the server in HTTP mode, drives it over MCP and the webhook.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const PORT = 3977, GRAPH_PORT = 3978, TOKEN = "test-mcp-token", SECRET = "app-secret";
const sent = [];
let graph, proc, dataDir;

before(async () => {
  graph = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      if (req.url.includes("/PHONE_ID/messages")) {
        const b = JSON.parse(body);
        sent.push(b);
        if (b.status === "read") return res.end(JSON.stringify({ success: true }));
        if (b.to === "10000000000") {
          res.statusCode = 400;
          return res.end(JSON.stringify({ error: { message: "Re-engagement message", code: 131047 } }));
        }
        return res.end(JSON.stringify({ messaging_product: "whatsapp", contacts: [{ input: b.to, wa_id: b.to }], messages: [{ id: `wamid.OUT${sent.length}` }] }));
      }
      if (req.url.includes("/WABA_ID/message_templates"))
        return res.end(JSON.stringify({ data: [{ name: "hello_world", status: "APPROVED", language: "en_US", category: "UTILITY", components: [{ type: "BODY", text: "Hello {{1}}" }] }] }));
      res.statusCode = 404;
      res.end(JSON.stringify({ error: { message: "not found", code: 100 } }));
    });
  }).listen(GRAPH_PORT);

  dataDir = mkdtempSync(path.join(tmpdir(), "wa-"));
  proc = spawn("node", ["dist/index.js"], {
    env: { ...process.env, TRANSPORT: "http", PORT: String(PORT), WHATSAPP_ACCESS_TOKEN: "x", WHATSAPP_PHONE_NUMBER_ID: "PHONE_ID",
      WHATSAPP_BUSINESS_ACCOUNT_ID: "WABA_ID", WHATSAPP_GRAPH_BASE_URL: `http://127.0.0.1:${GRAPH_PORT}`, WHATSAPP_APP_SECRET: SECRET,
      WHATSAPP_WEBHOOK_VERIFY_TOKEN: "verify-me", MCP_AUTH_TOKEN: TOKEN, DATA_DIR: dataDir },
    stdio: ["ignore", "ignore", "pipe"],
  });
  await new Promise((r) => proc.stderr.on("data", (d) => d.toString().includes("listening") && r()));
});

after(() => { proc?.kill(); graph?.close(); rmSync(dataDir, { recursive: true, force: true }); });

let rpcId = 0;
async function mcp(method, params, auth = `Bearer ${TOKEN}`, url = `/mcp`) {
  const res = await fetch(`http://127.0.0.1:${PORT}${url}`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(auth ? { authorization: auth } : {}) },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
  });
  return { status: res.status, body: await res.json() };
}
const call = async (name, args = {}) => (await mcp("tools/call", { name, arguments: args })).body.result;

async function webhook(payload, secret = SECRET) {
  const raw = JSON.stringify(payload);
  const sig = "sha256=" + crypto.createHmac("sha256", secret).update(raw).digest("hex");
  return fetch(`http://127.0.0.1:${PORT}/webhook`, { method: "POST", headers: { "content-type": "application/json", "x-hub-signature-256": sig }, body: raw });
}
const inbound = (id, from, text, name = "Maria") => ({
  object: "whatsapp_business_account",
  entry: [{ changes: [{ field: "messages", value: { contacts: [{ wa_id: from, profile: { name } }],
    messages: [{ id, from, timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body: text } }] } }] }],
});

test("rejects MCP calls without the auth token", async () => {
  assert.equal((await mcp("tools/list", {}, null)).status, 401);
  assert.equal((await mcp("tools/list", {}, "Bearer wrong")).status, 401);
});

test("accepts the token as a URL path segment", async () => {
  const r = await mcp("tools/list", {}, null, `/mcp/${TOKEN}`);
  assert.equal(r.status, 200);
  const names = r.body.result.tools.map((t) => t.name);
  for (const n of ["whatsapp_send_text", "whatsapp_send_template", "whatsapp_list_chats", "whatsapp_get_messages"]) assert.ok(names.includes(n), n);
});

test("webhook verification handshake", async () => {
  const ok = await fetch(`http://127.0.0.1:${PORT}/webhook?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=42`);
  assert.equal(await ok.text(), "42");
  const bad = await fetch(`http://127.0.0.1:${PORT}/webhook?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=42`);
  assert.equal(bad.status, 403);
});

test("webhook rejects bad signatures", async () => {
  assert.equal((await webhook(inbound("wamid.X", "447700900123", "hi"), "wrong")).status, 401);
});

test("inbound message -> inbox -> reply -> status update", async () => {
  assert.equal((await webhook(inbound("wamid.IN1", "447700900123", "Ciao! Is the order ready?"))).status, 200);
  await webhook(inbound("wamid.IN1", "447700900123", "Ciao! Is the order ready?")); // retry is de-duplicated

  const chats = await call("whatsapp_list_chats", { response_format: "json" });
  assert.equal(chats.structuredContent.total, 1);
  assert.equal(chats.structuredContent.chats[0].name, "Maria");
  assert.equal(chats.structuredContent.chats[0].unread, 1);
  assert.equal(chats.structuredContent.chats[0].window_open, true);

  const r = await call("whatsapp_send_text", { to: "+44 7700 900123", body: "Yes, ready for pickup!", reply_to_message_id: "wamid.IN1" });
  assert.ok(!r.isError, r.content[0].text);
  const last = sent.at(-1);
  assert.equal(last.to, "447700900123");
  assert.equal(last.text.body, "Yes, ready for pickup!");
  assert.equal(last.context.message_id, "wamid.IN1");

  const msgId = r.structuredContent.message_id;
  await webhook({ entry: [{ changes: [{ value: { statuses: [{ id: msgId, status: "read" }] } }] }] });

  const convo = await call("whatsapp_get_messages", { contact: "447700900123", response_format: "json" });
  assert.equal(convo.structuredContent.messages.length, 2);
  assert.equal(convo.structuredContent.messages[1].status, "read");

  await call("whatsapp_mark_as_read", { message_id: "wamid.IN1" });
  assert.equal(sent.at(-1).status, "read");
  assert.equal((await call("whatsapp_list_chats", { unread_only: true, response_format: "json" })).structuredContent.total, 0);

  const found = await call("whatsapp_search_messages", { query: "pickup", response_format: "json" });
  assert.equal(found.structuredContent.total, 1);
});

test("template with parameters builds the right payload", async () => {
  const r = await call("whatsapp_send_template", { to: "447700900999", template_name: "hello_world", language: "en_GB", body_parameters: ["Luca"] });
  assert.ok(!r.isError);
  assert.deepEqual(sent.at(-1).template, { name: "hello_world", language: { code: "en_GB" }, components: [{ type: "body", parameters: [{ type: "text", text: "Luca" }] }] });
});

test("closed 24h window returns an actionable hint", async () => {
  const r = await call("whatsapp_send_text", { to: "10000000000", body: "hello" });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /131047/);
  assert.match(r.content[0].text, /whatsapp_send_template/);
});

test("lists templates", async () => {
  const r = await call("whatsapp_list_templates", { response_format: "json" });
  assert.equal(r.structuredContent.templates[0].name, "hello_world");
  assert.equal(r.structuredContent.templates[0].body, "Hello {{1}}");
});
