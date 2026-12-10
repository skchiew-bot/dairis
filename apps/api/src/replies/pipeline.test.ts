import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { ChatDetail, SendMessageResponse, type Event } from "@dairis/contracts";
import { schema } from "@dairis/db";
import { bearerFor, makeTestApp, PHONES, waPayload } from "../testing.js";
import { tick } from "../chats/scheduler.js";
import type { App } from "../app.js";
import { costRm } from "../ai/prices.js";

const T = Date.parse("2026-12-07T10:00:00.000Z");
const at = (s: number) => new Date(T + s * 1000);
const ID = "C-1001";

let app: App;
let events: Event[] = [];
let n = 0;
beforeEach(async () => {
  app = await makeTestApp({ AIRIS_AUTO_DELAY_MS: 0, REPLY_CONSOLIDATION: "on", REPLY_CONSOLIDATION_MODE: "hold" });
  events = [];
  app.ctx.bus.subscribe((e) => events.push(e));
});
afterEach(async () => {
  await app.close();
});

const post = (url: string, payload?: unknown) => app.inject({ method: "POST", url, payload: payload as object });
const say = async (phone: string, text: string) => {
  await post("/v1/channels/whatsapp/webhook", waPayload(phone, text, `p-${++n}`));
  await app.ctx.engine.settled();
};
/** Nadia assigned and past the Pulse Check, so the agent's turn is open. */
async function start() {
  await post("/v1/agents/chiew/status", { status: "available" });
  await say(PHONES.nadia, "I’m going to Tokyo next week, will my data work?");
  await say(PHONES.nadia, "Yes, I’m here.");
}
/** Sends through the engine with an explicit clock, as the route does with the real one. */
const send = async (text: string, sec: number, extra: { sendAnyway?: boolean } = {}) => SendMessageResponse.parse(await app.ctx.engine.send(ID, { text, ...extra }, "chiew", at(sec)));
const detail = async () => ChatDetail.parse((await app.inject(`/v1/chats/${ID}`)).json());
const rows = {
  /** Rows made in this run: the seeded use-wa- history is left out. */
  usage: () => app.ctx.db.select().from(schema.aiUsage).all().filter((u) => !u.id.startsWith("use-wa-")),
  audits: (a: string) => app.ctx.db.select().from(schema.auditEvents).all().filter((x) => x.action === a),
  interventions: () => app.ctx.db.select().from(schema.replyInterventions).all().filter((r) => r.id.startsWith("wai-live-")),
  service: () => app.ctx.db.select().from(schema.waServiceMessages).all().filter((r) => r.id.startsWith("wa-live-")),
  agentMsgs: () => app.ctx.db.select().from(schema.messages).where(eq(schema.messages.chatId, ID)).all().filter((m) => m.sender === "agent"),
  chat: () => app.ctx.db.select().from(schema.chats).where(eq(schema.chats.id, ID)).get()!,
};
const kinds = () => rows.interventions().map((r) => r.kind);

describe("queue off (REPLY_CONSOLIDATION=off)", () => {
  it("defaults every queue off and sends at once, as before", async () => {
    await app.close();
    app = await makeTestApp({ AIRIS_AUTO_DELAY_MS: 0, REPLY_CONSOLIDATION: "off" });
    const s = (await app.inject("/v1/settings/reply-consolidation")).json();
    expect(s.queues).toHaveLength(3);
    expect(s.queues.every((q: { enabled: boolean }) => !q.enabled)).toBe(true);
    await start();
    const r = await send("Hi Nadia!", 0);
    expect(r.message?.text).toBe("Hi Nadia!");
    expect(r.consolidation).toMatchObject({ status: "sent", hold: null });
    expect((await detail()).consolidationOn).toBe(false);
    expect((await detail()).hold).toBeNull();
    expect(rows.usage().some((u) => u.task === "context_analysis")).toBe(false);
  });
});

describe("greeting-only (FR2)", () => {
  it("warn mode refuses the greeting, logs it, and sends it only with sendAnyway", async () => {
    await start();
    const r = await send("Hi Nadia!", 0);
    expect(r.message).toBeNull();
    expect(r.consolidation).toMatchObject({ status: "greeting_warning", rule: "greeting_only", title: "Greeting Only", hold: null });
    expect(rows.agentMsgs()).toHaveLength(0);
    expect(kinds()).toEqual(["greeting_warned"]);
    const any = await send("Hi Nadia!", 5, { sendAnyway: true });
    expect(any.consolidation?.status).toBe("held");
    expect(kinds()).toEqual(["greeting_warned", "greeting_sent_anyway", "held"]);
  });

  it("block mode refuses the greeting, even with sendAnyway", async () => {
    await start();
    const put = await app.inject({ method: "PUT", url: "/v1/settings/reply-consolidation", payload: { greetingMode: "block" }, headers: await bearerFor(app) });
    expect(put.statusCode).toBe(200);
    const r = await send("Hi Nadia!", 0, { sendAnyway: true });
    expect(r.consolidation).toMatchObject({ status: "greeting_blocked", title: "Greeting Only · Blocked" });
    expect(kinds()).toEqual(["greeting_blocked"]);
    expect(rows.agentMsgs()).toHaveLength(0);
  });

  it("makes no model call of its own: FR2 and FR3 are rules, and the advise route never meters", async () => {
    await start();
    const base = rows.usage().length;
    const auditsBefore = app.ctx.db.select().from(schema.auditEvents).all().length;
    for (const text of ["Hi Nadia!", "Let me check the price for you."]) {
      const r = await post(`/v1/chats/${ID}/messages/advise`, { text });
      expect(r.statusCode).toBe(200);
    }
    expect(rows.usage().length).toBe(base);
    expect(app.ctx.db.select().from(schema.auditEvents).all().length).toBe(auditsBefore);
    const adv = (await post(`/v1/chats/${ID}/messages/advise`, { text: "Hi Nadia!" })).json();
    expect(adv.advisories.greetingOnly).toMatchObject({ mode: "warn", title: "Greeting Only" });
    expect((await post(`/v1/chats/${ID}/messages/advise`, { text: "Let me check the price for you." })).json().advisories.waitingNote.title).toBe("Waiting Note");
    // sending a greeting costs exactly the one Airis message check
    await send("Hi Nadia!", 0);
    expect(rows.usage().slice(base).filter((u) => !u.cacheHit).map((u) => u.task)).toEqual(["message_check"]);
  });
});

describe("hold, merge and delivery", () => {
  it("holds a waiting note up to 45 s, then delivers it alone, tagged Sent After Hold", async () => {
    await start();
    const r = await send("Let me check the price for you.", 0);
    expect(r.consolidation).toMatchObject({ status: "held", rule: "waiting_note", title: "Held" });
    expect(r.consolidation!.hold).toMatchObject({ reason: "waiting_note", dueAt: at(45).toISOString(), capAt: at(60).toISOString() });
    expect(rows.agentMsgs()).toHaveLength(0);
    await tick(app.ctx, at(44));
    expect(rows.agentMsgs()).toHaveLength(0);
    await tick(app.ctx, at(45));
    const [m] = rows.agentMsgs();
    expect(m).toMatchObject({ text: "Let me check the price for you.", tag: "Chiew · Sent After Hold" });
    expect((await detail()).hold).toBeNull();
    expect(kinds()).toEqual(["held", "sent_after_hold"]);
  });

  it("replaces a waiting note with the answer: one message, 2 Replies Sent as 1, one message avoided, step advances once", async () => {
    await start();
    await send("Let me check the price for you.", 0);
    const r = await send("Asia Roam is RM 38 for 7 days.", 30);
    expect(r.consolidation).toMatchObject({ status: "held", rule: "merge" });
    expect(r.consolidation!.hold).toMatchObject({ mergedText: "Asia Roam is RM 38 for 7 days.", dueAt: at(40).toISOString(), reason: "hold" });
    expect(r.consolidation!.hold!.parts).toHaveLength(2);
    events.length = 0;
    await tick(app.ctx, at(39));
    expect(rows.agentMsgs()).toHaveLength(0);
    await tick(app.ctx, at(40));
    await tick(app.ctx, at(41));
    const msgs = rows.agentMsgs();
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toMatchObject({ text: "Asia Roam is RM 38 for 7 days.", tag: "Chiew · 2 Replies Sent as 1", sentAt: at(40).toISOString() });
    expect(kinds()).toEqual(["held", "merged", "waiting_note_replaced", "merged_sent"]);
    const sent = rows.interventions().find((i) => i.kind === "merged_sent")!;
    expect(sent).toMatchObject({ messagesAvoided: 1, finalText: "Asia Roam is RM 38 for 7 days." });
    expect(JSON.parse(sent.originals)).toEqual(["Let me check the price for you.", "Asia Roam is RM 38 for 7 days."]);
    expect(events.filter((e) => e.type === "reply.hold_changed")).toEqual([{ type: "reply.hold_changed", chatId: ID, status: "delivered" }]);
    // one service-message row for the one message the customer got
    expect(rows.service().filter((s) => s.sender === "agent")).toHaveLength(1);
  });

  it("publishes message.received for the agent only at delivery, so the simulator replies after delivery", async () => {
    await start();
    events.length = 0;
    await send("Asia Roam is RM 38 for 7 days.", 0);
    expect(events.filter((e) => e.type === "message.received")).toEqual([]);
    expect(events.filter((e) => e.type === "reply.hold_changed")).toEqual([{ type: "reply.hold_changed", chatId: ID, status: "held" }]);
    await tick(app.ctx, at(10));
    expect(events.filter((e) => e.type === "message.received")).toEqual([{ type: "message.received", chatId: ID, from: "agent", text: "Asia Roam is RM 38 for 7 days." }]);
  });

  it("moves the due time on each new part and never past 60 s from the first", async () => {
    await start();
    let r = await send("Part one.", 0);
    for (const s of [9, 18, 27, 36, 45, 54]) r = await send(`Part at ${s}.`, s);
    expect(r.consolidation!.hold!.dueAt).toBe(at(60).toISOString());
    expect(r.consolidation!.hold!.parts).toHaveLength(7);
    await tick(app.ctx, at(60));
    expect(rows.agentMsgs()).toHaveLength(1);
    expect(rows.agentMsgs()[0].tag).toBe("Chiew · 7 Replies Sent as 1");
    expect(rows.interventions().find((i) => i.kind === "merged_sent")!.messagesAvoided).toBe(6);
  });

  it("does not count a warned greeting that was never sent: the tag, audit and messages avoided count the parts merged", async () => {
    await start();
    await send("Hi Nadia!", 0);
    await send("Your SIM was dispatched on 3 Dec.", 5);
    await send("I am sending the tracking link here now.", 8);
    await tick(app.ctx, at(30));
    expect(rows.agentMsgs()).toHaveLength(1);
    expect(rows.agentMsgs()[0].tag).toBe("Chiew · 2 Replies Sent as 1");
    const sent = rows.interventions().find((i) => i.kind === "merged_sent")!;
    expect(sent).toMatchObject({ messagesAvoided: 1 });
    expect(JSON.parse(sent.originals)).toEqual(["Your SIM was dispatched on 3 Dec.", "I am sending the tracking link here now."]);
    const audit = app.ctx.db.select().from(schema.auditEvents).all().find((a) => a.action === "chat.message_sent")!;
    expect(JSON.parse(audit.payload!)).toMatchObject({ parts: 2, messagesAvoided: 1 });
  });

  it("sends the answer after a warned greeting as a single held reply, not a merge", async () => {
    await start();
    await send("Hi Nadia!", 0);
    await send("Hi Nadia, Asia Roam is RM 38 for 7 days.", 20);
    await tick(app.ctx, at(30));
    expect(rows.agentMsgs()[0].tag).toBe("Chiew · Sent After Hold");
    expect(rows.interventions().find((i) => i.kind === "sent_after_hold")).toMatchObject({ messagesAvoided: 0 });
  });

  it("debounces the same text within 2 s: nothing changes and no AI call is made", async () => {
    await start();
    await send("Asia Roam is RM 38 for 7 days.", 0);
    const usage = rows.usage().length;
    const audits = app.ctx.db.select().from(schema.auditEvents).all().length;
    for (const s of [0.5, 1.5]) {
      const r = await send("Asia Roam is RM 38 for 7 days.", s);
      expect(r.consolidation).toMatchObject({ status: "debounced" });
      expect(r.consolidation!.hold!.parts).toHaveLength(1);
    }
    expect(rows.usage().length).toBe(usage);
    expect(rows.agentMsgs()).toHaveLength(0);
    expect(app.ctx.db.select().from(schema.auditEvents).all().length).toBe(audits + 2);
    expect(kinds()).toEqual(["held"]);
  });

  it("sends a link on its own: the held reply first, then the link, tagged Sent Separately", async () => {
    await start();
    await send("Asia Roam is RM 38 for 7 days.", 0);
    const r = await send("Details: https://example.test/roam", 5);
    expect(r.consolidation).toMatchObject({ status: "sent", rule: "exception_link", title: "Sent Separately", text: "Link", hold: null });
    expect(r.consolidation!.delivered.map((m) => m.tag)).toEqual(["Chiew · Sent After Hold", "Chiew · Sent Separately · Link"]);
    expect(rows.agentMsgs().map((m) => m.text)).toEqual(["Asia Roam is RM 38 for 7 days.", "Details: https://example.test/roam"]);
    expect(kinds()).toEqual(["held", "sent_after_hold", "exception_sent"]);
    expect((await detail()).hold).toBeNull();
  });

  it("an exception switched off in Settings is merged like any reply", async () => {
    await start();
    await app.inject({ method: "PUT", url: "/v1/settings/reply-consolidation", payload: { exceptions: [{ kind: "link", label: "Link", enabled: false, patterns: ["https://"] }] }, headers: await bearerFor(app) });
    const r = await send("Details: https://example.test/roam", 0);
    expect(r.consolidation?.status).toBe("held");
  });
});

describe("scenario steps advance at delivery, once", () => {
  it("holds Mei Ling's reply without moving the step, then moves it once when the hold is delivered", async () => {
    await post("/v1/agents/chiew/status", { status: "available" });
    await say(PHONES.meiLing, "My home WiFi keeps dropping every evening. I already restarted the router.");
    await say(PHONES.meiLing, "Yes, still here.");
    const step = () => app.ctx.db.select().from(schema.chats).where(eq(schema.chats.id, "C-1002")).get()!.step;
    expect(step()).toBe(1);
    await app.ctx.engine.send("C-1002", { text: "Let me check that for you." }, "chiew", at(0));
    await app.ctx.engine.send("C-1002", { text: "You won’t need to repeat anything, Mei Ling. I have your chat, your email and the earlier ticket. I’m running a line check now." }, "chiew", at(5));
    expect(step()).toBe(1);
    await tick(app.ctx, at(15));
    expect(step()).toBe(2);
    await tick(app.ctx, at(16));
    await tick(app.ctx, at(90));
    expect(step()).toBe(2);
    expect(app.ctx.db.select().from(schema.messages).where(eq(schema.messages.chatId, "C-1002")).all().filter((m) => m.sender === "agent")).toHaveLength(1);
  });
});

describe("Send Now and Edit", () => {
  it("POST hold/send delivers at once and audits; hold/cancel returns the parts and logs hold_cancelled", async () => {
    await start();
    await send("Let me check.", 0);
    await send("Asia Roam is RM 38 for 7 days.", 3);
    const sendNow = await post(`/v1/chats/${ID}/hold/send`);
    expect(sendNow.statusCode).toBe(200);
    expect(sendNow.json()).toMatchObject({ chatId: ID, messagesAvoided: 1, message: { text: "Asia Roam is RM 38 for 7 days.", tag: "Chiew · 2 Replies Sent as 1" } });
    expect(rows.audits("chat.hold_sent")).toHaveLength(1);
    expect((await post(`/v1/chats/${ID}/hold/send`)).statusCode).toBe(409);

    await send("First part.", 100);
    await send("Second part.", 103);
    const cancel = await post(`/v1/chats/${ID}/hold/cancel`);
    expect(cancel.json()).toEqual({ chatId: ID, parts: ["First part.", "Second part."], composerText: "First part.\n\nSecond part." });
    expect((await detail()).hold).toBeNull();
    expect(kinds().at(-1)).toBe("hold_cancelled");
    expect(rows.audits("chat.hold_cancelled")).toHaveLength(1);
    expect((await post(`/v1/chats/${ID}/hold/cancel`)).statusCode).toBe(409);
    expect(events.some((e) => e.type === "reply.hold_changed" && e.status === "cancelled")).toBe(true);
  });

  it("closing the chat delivers a held reply first", async () => {
    await start();
    await send("Asia Roam is RM 38 for 7 days.", 0);
    await post(`/v1/chats/${ID}/close`, { reason: "resolved" });
    expect(rows.agentMsgs()).toHaveLength(1);
  });
});

describe("LLM metering (LM1 to LM7)", () => {
  it("runs one context_analysis per customer message whatever the send count, and stores the version", async () => {
    await start();
    const analyses = () => rows.usage().filter((u) => u.task === "context_analysis");
    expect(analyses()).toHaveLength(2);
    for (const s of [0, 3, 6, 9]) await send("Asia Roam is RM 38.", s * 10);
    expect(analyses()).toHaveLength(2);
    const state = JSON.parse(rows.chat().state);
    expect(state.analysis).toMatchObject({ version: 2 });
    expect(state.analysis.summary).toContain("Customer:");
    await say(PHONES.nadia, "How much is it? I don’t want a huge bill.");
    expect(analyses()).toHaveLength(3);
    expect(JSON.parse(rows.chat().state).analysis.version).toBe(3);
  });

  it("caches message_check by version and draft hash: a repeat is a cache hit, audited ai.cache_hit, with no model call", async () => {
    await start();
    const checks = () => rows.usage().filter((u) => u.task === "message_check");
    await send("Asia Roam is RM 38 for 7 days.", 0);
    expect(checks().map((u) => u.cacheHit)).toEqual([false]);
    await send("Asia Roam is RM 38 for 7 days.", 10);
    expect(checks().map((u) => u.cacheHit)).toEqual([false, true]);
    expect(checks()[1]).toMatchObject({ tokensIn: 0, tokensOut: 0, costRm: 0 });
    expect(rows.audits("ai.cache_hit")).toHaveLength(1);
    // the draft check shares the cache and says so
    const c = (await post(`/v1/chats/${ID}/messages/check`, { text: "Asia Roam is RM 38 for 7 days." })).json();
    expect(c.advisories.cacheHit).toBe(true);
    // a new customer message makes a new version: checked again
    await say(PHONES.nadia, "How much is it? I don’t want a huge bill.");
    await send("Asia Roam is RM 38 for 7 days.", 100);
    expect(checks().filter((u) => !u.cacheHit)).toHaveLength(2);
  });

  it("stores the metering columns: chat, cached tokens at 10% of input, full-history estimate", async () => {
    await start();
    const [first, second] = rows.usage().filter((u) => u.task === "context_analysis");
    expect(first).toMatchObject({ chatId: ID, tokensCached: 0, cacheHit: false });
    expect(first.fullHistoryTokensEst).toBeGreaterThan(0);
    expect(first.costRm).toBe(costRm("mock-airis-1", first.tokensIn, first.tokensOut, 0));
    await send("Asia Roam is RM 38 for 7 days.", 0);
    // the stable part (system prompt plus the summary) is cached from the second call of a version
    const checks = rows.usage().filter((u) => u.task === "message_check" && !u.cacheHit);
    const emo = rows.usage().filter((u) => u.task === "emotion");
    const cachedRows = [...checks, ...emo, second].filter((u) => u.tokensCached > 0);
    expect(cachedRows.length).toBeGreaterThan(0);
    for (const u of cachedRows) {
      expect(u.tokensCached).toBeLessThanOrEqual(u.tokensIn);
      expect(u.costRm).toBe(costRm("mock-airis-1", u.tokensIn, u.tokensOut, u.tokensCached));
      expect(u.costRm).toBeLessThan(costRm("mock-airis-1", u.tokensIn, u.tokensOut, 0));
    }
    expect(app.ctx.ai.provider).toBe("mock");
  });

  it("gives chat AI calls { summary, last } and never the full history", async () => {
    await start();
    const seen: unknown[] = [];
    const original = app.ctx.ai.run.bind(app.ctx.ai);
    app.ctx.ai.run = ((task: string, input: unknown, ...rest: unknown[]) => {
      seen.push({ task, input });
      return (original as (...a: unknown[]) => unknown)(task, input, ...rest);
    }) as typeof app.ctx.ai.run;
    for (let i = 0; i < 6; i++) await say(PHONES.nadia, `Extra message ${i}`);
    const calls = seen.filter((s) => (s as { input: { last?: unknown[] } }).input.last) as Array<{ input: { summary: string; last: unknown[] } }>;
    expect(calls.length).toBeGreaterThan(0);
    for (const c of calls) {
      expect(c.input.last.length).toBeLessThanOrEqual(4);
      expect(typeof c.input.summary).toBe("string");
    }
  });
});

describe("settings (section 8)", () => {
  it("returns the defaults, validates, merges queues and exceptions, and audits each changed key", async () => {
    const get = async () => (await app.inject("/v1/settings/reply-consolidation")).json();
    expect(await get()).toMatchObject({ greetingMode: "warn", holdSeconds: 10, waitingNoteMaxHoldSeconds: 45, debounceSeconds: 2, retentionDays: 2555, devCostRm: 8000, runningCostRmPerMonth: 150 });
    const rina = await bearerFor(app);
    const put = (payload: unknown) => app.inject({ method: "PUT", url: "/v1/settings/reply-consolidation", payload: payload as object, headers: rina });
    for (const bad of [{ holdSeconds: 2 }, { holdSeconds: 31 }, { waitingNoteMaxHoldSeconds: 9 }, { debounceSeconds: 6 }, { greetingMode: "off" }, { retentionDays: 5 }, { devCostRm: -1 }, { holdSeconds: 30, waitingNoteMaxHoldSeconds: 20 }, { queues: [{ queue: "Nowhere", enabled: true }] }, { exceptions: [{ kind: "link", label: "Link", enabled: true, patterns: [""] }] }]) expect((await put(bad)).statusCode, JSON.stringify(bad)).toBe(400);
    const ok = await put({ holdSeconds: 15, queues: [{ queue: "Kirana Care BM", enabled: false }], devCostRm: 20000 });
    expect(ok.statusCode).toBe(200);
    const s = ok.json();
    expect(s.holdSeconds).toBe(15);
    expect(s.queues.find((q: { queue: string }) => q.queue === "Kirana Care BM").enabled).toBe(false);
    expect(s.queues.find((q: { queue: string }) => q.queue === "Kirana Care EN").enabled).toBe(true);
    expect(rows.audits("settings.updated").map((a) => a.target).sort()).toEqual(["replyConsolidation.devCostRm", "replyConsolidation.holdSeconds", "replyConsolidation.queues"]);
    await put({ holdSeconds: 15 });
    expect(rows.audits("settings.updated")).toHaveLength(3);
  });

  it("honours the hold timer setting", async () => {
    await start();
    await app.inject({ method: "PUT", url: "/v1/settings/reply-consolidation", payload: { holdSeconds: 20, waitingNoteMaxHoldSeconds: 30 }, headers: await bearerFor(app) });
    const r = await send("Asia Roam is RM 38.", 0);
    expect(r.consolidation!.hold!.dueAt).toBe(at(20).toISOString());
  });
});

describe("FR1 and FR5", () => {
  it("shows the open tickets and the last conversation in the handover block", async () => {
    await post("/v1/agents/chiew/status", { status: "available" });
    await say(PHONES.meiLing, "My home WiFi keeps dropping every evening. I already restarted the router.");
    const p = (await app.inject("/v1/chats/C-1002/airis")).json();
    expect(p.handover.openTickets).toEqual([{ id: "DEMO-103655", title: "Broadband · Intermittent Connection (disputed)", status: "disputed" }]);
    expect(p.handover.lastConversation).toMatch(/Facebook comment/);
  });

  it("the draft check returns the bundled questions the draft leaves out", async () => {
    await post("/v1/agents/chiew/status", { status: "available" });
    await say(PHONES.meiLing, "My home WiFi keeps dropping every evening. I already restarted the router.");
    await say(PHONES.meiLing, "Yes, still here.");
    await app.ctx.engine.send("C-1002", { text: "You won’t need to repeat anything, Mei Ling. I have your chat, your email and the earlier ticket. I’m running a line check now." }, "chiew", at(0));
    await app.ctx.engine.exclusive("C-1002", () => undefined);
    await app.ctx.engine.deliverDue("C-1002", at(20));
    await say(PHONES.meiLing, "OK. It happens around 8 pm every night.");
    expect(app.ctx.db.select().from(schema.chats).where(eq(schema.chats.id, "C-1002")).get()!.step).toBe(2);
    const draft = "The technician can come tomorrow. Will someone be home between 10 am and 12 pm?";
    const adv = (await post("/v1/chats/C-1002/messages/advise", { text: draft })).json().advisories;
    expect(adv.bundledQuestions).toEqual({ title: "Ask Everything in One Message", missing: ["Is this the best number for the technician to call?"] });
    const before = rows.usage().length;
    await post("/v1/chats/C-1002/messages/advise", { text: draft });
    expect(rows.usage().length).toBe(before);
    expect((await post("/v1/chats/C-1002/messages/check", { text: draft })).json().advisories.bundledQuestions.missing).toHaveLength(1);
  });
});

describe("service-message rows", () => {
  it("records each delivery in the live month, flags avoidable text by the locked rules, and charges them once the number is past 1,000", async () => {
    await start();
    await send("Hi Nadia!", 0, { sendAnyway: true });
    await tick(app.ctx, at(10));
    const row = rows.service().find((r) => r.sender === "agent")!;
    expect(row).toMatchObject({ month: "2026-12", numberId: "KM-CARE", queue: "Kirana Care EN", conversationId: ID, avoidableRule: "greeting_only", charged: true });
    // Airis messages count too (the Pulse Check)
    expect(rows.service().some((r) => r.sender === "airis")).toBe(true);
    // the seeded December already used up the 1,000 free messages on this number, so what is sent now is charged
    expect(app.ctx.db.select().from(schema.waServiceMessages).all().filter((r) => r.month === "2026-12" && r.numberId === "KM-CARE" && r.id.startsWith("wa-h-")).length).toBeGreaterThan(1000);
    await send("Asia Roam is RM 38 for 7 days.", 100);
    await tick(app.ctx, at(110));
    expect(rows.service().filter((r) => r.conversationId === ID && r.sender === "agent").at(-1)!.charged).toBe(true);
  });
});
