import { promises as fs } from "node:fs";
import path from "node:path";
import { MAX_MESSAGES_PER_CHAT } from "../constants.js";

export interface StoredMessage {
  id: string;
  direction: "in" | "out";
  wa_id: string;
  timestamp: number; // unix seconds
  type: string;
  text?: string;
  media_id?: string;
  caption?: string;
  status?: string; // sent | delivered | read | failed (outbound)
  context_id?: string; // message this one replies to
}

export interface Chat {
  wa_id: string;
  name?: string;
  last_inbound_at?: number;
  unread: number;
  messages: StoredMessage[];
}

interface StoreData {
  chats: Record<string, Chat>;
}

/**
 * Small JSON-file inbox. The Cloud API has no "read history" endpoint, so every
 * message received via webhook (and every message Claude sends) is kept here.
 */
export class MessageStore {
  private data: StoreData = { chats: {} };
  private writeChain: Promise<void> = Promise.resolve();
  private readonly file: string;
  private mtimeMs = 0;

  constructor(dataDir: string) {
    this.file = path.join(dataDir, "messages.json");
  }

  async load(): Promise<void> {
    try {
      const stat = await fs.stat(this.file);
      this.data = JSON.parse(await fs.readFile(this.file, "utf8")) as StoreData;
      this.mtimeMs = stat.mtimeMs;
    } catch {
      this.data = { chats: {} };
    }
  }

  /** Reload if another process (e.g. a separate webhook receiver) changed the file. */
  async refresh(): Promise<void> {
    await this.writeChain;
    try {
      const stat = await fs.stat(this.file);
      if (stat.mtimeMs !== this.mtimeMs) await this.load();
    } catch {
      // no file yet
    }
  }

  private persist(): Promise<void> {
    const snapshot = JSON.stringify(this.data);
    this.writeChain = this.writeChain.then(async () => {
      await fs.mkdir(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      await fs.writeFile(tmp, snapshot);
      await fs.rename(tmp, this.file);
      this.mtimeMs = (await fs.stat(this.file)).mtimeMs;
    });
    return this.writeChain;
  }

  private chat(wa_id: string): Chat {
    return (this.data.chats[wa_id] ??= { wa_id, unread: 0, messages: [] });
  }

  async addMessage(msg: StoredMessage, contactName?: string): Promise<void> {
    const chat = this.chat(msg.wa_id);
    if (contactName) chat.name = contactName;
    if (chat.messages.some((m) => m.id === msg.id)) return; // webhook retries
    chat.messages.push(msg);
    chat.messages.sort((a, b) => a.timestamp - b.timestamp);
    if (chat.messages.length > MAX_MESSAGES_PER_CHAT) {
      chat.messages.splice(0, chat.messages.length - MAX_MESSAGES_PER_CHAT);
    }
    if (msg.direction === "in") {
      chat.unread += 1;
      chat.last_inbound_at = Math.max(chat.last_inbound_at ?? 0, msg.timestamp);
    }
    await this.persist();
  }

  async updateStatus(id: string, status: string): Promise<void> {
    for (const chat of Object.values(this.data.chats)) {
      const m = chat.messages.find((x) => x.id === id);
      if (m) {
        m.status = status;
        await this.persist();
        return;
      }
    }
  }

  async markChatRead(wa_id: string): Promise<void> {
    const chat = this.data.chats[wa_id];
    if (chat && chat.unread) {
      chat.unread = 0;
      await this.persist();
    }
  }

  listChats(): Chat[] {
    return Object.values(this.data.chats).sort(
      (a, b) => (b.messages.at(-1)?.timestamp ?? 0) - (a.messages.at(-1)?.timestamp ?? 0),
    );
  }

  getChat(wa_id: string): Chat | undefined {
    return this.data.chats[wa_id];
  }

  findMessage(id: string): StoredMessage | undefined {
    for (const chat of Object.values(this.data.chats)) {
      const m = chat.messages.find((x) => x.id === id);
      if (m) return m;
    }
    return undefined;
  }

  search(query: string): (StoredMessage & { name?: string })[] {
    const q = query.toLowerCase();
    const hits: (StoredMessage & { name?: string })[] = [];
    for (const chat of Object.values(this.data.chats)) {
      for (const m of chat.messages) {
        const hay = `${m.text ?? ""} ${m.caption ?? ""}`.toLowerCase();
        if (hay.includes(q)) hits.push({ ...m, name: chat.name });
      }
    }
    return hits.sort((a, b) => b.timestamp - a.timestamp);
  }
}

/** True when the contact messaged us within the last 24h, so free-form messages are allowed. */
export function isWindowOpen(chat: Chat | undefined, now = Date.now() / 1000): boolean {
  return !!chat?.last_inbound_at && now - chat.last_inbound_at < 24 * 3600;
}
