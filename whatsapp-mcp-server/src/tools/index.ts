import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WhatsAppClient, formatError, normalisePhone, type SendMessageResponse } from "../services/whatsapp-client.js";
import { MessageStore, isWindowOpen } from "../services/store.js";
import { errorReply, iso, messageLine, reply } from "./format.js";

const phone = z
  .string()
  .min(7)
  .max(20)
  .describe("Recipient phone number in international format, e.g. '+44 7700 900123' or '447700900123'");
const responseFormat = z
  .enum(["markdown", "json"])
  .default("markdown")
  .describe("'markdown' for readable output, 'json' for machine-readable output");

const SEND = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true } as const;
const READ_LOCAL = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const READ_REMOTE = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;

export function registerTools(server: McpServer, client: WhatsAppClient, store: MessageStore): void {
  /** Send a payload, record it in the inbox and build a uniform reply. */
  async function send(to: string, payload: Record<string, unknown>, summary: { type: string; text?: string; caption?: string; context_id?: string }) {
    const wa = normalisePhone(to);
    try {
      const res: SendMessageResponse = await client.sendMessage({ recipient_type: "individual", to: wa, ...payload });
      const id = res.messages?.[0]?.id ?? "unknown";
      const waId = res.contacts?.[0]?.wa_id ?? wa;
      await store.addMessage({ id, direction: "out", wa_id: waId, timestamp: Math.floor(Date.now() / 1000), status: "sent", ...summary });
      const out = { message_id: id, to: waId, status: res.messages?.[0]?.message_status ?? "accepted" };
      return reply(out, `Sent ${summary.type} to +${waId}. Message id: \`${id}\``, "markdown");
    } catch (e) {
      return errorReply(formatError(e));
    }
  }

  server.registerTool(
    "whatsapp_send_text",
    {
      title: "Send WhatsApp text message",
      description: `Send a free-form text message to a WhatsApp contact.

WhatsApp only allows free-form messages within 24 hours of the contact's last message to you (the "customer-service window"). Outside that window, use whatsapp_send_template instead. Check whatsapp_list_chats to see whether a contact's window is open.

Args:
  - to: recipient phone number with country code
  - body: message text (max 4096 chars, supports *bold*, _italic_, ~strike~, \`\`\`mono\`\`\`)
  - preview_url: render a link preview for the first URL in the body
  - reply_to_message_id: optional message id to quote-reply to

Returns: { message_id, to, status }`,
      inputSchema: {
        to: phone,
        body: z.string().min(1).max(4096).describe("Message text"),
        preview_url: z.boolean().default(false).describe("Show a link preview for the first URL"),
        reply_to_message_id: z.string().optional().describe("Message id (wamid...) to reply to"),
      },
      annotations: SEND,
    },
    async ({ to, body, preview_url, reply_to_message_id }) =>
      send(
        to,
        { type: "text", text: { body, preview_url }, ...(reply_to_message_id ? { context: { message_id: reply_to_message_id } } : {}) },
        { type: "text", text: body, context_id: reply_to_message_id },
      ),
  );

  server.registerTool(
    "whatsapp_send_template",
    {
      title: "Send WhatsApp template message",
      description: `Send a pre-approved message template. This is the only way to message a contact who has not written to you in the last 24 hours.

Args:
  - to: recipient phone number
  - template_name: exact approved template name (see whatsapp_list_templates)
  - language: template language code, e.g. 'en_US', 'en_GB', 'it', 'de'
  - body_parameters: ordered values for {{1}}, {{2}}, … in the template body
  - header_parameters: ordered text values for a text header with variables

Returns: { message_id, to, status }`,
      inputSchema: {
        to: phone,
        template_name: z.string().min(1).describe("Approved template name, e.g. 'hello_world'"),
        language: z.string().default("en_US").describe("Template language code"),
        body_parameters: z.array(z.string()).max(20).default([]).describe("Values for body placeholders, in order"),
        header_parameters: z.array(z.string()).max(1).default([]).describe("Value for a text header placeholder"),
      },
      annotations: SEND,
    },
    async ({ to, template_name, language, body_parameters, header_parameters }) => {
      const components: Record<string, unknown>[] = [];
      if (header_parameters.length)
        components.push({ type: "header", parameters: header_parameters.map((t) => ({ type: "text", text: t })) });
      if (body_parameters.length)
        components.push({ type: "body", parameters: body_parameters.map((t) => ({ type: "text", text: t })) });
      return send(
        to,
        { type: "template", template: { name: template_name, language: { code: language }, ...(components.length ? { components } : {}) } },
        { type: "template", text: `[template ${template_name}${body_parameters.length ? `: ${body_parameters.join(" | ")}` : ""}]` },
      );
    },
  );

  server.registerTool(
    "whatsapp_send_media",
    {
      title: "Send WhatsApp image, video, audio or document",
      description: `Send a media file by public HTTPS URL (the file must be reachable by Meta's servers). Subject to the 24-hour window like text messages.

Args:
  - to: recipient phone number
  - media_type: 'image' | 'video' | 'audio' | 'document' | 'sticker'
  - link: public HTTPS URL of the file
  - caption: optional caption (not supported for audio/sticker)
  - filename: optional file name shown for documents

Returns: { message_id, to, status }`,
      inputSchema: {
        to: phone,
        media_type: z.enum(["image", "video", "audio", "document", "sticker"]),
        link: z.string().url().describe("Public HTTPS URL of the media"),
        caption: z.string().max(1024).optional(),
        filename: z.string().max(240).optional().describe("Document file name, e.g. 'invoice.pdf'"),
      },
      annotations: SEND,
    },
    async ({ to, media_type, link, caption, filename }) => {
      const media: Record<string, string> = { link };
      if (caption && media_type !== "audio" && media_type !== "sticker") media.caption = caption;
      if (filename && media_type === "document") media.filename = filename;
      return send(to, { type: media_type, [media_type]: media }, { type: media_type, text: `[${media_type}: ${filename ?? link}]`, caption });
    },
  );

  server.registerTool(
    "whatsapp_send_buttons",
    {
      title: "Send WhatsApp quick-reply buttons",
      description: `Send a message with up to 3 tappable reply buttons (e.g. "Yes" / "No" / "Later"). The contact's tap arrives as an inbound message with the button title. Subject to the 24-hour window.

Args:
  - to: recipient phone number
  - body: message text above the buttons
  - buttons: 1–3 button titles (max 20 chars each)
  - footer: optional small grey footer text`,
      inputSchema: {
        to: phone,
        body: z.string().min(1).max(1024),
        buttons: z.array(z.string().min(1).max(20)).min(1).max(3),
        footer: z.string().max(60).optional(),
      },
      annotations: SEND,
    },
    async ({ to, body, buttons, footer }) =>
      send(
        to,
        {
          type: "interactive",
          interactive: {
            type: "button",
            body: { text: body },
            ...(footer ? { footer: { text: footer } } : {}),
            action: { buttons: buttons.map((title, i) => ({ type: "reply", reply: { id: `btn_${i + 1}`, title } })) },
          },
        },
        { type: "interactive", text: `${body} [${buttons.join(" | ")}]` },
      ),
  );

  server.registerTool(
    "whatsapp_send_reaction",
    {
      title: "React to a WhatsApp message",
      description: "React to a message with an emoji. Pass an empty emoji string to remove a reaction.",
      inputSchema: {
        to: phone,
        message_id: z.string().describe("Message id (wamid...) to react to"),
        emoji: z.string().max(8).describe("A single emoji, e.g. '👍', or '' to remove"),
      },
      annotations: { ...SEND, idempotentHint: true },
    },
    async ({ to, message_id, emoji }) =>
      send(to, { type: "reaction", reaction: { message_id, emoji } }, { type: "reaction", text: `[reacted ${emoji} to ${message_id}]` }),
  );

  server.registerTool(
    "whatsapp_mark_as_read",
    {
      title: "Mark WhatsApp message as read",
      description: "Mark an inbound message (and everything before it in that chat) as read. The contact sees blue ticks.",
      inputSchema: { message_id: z.string().describe("Inbound message id (wamid...)") },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ message_id }) => {
      try {
        await store.refresh();
        await client.request(`${client.phoneNumberId}/messages`, {
          method: "POST",
          body: { messaging_product: "whatsapp", status: "read", message_id },
        });
        const m = store.findMessage(message_id);
        if (m) await store.markChatRead(m.wa_id);
        return reply({ success: true, message_id }, `Marked \`${message_id}\` as read.`, "markdown");
      } catch (e) {
        return errorReply(formatError(e));
      }
    },
  );

  server.registerTool(
    "whatsapp_list_chats",
    {
      title: "List WhatsApp conversations",
      description: `List conversations in the inbox, most recent first, with unread counts, last message and whether the 24-hour free-form window is open.

The inbox contains messages received via webhook since the server started collecting (WhatsApp's API has no history endpoint) plus messages sent through this connector.

Args:
  - unread_only: only chats with unread inbound messages
  - limit / offset: pagination`,
      inputSchema: {
        unread_only: z.boolean().default(false),
        limit: z.number().int().min(1).max(100).default(20),
        offset: z.number().int().min(0).default(0),
        response_format: responseFormat,
      },
      annotations: READ_LOCAL,
    },
    async ({ unread_only, limit, offset, response_format }) => {
      await store.refresh();
      const all = store.listChats().filter((c) => !unread_only || c.unread > 0);
      const page = all.slice(offset, offset + limit);
      const chats = page.map((c) => {
        const last = c.messages.at(-1);
        return {
          wa_id: c.wa_id,
          name: c.name ?? null,
          unread: c.unread,
          window_open: isWindowOpen(c),
          last_message_at: last ? iso(last.timestamp) : null,
          last_message: last ? `${last.direction === "in" ? "" : "You: "}${last.text ?? last.caption ?? `[${last.type}]`}` : null,
        };
      });
      const structured = { total: all.length, count: chats.length, offset, has_more: offset + chats.length < all.length, next_offset: offset + chats.length < all.length ? offset + chats.length : null, chats };
      const md = chats.length
        ? [`# WhatsApp chats (${all.length})`, "", ...chats.map((c) =>
            `- **${c.name ?? `+${c.wa_id}`}** (+${c.wa_id})${c.unread ? ` — ${c.unread} unread` : ""} — ${c.window_open ? "🟢 window open" : "⚪ template needed"}\n  ${c.last_message_at}: ${c.last_message}`,
          ), structured.has_more ? `\n_More chats: offset=${structured.next_offset}_` : ""].join("\n")
        : "No conversations yet. Messages appear once contacts write to your WhatsApp Business number (webhook must be configured).";
      return reply(structured, md, response_format);
    },
  );

  server.registerTool(
    "whatsapp_get_messages",
    {
      title: "Read a WhatsApp conversation",
      description: `Get messages of one conversation, newest last.

Args:
  - contact: phone number of the contact
  - limit: number of most recent messages to return (default 30)
  - before_message_id: return messages older than this id (for paging back)`,
      inputSchema: {
        contact: phone,
        limit: z.number().int().min(1).max(200).default(30),
        before_message_id: z.string().optional(),
        response_format: responseFormat,
      },
      annotations: READ_LOCAL,
    },
    async ({ contact, limit, before_message_id, response_format }) => {
      await store.refresh();
      const chat = store.getChat(normalisePhone(contact));
      if (!chat) return errorReply(`No conversation with +${normalisePhone(contact)} in the inbox. Use whatsapp_list_chats to see known contacts.`);
      let msgs = chat.messages;
      if (before_message_id) {
        const idx = msgs.findIndex((m) => m.id === before_message_id);
        if (idx >= 0) msgs = msgs.slice(0, idx);
      }
      const page = msgs.slice(-limit);
      const has_more = msgs.length > page.length;
      const structured = {
        wa_id: chat.wa_id,
        name: chat.name ?? null,
        window_open: isWindowOpen(chat),
        unread: chat.unread,
        count: page.length,
        has_more,
        older_before_message_id: has_more ? page[0]?.id ?? null : null,
        messages: page.map((m) => ({ ...m, time: iso(m.timestamp) })),
      };
      const md = [
        `# Chat with ${chat.name ?? `+${chat.wa_id}`} (+${chat.wa_id})`,
        isWindowOpen(chat) ? "🟢 24h window open — free-form replies allowed." : "⚪ Window closed — use a template to message this contact.",
        "",
        ...page.map((m) => messageLine(m, chat.name)),
        has_more ? `\n_Older messages: before_message_id=${page[0]?.id}_` : "",
      ].join("\n");
      return reply(structured, md, response_format);
    },
  );

  server.registerTool(
    "whatsapp_search_messages",
    {
      title: "Search WhatsApp messages",
      description: "Case-insensitive text search across all stored conversations. Returns newest matches first.",
      inputSchema: {
        query: z.string().min(2).max(200),
        limit: z.number().int().min(1).max(100).default(20),
        response_format: responseFormat,
      },
      annotations: READ_LOCAL,
    },
    async ({ query, limit, response_format }) => {
      await store.refresh();
      const all = store.search(query);
      const hits = all.slice(0, limit);
      const structured = { total: all.length, count: hits.length, messages: hits.map((m) => ({ ...m, time: iso(m.timestamp) })) };
      const md = hits.length
        ? [`# ${all.length} match(es) for "${query}"`, "", ...hits.map((m) => messageLine(m, m.name))].join("\n")
        : `No messages match "${query}".`;
      return reply(structured, md, response_format);
    },
  );

  server.registerTool(
    "whatsapp_list_templates",
    {
      title: "List WhatsApp message templates",
      description: "List message templates on the WhatsApp Business Account with their status, language, category and body text. Requires WHATSAPP_BUSINESS_ACCOUNT_ID.",
      inputSchema: {
        status: z.enum(["APPROVED", "PENDING", "REJECTED", "PAUSED", "DISABLED"]).optional().describe("Filter by status"),
        limit: z.number().int().min(1).max(100).default(25),
        after: z.string().optional().describe("Pagination cursor from a previous call"),
        response_format: responseFormat,
      },
      annotations: READ_REMOTE,
    },
    async ({ status, limit, after, response_format }) => {
      if (!client.businessAccountId)
        return errorReply("WHATSAPP_BUSINESS_ACCOUNT_ID is not set. Add your WhatsApp Business Account ID to the server environment.");
      try {
        type Tpl = { name: string; status: string; language: string; category: string; components?: { type: string; text?: string }[] };
        const res = await client.request<{ data: Tpl[]; paging?: { cursors?: { after?: string }; next?: string } }>(
          `${client.businessAccountId}/message_templates`,
          { query: { limit, after, status, fields: "name,status,language,category,components" } },
        );
        const templates = res.data.map((t) => ({
          name: t.name,
          status: t.status,
          language: t.language,
          category: t.category,
          body: t.components?.find((c) => c.type === "BODY")?.text ?? null,
        }));
        const next = res.paging?.next ? res.paging.cursors?.after ?? null : null;
        const structured = { count: templates.length, next_cursor: next, templates };
        const md = [
          `# Templates (${templates.length})`,
          "",
          ...templates.map((t) => `- **${t.name}** [${t.language}] ${t.status} · ${t.category}\n  ${t.body ?? ""}`),
          next ? `\n_More: after=${next}_` : "",
        ].join("\n");
        return reply(structured, md, response_format);
      } catch (e) {
        return errorReply(formatError(e));
      }
    },
  );

  server.registerTool(
    "whatsapp_get_media",
    {
      title: "Get WhatsApp media info",
      description: "Look up an inbound media attachment by media id (shown as `media:<id>` in messages). Returns a short-lived download URL (valid ~5 minutes, requires the access token to fetch), MIME type and size.",
      inputSchema: { media_id: z.string().describe("Media id from an inbound message") },
      annotations: READ_REMOTE,
    },
    async ({ media_id }) => {
      try {
        const res = await client.request<{ url: string; mime_type: string; file_size: number; sha256: string; id: string }>(media_id);
        return reply(res, `Media \`${res.id}\`: ${res.mime_type}, ${res.file_size} bytes\nURL (5 min, auth required): ${res.url}`, "markdown");
      } catch (e) {
        return errorReply(formatError(e));
      }
    },
  );

  server.registerTool(
    "whatsapp_get_business_profile",
    {
      title: "Get WhatsApp business profile",
      description: "Show the connected business phone number, verified name, quality rating and business profile (about, address, website, email).",
      inputSchema: {},
      annotations: READ_REMOTE,
    },
    async () => {
      try {
        const [num, prof] = await Promise.all([
          client.request<Record<string, unknown>>(client.phoneNumberId, {
            query: { fields: "display_phone_number,verified_name,quality_rating,code_verification_status" },
          }),
          client.request<{ data: Record<string, unknown>[] }>(`${client.phoneNumberId}/whatsapp_business_profile`, {
            query: { fields: "about,address,description,email,websites,vertical" },
          }),
        ]);
        const structured = { phone_number: num, profile: prof.data?.[0] ?? {} };
        const md = [
          `# ${String(num.verified_name ?? "WhatsApp Business")}`,
          `- Number: ${String(num.display_phone_number ?? "?")}`,
          `- Quality: ${String(num.quality_rating ?? "?")}`,
          ...Object.entries(structured.profile).map(([k, v]) => `- ${k}: ${Array.isArray(v) ? v.join(", ") : String(v)}`),
        ].join("\n");
        return reply(structured, md, "markdown");
      } catch (e) {
        return errorReply(formatError(e));
      }
    },
  );
}
