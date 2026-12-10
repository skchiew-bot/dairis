import { afterEach, beforeEach } from "vitest";
import { eq } from "drizzle-orm";
import { AirisPanel, ChatDetail, Journey, type Event } from "@dairis/contracts";
import { schema } from "@dairis/db";
import { bearerFor, makeTestApp, PHONES, waPayload } from "./testing.js";
import type { App } from "./app.js";

export { PHONES };

/** Shared harness for the Workbench Option 1 API tests: a fresh in-memory app per test and small request helpers. */
export function useWorkbenchApp() {
  let app: App;
  let events: Event[] = [];
  let n = 0;
  beforeEach(async () => {
    app = await makeTestApp({ AIRIS_AUTO_DELAY_MS: 0 });
    events = [];
    app.ctx.bus.subscribe((e) => events.push(e));
  });
  afterEach(async () => {
    await app.close();
  });
  const post = (url: string, payload?: unknown) => app.inject({ method: "POST", url, payload: payload as object });
  const act = async (id: string, type: "pulse_check" | "verify_identity") => {
    const r = await post(`/v1/chats/${id}/actions`, { type });
    await app.ctx.engine.settled();
    return r;
  };
  const say = async (phone: string, text: string) => {
    const r = await post("/v1/channels/whatsapp/webhook", waPayload(phone, text, `w-${++n}`));
    await app.ctx.engine.settled();
    return r;
  };
  const NADIA_REPLY = "Thanks, Nadia, you’re verified. I can add Asia Roam for your Tokyo trip.";
  return {
    get app() { return app; },
    get events() { return events; },
    post,
    /** Settings changes need settings.manage, so they are made as rina (the Team Lead). */
    put: async (url: string, payload?: unknown) => app.inject({ method: "PUT", url, payload: payload as object, headers: await bearerFor(app) }),
    online: () => post("/v1/agents/chiew/status", { status: "available" }),
    say,
    act,
    panel: async (id: string) => AirisPanel.parse((await app.inject(`/v1/chats/${id}/airis`)).json()),
    chat: async (id: string) => ChatDetail.parse((await app.inject(`/v1/chats/${id}`)).json()),
    journey: async (id: string) => Journey.parse((await app.inject(`/v1/customers/${id}/journey`)).json()),
    audits: (action: string) => app.ctx.db.select().from(schema.auditEvents).all().filter((a) => a.action === action),
    ticket: (id: string) => app.ctx.db.select().from(schema.tickets).where(eq(schema.tickets.id, id)).get(),
    messageCount: (id: string) => app.ctx.db.select().from(schema.messages).where(eq(schema.messages.chatId, id)).all().length,
    chatRow: (id: string) => app.ctx.db.select().from(schema.chats).where(eq(schema.chats.id, id)).get()!,
    check: (id: string, text: string) => post(`/v1/chats/${id}/messages/check`, { text }),
    openCase: (id: string, action: string) => post(`/v1/chats/${id}/case`, { action }),
    /** Nadia at the step where the scripted draft is blocked (step 3). */
    async nadiaAtPromise() {
      await post("/v1/agents/chiew/status", { status: "available" });
      await say(PHONES.nadia, "I’m going to Tokyo next week, will my data work?");
      await say(PHONES.nadia, "Yes, I’m here.");
      await act("C-1001", "verify_identity");
      for (const t of ["[Answer: date of birth]", "[Answer: NRIC last 4]", "[Answer: postcode]"]) await say(PHONES.nadia, t);
      await post("/v1/chats/C-1001/messages", { text: NADIA_REPLY });
      await app.ctx.engine.settled();
      await say(PHONES.nadia, "How much is it? I don’t want a huge bill.");
    },
  };
}
