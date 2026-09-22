import crypto from "node:crypto";
import type { MessageStore, StoredMessage } from "./store.js";

/** Verify Meta's X-Hub-Signature-256 header against the raw request body. */
export function verifySignature(rawBody: Buffer, header: string | undefined, appSecret: string): boolean {
  if (!header?.startsWith("sha256=")) return false;
  const expected = crypto.createHmac("sha256", appSecret).update(rawBody).digest("hex");
  const given = header.slice("sha256=".length);
  return given.length === expected.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}

interface InboundMessage {
  id: string;
  from: string;
  timestamp: string;
  type: string;
  context?: { id?: string };
  text?: { body: string };
  image?: { id: string; caption?: string };
  video?: { id: string; caption?: string };
  document?: { id: string; caption?: string; filename?: string };
  audio?: { id: string };
  sticker?: { id: string };
  location?: { latitude: number; longitude: number; name?: string; address?: string };
  reaction?: { message_id: string; emoji: string };
  button?: { text: string };
  interactive?: { button_reply?: { title: string }; list_reply?: { title: string } };
  contacts?: { name?: { formatted_name?: string } }[];
}

interface WebhookBody {
  object?: string;
  entry?: {
    changes?: {
      value?: {
        contacts?: { wa_id: string; profile?: { name?: string } }[];
        messages?: InboundMessage[];
        statuses?: { id: string; status: string }[];
      };
    }[];
  }[];
}

function toStored(m: InboundMessage): StoredMessage {
  const base: StoredMessage = {
    id: m.id,
    direction: "in",
    wa_id: m.from,
    timestamp: Number(m.timestamp),
    type: m.type,
    context_id: m.context?.id,
  };
  switch (m.type) {
    case "text":
      return { ...base, text: m.text?.body };
    case "image":
    case "video":
    case "document": {
      const media = m[m.type]!;
      const filename = m.type === "document" ? m.document?.filename : undefined;
      return { ...base, media_id: media.id, caption: media.caption, text: filename ? `[document: ${filename}]` : undefined };
    }
    case "audio":
    case "sticker":
      return { ...base, media_id: m[m.type]!.id, text: `[${m.type}]` };
    case "location": {
      const l = m.location!;
      return { ...base, text: `[location: ${l.name ?? ""} ${l.address ?? ""} (${l.latitude}, ${l.longitude})]`.replace(/\s+/g, " ") };
    }
    case "reaction":
      return { ...base, text: `[reacted ${m.reaction?.emoji} to ${m.reaction?.message_id}]` };
    case "button":
      return { ...base, text: m.button?.text };
    case "interactive":
      return { ...base, text: m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title };
    case "contacts":
      return { ...base, text: `[contact card: ${m.contacts?.map((c) => c.name?.formatted_name).join(", ")}]` };
    default:
      return { ...base, text: `[${m.type} message]` };
  }
}

/** Apply a WhatsApp webhook payload to the store. Returns the number of messages recorded. */
export async function handleWebhook(body: WebhookBody, store: MessageStore): Promise<number> {
  let count = 0;
  for (const entry of body.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const value = change.value;
      if (!value) continue;
      const names = new Map((value.contacts ?? []).map((c) => [c.wa_id, c.profile?.name]));
      for (const m of value.messages ?? []) {
        await store.addMessage(toStored(m), names.get(m.from));
        count++;
      }
      for (const s of value.statuses ?? []) {
        await store.updateStatus(s.id, s.status);
      }
    }
  }
  return count;
}
