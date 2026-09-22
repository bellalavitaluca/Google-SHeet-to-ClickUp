#!/usr/bin/env node
import crypto from "node:crypto";
import express, { type Request, type Response, type NextFunction } from "express";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { SERVER_NAME, SERVER_VERSION, loadConfig, type Config } from "./constants.js";
import { WhatsAppClient } from "./services/whatsapp-client.js";
import { MessageStore } from "./services/store.js";
import { handleWebhook, verifySignature } from "./services/webhook.js";
import { registerTools } from "./tools/index.js";

function buildServer(client: WhatsAppClient, store: MessageStore): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION });
  registerTools(server, client, store);
  return server;
}

function safeEqual(a: string, b: string): boolean {
  const ha = crypto.createHash("sha256").update(a).digest();
  const hb = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

/** Mount GET/POST /webhook — the endpoint Meta calls with incoming WhatsApp messages. */
function mountWebhook(app: express.Express, config: Config, store: MessageStore): void {
  app.get("/webhook", (req, res) => {
    const mode = req.query["hub.mode"];
    const token = String(req.query["hub.verify_token"] ?? "");
    const challenge = String(req.query["hub.challenge"] ?? "");
    if (mode === "subscribe" && config.webhookVerifyToken && safeEqual(token, config.webhookVerifyToken)) {
      res.type("text/plain").send(challenge);
    } else {
      res.sendStatus(403);
    }
  });

  app.post("/webhook", express.raw({ type: "*/*", limit: "2mb" }), async (req, res) => {
    const raw = req.body as Buffer;
    if (config.appSecret && !verifySignature(raw, req.header("x-hub-signature-256"), config.appSecret)) {
      res.sendStatus(401);
      return;
    }
    try {
      const n = await handleWebhook(JSON.parse(raw.toString("utf8")), store);
      if (n) console.error(`[webhook] stored ${n} message(s)`);
      res.sendStatus(200);
    } catch (e) {
      console.error("[webhook] failed:", e);
      res.sendStatus(200); // acknowledge anyway so Meta does not retry a malformed payload forever
    }
  });
}

async function runHttp(config: Config, client: WhatsAppClient, store: MessageStore): Promise<void> {
  const app = express();
  mountWebhook(app, config, store);

  app.get("/health", (_req, res) => {
    res.json({ ok: true, name: SERVER_NAME, version: SERVER_VERSION });
  });

  // MCP endpoint auth: "Authorization: Bearer <MCP_AUTH_TOKEN>" or the token as a URL path segment
  // (/mcp/<token>) for clients such as Claude custom connectors that only take a URL.
  const auth = (req: Request, res: Response, next: NextFunction) => {
    if (!config.mcpAuthToken) return next();
    const bearer = req.header("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
    const pathToken = String(req.params.token ?? "");
    if (safeEqual(bearer, config.mcpAuthToken) || safeEqual(pathToken, config.mcpAuthToken)) return next();
    res.status(401).json({ jsonrpc: "2.0", error: { code: -32001, message: "Unauthorized" }, id: null });
  };

  const handleMcp = async (req: Request, res: Response) => {
    // Stateless: a fresh server + transport per request.
    const server = buildServer(client, store);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  };
  const methodNotAllowed = (_req: Request, res: Response) => {
    res.status(405).set("Allow", "POST").json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed" }, id: null });
  };

  app.post(["/mcp", "/mcp/:token"], express.json({ limit: "1mb" }), auth, handleMcp);
  app.get(["/mcp", "/mcp/:token"], methodNotAllowed);
  app.delete(["/mcp", "/mcp/:token"], methodNotAllowed);

  app.listen(config.port, () => {
    console.error(`${SERVER_NAME} listening on :${config.port}  (MCP: /mcp  webhook: /webhook)`);
    if (!config.mcpAuthToken) console.error("WARNING: MCP_AUTH_TOKEN is not set — anyone who finds this URL can send WhatsApp messages as you.");
    if (!config.appSecret) console.error("WARNING: WHATSAPP_APP_SECRET is not set — webhook signatures are not verified.");
  });
}

async function runStdio(config: Config, client: WhatsAppClient, store: MessageStore): Promise<void> {
  // Optional: also receive webhooks while running locally (e.g. behind ngrok / cloudflared).
  const webhookPort = process.env.WEBHOOK_PORT;
  if (webhookPort) {
    const app = express();
    mountWebhook(app, config, store);
    app.listen(parseInt(webhookPort, 10), () => console.error(`webhook receiver on :${webhookPort}/webhook`));
  }
  await buildServer(client, store).connect(new StdioServerTransport());
  console.error(`${SERVER_NAME} running on stdio`);
}

async function main(): Promise<void> {
  const config = loadConfig();
  if (!config.accessToken || !config.phoneNumberId) {
    console.error("WARNING: WHATSAPP_ACCESS_TOKEN / WHATSAPP_PHONE_NUMBER_ID not set — send tools will return a configuration error.");
  }
  const store = new MessageStore(config.dataDir);
  await store.load();
  const client = new WhatsAppClient(config);
  if (config.transport === "http") await runHttp(config, client, store);
  else await runStdio(config, client, store);
}

main().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});
