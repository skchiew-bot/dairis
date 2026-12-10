import { afterEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { schema } from "@dairis/db";
import { ChatAuditTrail, ChatList, SendMessageResponse, SetWaitingResponse, type Event } from "@dairis/contracts";
import { makeTestApp, PHONES, waPayload } from "./testing.js";
import { tick } from "./chats/scheduler.js";
import { getChatDetail, listChats } from "./chats/views.js";
import { stateOf } from "./airis/state.js";
import { at, useInboxApp } from "./inbox.helpers.js";
import type { App } from "./app.js";

/** Pending party (docs/behavioral-intelligence.md 5.4): four parties, the switch with a note, and detection from the agent's reply. */

const h = useInboxApp({ CHAT_REMINDERS: "off" });
const waiting = (id: string, body: unknown) => h.post(`/v1/chats/${id}/waiting`, body);
const summary = async (id: string) => (await h.list()).find((c) => c.id === id)!;
const payloads = (action: string) => h.audits(action).map((a) => JSON.parse(a.payload as string));
/** A message stamped `sec` seconds after `afterIso`, as a real send would be. */
function later(id: string, sender: "customer" | "agent" | "airis", afterIso: string, sec = 1, tag: string | null = null, text = "…") {
  h.app.ctx.db.insert(schema.messages).values({ id: `late-${Math.random()}`, chatId: id, sender, text, tag, checkResult: null, sentAt: new Date(Date.parse(afterIso) + sec * 1000).toISOString() }).run();
}

describe("POST /v1/chats/{id}/waiting with the four parties", () => {
  it("every transition: rule agent, internal, external, customer, agent (by hand), back to the rule", async () => {
    h.mkChat("T-1", "cus-nadia");
    h.msg("T-1", "customer", 10);
    expect(await summary("T-1")).toMatchObject({ waitingOn: "agent", waitingSource: "rule", waitingNote: null });

    const internal = SetWaitingResponse.parse((await waiting("T-1", { waitingOn: "internal", note: "  Billing team " })).json());
    expect(internal).toMatchObject({ waitingOn: "internal", waitingSource: "agent", waitingNote: "Billing team", waitingSince: internal.setAt });
    expect(await summary("T-1")).toMatchObject({ waitingOn: "internal", waitingSource: "agent", waitingNote: "Billing team", waitingSince: internal.setAt, waitingSetAt: internal.setAt });
    expect(stateOf(h.chatRow("T-1")).waitSet).toMatchObject({ on: "internal", by: "chiew", note: "Billing team" });

    // No note: the party's default note from pending-party.yaml.
    const external = SetWaitingResponse.parse((await waiting("T-1", { waitingOn: "external" })).json());
    expect(external).toMatchObject({ waitingOn: "external", waitingSource: "agent", waitingNote: "An external party" });

    const customer = SetWaitingResponse.parse((await waiting("T-1", { waitingOn: "customer" })).json());
    expect(customer).toMatchObject({ waitingOn: "customer", waitingSource: "agent", waitingNote: null });

    // The customer wrote last, so agent is the rule's own answer: the switch is cleared.
    const agent = SetWaitingResponse.parse((await waiting("T-1", { waitingOn: "agent" })).json());
    expect(agent).toMatchObject({ waitingOn: "agent", waitingSource: "rule", waitingNote: null, setAt: null });

    expect(payloads("chat.waiting_set")).toEqual([
      { waitingOn: "internal", automatic: "agent", cleared: false, note: "Billing team" },
      { waitingOn: "external", automatic: "agent", cleared: false, note: "An external party" },
      { waitingOn: "customer", automatic: "agent", cleared: false, note: null },
      { waitingOn: "agent", automatic: "agent", cleared: true, note: null },
    ]);
    expect(h.events.filter((e) => e.type === "chat.waiting_changed").map((e) => (e as Extract<Event, { type: "chat.waiting_changed" }>).waitingOn)).toEqual(["internal", "external", "customer", "agent"]);
    // Internal default note too.
    expect((await waiting("T-1", { waitingOn: "internal" })).json()).toMatchObject({ waitingNote: "Another team" });
  });

  it("Waiting for Agent set by hand while the agent wrote last stays the agent's wait, never internal", async () => {
    h.mkChat("T-1", "cus-nadia");
    h.msg("T-1", "customer", 10);
    h.msg("T-1", "agent", 20);
    const r = SetWaitingResponse.parse((await waiting("T-1", { waitingOn: "agent" })).json());
    expect(r).toMatchObject({ waitingOn: "agent", waitingSource: "agent", waitingNote: null });
    expect(await summary("T-1")).toMatchObject({ waitingOn: "agent", waitLevel: "ok" });
  });

  it("the next customer or agent message ends a dependency; an Airis message does not", async () => {
    h.mkChat("T-1", "cus-nadia");
    h.mkChat("T-2", "cus-mei");
    h.msg("T-1", "customer", 10);
    h.msg("T-2", "customer", 10);
    const one = SetWaitingResponse.parse((await waiting("T-1", { waitingOn: "internal" })).json());
    later("T-1", "airis", one.setAt!, 1, "Airis to Customer · Pulse Check Greeting, Sent for Chiew");
    expect(await summary("T-1")).toMatchObject({ waitingOn: "internal", waitingSetAt: one.setAt });
    later("T-1", "customer", one.setAt!, 2);
    expect(await summary("T-1")).toMatchObject({ waitingOn: "agent", waitingSource: "rule", waitingSetAt: null, waitingNote: null });

    const two = SetWaitingResponse.parse((await waiting("T-2", { waitingOn: "external", note: "Courier" })).json());
    later("T-2", "agent", two.setAt!, 1);
    expect(await summary("T-2")).toMatchObject({ waitingOn: "customer", waitingSource: "rule", waitingNote: null });
  });

  it("400 for a note with agent or customer, a note over 80 characters or an unknown party; 409 for ended and unassigned chats", async () => {
    h.mkChat("T-1", "cus-nadia");
    h.msg("T-1", "customer", 10);
    h.mkChat("E-1", "cus-mei", { section: "ended" });
    h.msg("E-1", "customer", 1);
    h.mkChat("Q-1", "cus-jason", { agentId: null, section: "warm" });
    h.msg("Q-1", "customer", 1);
    const bad = await waiting("T-1", { waitingOn: "agent", note: "Billing team" });
    expect([bad.statusCode, bad.json().message ?? bad.json().error]).toEqual([400, "A note is only for a wait on an internal team or an external party"]);
    expect((await waiting("T-1", { waitingOn: "customer", note: "x" })).statusCode).toBe(400);
    expect((await waiting("T-1", { waitingOn: "internal", note: "x".repeat(81) })).statusCode).toBe(400);
    expect((await waiting("T-1", { waitingOn: "supplier" })).statusCode).toBe(400);
    const e = await waiting("E-1", { waitingOn: "internal" });
    expect([e.statusCode, e.json().message ?? e.json().error]).toEqual([409, "This chat has ended"]);
    expect((await waiting("Q-1", { waitingOn: "external" })).statusCode).toBe(409);
    expect((await waiting("NOPE", { waitingOn: "internal" })).statusCode).toBe(404);
    expect(h.audits("chat.waiting_set")).toHaveLength(0);
  });

  it("the inbox lists waiting on the agent first, then internal and external (longest first), then waiting on the customer", async () => {
    for (const id of ["A-1", "I-1", "X-1", "C-1"]) {
      h.mkChat(id, "cus-nadia");
      h.msg(id, "customer", 10);
    }
    h.msg("C-1", "agent", 20);
    await waiting("X-1", { waitingOn: "external" });
    await waiting("I-1", { waitingOn: "internal" });
    const order = ChatList.parse((await h.app.inject("/v1/chats")).json()).chats.filter((c) => ["A-1", "I-1", "X-1", "C-1"].includes(c.id)).map((c) => [c.id, c.waitingOn]);
    expect(order).toEqual([["A-1", "agent"], ["X-1", "external"], ["I-1", "internal"], ["C-1", "customer"]]);
  });
});

describe("dependency waits: no reminders, never auto-closed, own wait level", () => {
  const sentReminders = (id: string) => h.messages(id).filter((x) => /Reminder \d of \d/.test(x.tag ?? ""));

  it("internal and external waits get no reminder and no auto-close, however long they wait, with reminders on", async () => {
    await h.setTiming({ remindersEnabled: true });
    for (const [id, party] of [["T-1", "internal"], ["T-2", "external"]] as const) {
      h.mkChat(id, "cus-nadia");
      h.msg(id, "customer", 10);
      h.msg(id, "agent", 20);
      const { setAt } = (await waiting(id, { waitingOn: party })).json();
      await tick(h.app.ctx, new Date(Date.parse(setAt) + 3600_000));
      await tick(h.app.ctx, new Date(Date.parse(setAt) + 86_400_000));
      expect(sentReminders(id)).toHaveLength(0);
      expect(h.chatRow(id).section).not.toBe("ended");
      expect(h.audits("chat.closed_no_response").filter((a) => a.target === id)).toHaveLength(0);
    }
  });

  it("is ok, then overdue at dependencyAlertMin, then critical at twice that, on the tick and in the summary", async () => {
    expect((await h.put("/v1/settings/pacing", { dependencyAlertMin: 5 })).statusCode).toBe(200);
    h.mkChat("T-1", "cus-nadia");
    h.msg("T-1", "customer", 10);
    const { setAt } = (await waiting("T-1", { waitingOn: "external" })).json();
    const t = Date.parse(setAt);
    const levelAt = (ms: number) => listChats(h.app.ctx, undefined, new Date(t + ms)).find((c) => c.id === "T-1")!.waitLevel;
    expect([levelAt(0), levelAt(299_000), levelAt(300_000), levelAt(600_000)]).toEqual(["ok", "ok", "overdue", "critical"]);
    for (const ms of [60_000, 300_000, 600_000]) await tick(h.app.ctx, new Date(t + ms));
    const levels = h.events.filter((e) => e.type === "chat.waiting_changed" && e.chatId === "T-1").map((e) => (e as Extract<Event, { type: "chat.waiting_changed" }>).waitLevel);
    // The switch publishes ok; the tick announces each change once.
    expect(levels).toEqual(["ok", "ok", "overdue", "critical"]);
    expect(getChatDetail(h.app.ctx, "T-1", new Date(t + 600_000))!).toMatchObject({ waitingOn: "external", waitLevel: "critical" });
  });
});

describe("Airis reads the pending party from the delivered reply", () => {
  let app: App;
  let events: Event[] = [];
  let n = 0;
  let t0 = 0;
  const ID = "C-1001";
  const when = (s: number) => new Date(t0 + s * 1000);
  const post = (url: string, payload?: unknown) => app.inject({ method: "POST", url, payload: payload as object });
  const say = async (text: string) => {
    await post("/v1/channels/whatsapp/webhook", waPayload(PHONES.nadia, text, `pp-${++n}`));
    await app.ctx.engine.settled();
  };
  // These replies are about the wait, not the roaming question, so response validation warns on relevance (5.6); the agent sends anyway.
  const send = async (text: string, s: number) => SendMessageResponse.parse(await app.ctx.engine.send(ID, { text, acknowledgeWarnings: true }, "chiew", when(s)));
  const audits = (a: string) => app.ctx.db.select().from(schema.auditEvents).all().filter((x) => x.action === a);
  const chatSummary = (s: number) => listChats(app.ctx, undefined, when(s)).find((c) => c.id === ID)!;
  async function boot() {
    app = await makeTestApp({ AIRIS_AUTO_DELAY_MS: 0 });
    events = [];
    app.ctx.bus.subscribe((e) => events.push(e));
    await post("/v1/agents/chiew/status", { status: "available" });
    await say("I’m going to Tokyo next week, will my data work?");
    await say("Yes, I’m here.");
    t0 = Date.now() + 5;
  }
  afterEach(async () => {
    await app?.close();
  });

  it("an internal phrase sets Internal Investigation from the reply's time, audited and published, with source airis", async () => {
    await boot();
    const r = await send("Thanks for waiting. Let me check with our billing team about the charge.", 1);
    const m = r.message!;
    expect(chatSummary(2)).toMatchObject({ waitingOn: "internal", waitingSource: "airis", waitingNote: "Billing team", waitingSince: m.sentAt, waitingSetAt: m.sentAt, waitLevel: "ok" });
    expect(stateOf(app.ctx.db.select().from(schema.chats).where(eq(schema.chats.id, ID)).get()!).waitSet).toEqual({ on: "internal", at: m.sentAt, by: "airis", note: "Billing team" });
    const rows = audits("chat.pending_party_detected");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actor: "airis", target: ID });
    expect(JSON.parse(rows[0].payload!)).toEqual({ party: "internal", phrase: "check with our billing team", note: "Billing team", messageId: m.id });
    expect(events.filter((e) => e.type === "chat.waiting_changed" && e.chatId === ID).at(-1)).toEqual({ type: "chat.waiting_changed", chatId: ID, waitingOn: "internal", waitLevel: "ok" });
    // The chat Audit Trail names it in Title Case.
    const trail = ChatAuditTrail.parse((await app.inject(`/v1/chats/${ID}/audit`)).json());
    expect(trail.rows.find((x) => x.decision === "Internal Investigation Detected")).toMatchObject({ actor: "Airis", tone: "info" });
  });

  it("an external phrase sets External Dependency; the customer's next message ends it; a reply with no phrase changes nothing", async () => {
    await boot();
    await send("Your replacement SIM is on its way. The courier will call you before delivery.", 1);
    expect(chatSummary(2)).toMatchObject({ waitingOn: "external", waitingSource: "airis", waitingNote: "Courier" });
    // The customer writes at +5 s (stamped as the webhook would, after the reply).
    app.ctx.db.insert(schema.messages).values({ id: "pp-customer", chatId: ID, sender: "customer", text: "Ok thanks, when will it come?", tag: null, checkResult: null, sentAt: when(5).toISOString() }).run();
    expect(chatSummary(6)).toMatchObject({ waitingOn: "agent", waitingSource: "rule", waitingNote: null, waitingSetAt: null });
    await send("It should arrive by Friday.", 10);
    expect(chatSummary(11)).toMatchObject({ waitingOn: "customer", waitingSource: "rule" });
    expect(audits("chat.pending_party_detected")).toHaveLength(1);
  });

  it("the agent can change what Airis set with the switch at any time", async () => {
    await boot();
    await send("I have escalated this to our network team.", 1);
    expect(chatSummary(2)).toMatchObject({ waitingOn: "internal", waitingSource: "airis", waitingNote: "Another team" });
    const r = SetWaitingResponse.parse(await app.ctx.engine.setWaiting(ID, "external", "chiew", "Tower contractor", when(3)));
    expect(r).toMatchObject({ waitingOn: "external", waitingSource: "agent", waitingNote: "Tower contractor" });
  });
});
