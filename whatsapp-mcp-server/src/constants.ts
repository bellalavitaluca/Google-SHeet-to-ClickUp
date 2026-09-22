export const SERVER_NAME = "whatsapp-mcp-server";
export const SERVER_VERSION = "1.0.0";

/** Maximum characters returned in a single tool response before truncation. */
export const CHARACTER_LIMIT = 25000;

/** Maximum messages kept per conversation in the local inbox store. */
export const MAX_MESSAGES_PER_CHAT = 500;

export interface Config {
  accessToken: string;
  phoneNumberId: string;
  businessAccountId?: string;
  apiVersion: string;
  graphBaseUrl: string;
  appSecret?: string;
  webhookVerifyToken?: string;
  mcpAuthToken?: string;
  dataDir: string;
  port: number;
  transport: "stdio" | "http";
}

export function loadConfig(): Config {
  const env = process.env;
  const transport = (env.TRANSPORT ?? "stdio").toLowerCase() === "http" ? "http" : "stdio";
  return {
    accessToken: env.WHATSAPP_ACCESS_TOKEN ?? "",
    phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID ?? "",
    businessAccountId: env.WHATSAPP_BUSINESS_ACCOUNT_ID || undefined,
    apiVersion: env.WHATSAPP_API_VERSION ?? "v23.0",
    graphBaseUrl: env.WHATSAPP_GRAPH_BASE_URL ?? "https://graph.facebook.com",
    appSecret: env.WHATSAPP_APP_SECRET || undefined,
    webhookVerifyToken: env.WHATSAPP_WEBHOOK_VERIFY_TOKEN || undefined,
    mcpAuthToken: env.MCP_AUTH_TOKEN || undefined,
    dataDir: env.DATA_DIR ?? "./data",
    port: parseInt(env.PORT ?? "3000", 10),
    transport,
  };
}
