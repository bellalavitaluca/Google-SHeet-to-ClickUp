import type { Config } from "../constants.js";

export class WhatsAppApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: number,
    readonly details?: string,
  ) {
    super(message);
  }
}

interface GraphErrorBody {
  error?: { message?: string; code?: number; error_data?: { details?: string } };
}

/** Thin wrapper around the Meta Graph API for one WhatsApp business phone number. */
export class WhatsAppClient {
  constructor(private readonly config: Config) {}

  get phoneNumberId(): string {
    return this.config.phoneNumberId;
  }

  get businessAccountId(): string | undefined {
    return this.config.businessAccountId;
  }

  assertConfigured(): void {
    if (!this.config.accessToken || !this.config.phoneNumberId) {
      throw new WhatsAppApiError(
        "WhatsApp is not configured. Set WHATSAPP_ACCESS_TOKEN and WHATSAPP_PHONE_NUMBER_ID in the server environment.",
        0,
      );
    }
  }

  async request<T>(
    path: string,
    options: { method?: "GET" | "POST" | "DELETE"; body?: unknown; query?: Record<string, string | number | undefined> } = {},
  ): Promise<T> {
    this.assertConfigured();
    const url = new URL(`${this.config.graphBaseUrl}/${this.config.apiVersion}/${path.replace(/^\//, "")}`);
    for (const [k, v] of Object.entries(options.query ?? {})) {
      if (v !== undefined) url.searchParams.set(k, String(v));
    }
    const res = await fetch(url, {
      method: options.method ?? "GET",
      headers: {
        Authorization: `Bearer ${this.config.accessToken}`,
        ...(options.body ? { "Content-Type": "application/json" } : {}),
      },
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
    const text = await res.text();
    const json = text ? (JSON.parse(text) as unknown) : {};
    if (!res.ok) {
      const err = (json as GraphErrorBody).error;
      throw new WhatsAppApiError(err?.message ?? `HTTP ${res.status}`, res.status, err?.code, err?.error_data?.details);
    }
    return json as T;
  }

  /** POST /{phone-number-id}/messages */
  sendMessage(payload: Record<string, unknown>): Promise<SendMessageResponse> {
    return this.request<SendMessageResponse>(`${this.config.phoneNumberId}/messages`, {
      method: "POST",
      body: { messaging_product: "whatsapp", ...payload },
    });
  }
}

export interface SendMessageResponse {
  messaging_product: "whatsapp";
  contacts?: { input: string; wa_id: string }[];
  messages?: { id: string; message_status?: string }[];
}

/** Turn any thrown error into an actionable message for the model. */
export function formatError(error: unknown): string {
  if (error instanceof WhatsAppApiError) {
    const hint = hintFor(error);
    const detail = error.details ? ` (${error.details})` : "";
    return `Error${error.code ? ` ${error.code}` : ""}: ${error.message}${detail}${hint ? `\nHint: ${hint}` : ""}`;
  }
  return `Error: ${error instanceof Error ? error.message : String(error)}`;
}

function hintFor(e: WhatsAppApiError): string | undefined {
  switch (e.code) {
    case 190:
      return "The access token is invalid or expired. Generate a permanent System User token in Meta Business Settings.";
    case 131047:
    case 131026:
      return "The 24-hour customer-service window is closed for this contact. Use whatsapp_send_template with an approved template to start the conversation.";
    case 131030:
      return "This number is not in the allowed recipient list of your test phone number. Add it in the Meta developer dashboard.";
    case 132001:
      return "Template not found for that name/language. Call whatsapp_list_templates to see approved templates.";
    case 100:
      return "A parameter is invalid. Check the phone number format (digits only, with country code, e.g. 447700900123).";
    case 4:
    case 80007:
    case 130429:
      return "Rate limit reached. Wait a moment before retrying.";
  }
  if (e.status === 403) return "Permission denied. The token needs whatsapp_business_messaging and whatsapp_business_management permissions.";
  return undefined;
}

/** Normalise a phone number to the digits-only form the Cloud API uses as wa_id. */
export function normalisePhone(input: string): string {
  return input.replace(/[^\d]/g, "");
}
