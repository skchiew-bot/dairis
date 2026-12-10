import { afterEach, beforeEach } from "vitest";
import { eq, sql } from "drizzle-orm";
import { ChatDetail, ChatList, type Event } from "@dairis/contracts";
import { schema } from "@dairis/db";
import { bearerFor, makeTestApp, PHONES, waPayload } from "./testing.js";
import type { App } from "./app.js";
import type { AppEnv } from "./context.js";

export { PHONES };

type Sender = "customer" | "agent" | "airis";
export const T0 = Date.parse("2026-12-07T10:00:00.000Z");
/** An ISO time `sec` seconds after 10:00:00 on the demo day. */
export const at = (sec: number) => new Date(T0 + sec * 1000).toISOString();

/** Harness for the inbox waiting and reminder tests: a fresh in-memory app per test, with chat and message builders and a fixed clock. */
export function useInboxApp(env: AppEnv = {}) {
  let app: App;
  let events: Event[] = [];
  let n = 0;
  beforeEach(async () => {
    app = await makeTestApp({ AIRIS_AUTO_DELAY_MS: 0, ...env });
    events = [];
    app.ctx.bus.subscribe((e) => events.push(e));
  });
  afterEach(async () => {
    await app.close();
  });

  const h = {
    get app() { return app; },
    get events() { return events; },
    post: (url: string, payload?: unknown, headers?: Record<string, string>) => app.inject({ method: "POST", url, payload: payload as object, headers }),
    /** Settings changes need settings.manage, so they are made as rina (the Team Lead). */
    put: async (url: string, payload?: unknown) => app.inject({ method: "PUT", url, payload: payload as object, headers: await bearerFor(app) }),
    online: () => app.inject({ method: "POST", url: "/v1/agents/chiew/status", payload: { status: "available" } }),
    /** A customer message through the webhook (what the simulator does), then Airis finishes what it scheduled. */
    async say(phone: string, text: string) {
      const r = await app.inject({ method: "POST", url: "/v1/channels/whatsapp/webhook", payload: waPayload(phone, text, `i-${++n}`) });
      await app.ctx.engine.settled();
      return r;
    },
    list: async () => ChatList.parse((await app.inject("/v1/chats")).json()).chats,
    chat: async (id: string) => ChatDetail.parse((await app.inject(`/v1/chats/${id}`)).json()),
    audits: (action: string) => app.ctx.db.select().from(schema.auditEvents).all().filter((a) => a.action === action),
    chatRow: (id: string) => app.ctx.db.select().from(schema.chats).where(eq(schema.chats.id, id)).get()!,
    messages: (id: string) => app.ctx.db.select().from(schema.messages).where(eq(schema.messages.chatId, id)).all(),
    /** Inserts a chat row directly (a held slot, a queued chat, an ended chat) for the waiting and order tests. */
    mkChat(id: string, customerId: string, o: { agentId?: string | null; section?: "pulse" | "active" | "warm" | "ended"; createdAt?: string } = {}) {
      app.ctx.db.insert(schema.chats).values({ id, customerId, agentId: o.agentId === undefined ? "chiew" : o.agentId, scenarioId: "adhoc", section: o.section ?? "active", step: 0, verified: false, emotion: null, closeReason: null, caseAction: null, createdAt: o.createdAt ?? at(0) }).run();
    },
    /** Inserts a message with an explicit time. */
    msg(chatId: string, sender: Sender, sec: number, tag: string | null = null, text = "…") {
      app.ctx.db.insert(schema.messages).values({ id: `m-${++n}`, chatId, sender, text, tag, checkResult: null, sentAt: at(sec) }).run();
    },
    /** Gives every message of a chat an explicit time: the first at `startSec`, then one second apart. */
    restamp(chatId: string, startSec = 0) {
      const rows = app.ctx.db.select({ id: schema.messages.id }).from(schema.messages).where(eq(schema.messages.chatId, chatId)).orderBy(schema.messages.sentAt, sql`rowid`).all();
      rows.forEach((r, i) => app.ctx.db.update(schema.messages).set({ sentAt: at(startSec + i) }).where(eq(schema.messages.id, r.id)).run());
    },
    setTiming: async (body: Record<string, unknown>) => (await app.inject({ method: "PUT", url: "/v1/settings/chat-timing", payload: body, headers: await bearerFor(app) })).json(),
  };
  return h;
}
