import { CHARACTER_LIMIT } from "../constants.js";
import type { StoredMessage } from "../services/store.js";

export type ResponseFormat = "markdown" | "json";

export function iso(ts: number): string {
  return new Date(ts * 1000).toISOString().replace(".000Z", "Z");
}

export function messageLine(m: StoredMessage, name?: string): string {
  const who = m.direction === "in" ? name ?? `+${m.wa_id}` : "You";
  const body = [m.text, m.caption].filter(Boolean).join(" — ") || `[${m.type}]`;
  const status = m.direction === "out" && m.status ? ` _(${m.status})_` : "";
  const media = m.media_id ? ` \`media:${m.media_id}\`` : "";
  return `- **${iso(m.timestamp)}** ${who}: ${body}${media}${status} \`id:${m.id}\``;
}

export function reply(structured: Record<string, unknown>, markdown: string, format: ResponseFormat) {
  let text = format === "json" ? JSON.stringify(structured, null, 2) : markdown;
  if (text.length > CHARACTER_LIMIT) {
    text = `${text.slice(0, CHARACTER_LIMIT)}\n\n…[truncated — use limit/offset or a narrower query]`;
  }
  return { content: [{ type: "text" as const, text }], structuredContent: structured };
}

export function errorReply(message: string) {
  return { isError: true, content: [{ type: "text" as const, text: message }] };
}
