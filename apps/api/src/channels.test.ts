import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { ChatDetail, EmailInbound, InteractionChannel, LiveChatWebhook, SendMessageResponse, SimulatorEmailResponse, WebhookResponse, WhatsAppWebhook } from "@dairis/contracts";
import { schema } from "@dairis/db";
import { loadScenarios } from "@dairis/scenarios";
import { channelRules, customerBurst, SLOT_CHANNELS } from "./chats/channels.js";
import { tick } from "./chats/scheduler.js";
import { CHANNEL_ROUTES, customerPost } from "../../simulator/src/simulator.js";
import { makeTestApp, ANONYMOUS } from "./testing.js";
import { at, PHONES, useInboxApp } from "./inbox.helpers.js";
import type { AppEnv } from "./context.js";

/** Email and Live Chat (docs/agent-activity.md sections 6 and 7). */
let h: ReturnType<typeof useInboxApp>;
/** A fresh in-memory app for each test of the enclosing describe block, with these env flags (the test defaults otherwise). */
function withApp(env: AppEnv = {}) {
  const harness = useInboxApp(env);
  beforeEach(() => {
    h = harness;
  });
}
const ARJUN = { id: "cus-arjun", email: "arjun.menon@example.com", chatId: "C-1005" };
const BURST = loadScenarios().channels;
let n = 0;

const liveChat = (phone: string, text: string, messageId = `lc-${++n}`) => ({ sessionId: "lc-session", messageId, customer: { phone, name: "Test" }, text });
const email = (from: string, text: string, messageId = `em-${++n}`) => ({ messageId, from, subject: "Itemised bill for November", text });
async function sayOn(route: "whatsapp" | "live_chat" | "email", body: unknown) {
  const r = await h.post(CHANNEL_ROUTES[route], body);
  await h.app.ctx.engine.settled();
  return r;
}
const sayLive = (phone: string, text: string, id?: string) => sayOn("live_chat", liveChat(phone, text, id));
const sayEmail = (text: string, id?: string, from = ARJUN.email) => sayOn("email", email(from, text, id));
const summary = async (id: string) => (await h.list()).find((c) => c.id === id)!;
const send = (id: string, text: string) => h.post(`/v1/chats/${id}/messages`, { text });
/** WhatsApp Cost rows for a chat: service messages and reply interventions. */
const costRows = (id: string) => ({
  service: h.app.ctx.db.select().from(schema.waServiceMessages).all().filter((m) => m.conversationId === id).length,
  interventions: h.app.ctx.db.select().from(schema.replyInterventions).all().filter((m) => m.chatId === id).length,
});
const usedSlots = async () => (await h.app.inject("/v1/agents/chiew")).json().usedSlots as number;

describe("channelRules", () => {
  it("matches the table in docs/agent-activity.md section 6", () => {
    const table = (c: InteractionChannel) => {
      const r = channelRules(c);
      return { slot: r.takesSlot, sendPause: r.sendPause, holdAndMerge: r.holdAndMerge, burst: r.burst, cost: r.messagingCost, reminders: r.remindersAndAutoClose };
    };
    expect(table("email")).toEqual({ slot: false, sendPause: false, holdAndMerge: false, burst: false, cost: false, reminders: false });
    expect(table("live_chat")).toEqual({ slot: true, sendPause: true, holdAndMerge: true, burst: true, cost: false, reminders: true });
    expect(table("whatsapp")).toEqual({ slot: true, sendPause: true, holdAndMerge: true, burst: true, cost: true, reminders: true });
    // Email has no "Are you still there?" Pulse Check either: it opens in Active Chats.
    expect(InteractionChannel.options.map((c) => [c, channelRules(c).pulseCheck])).toEqual([["whatsapp", true], ["live_chat", true], ["email", false]]);
    expect(SLOT_CHANNELS).toEqual(["whatsapp", "live_chat"]);
  });

  it("is the only place in the API that checks a channel name", () => {
    const root = fileURLToPath(new URL(".", import.meta.url));
    const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : [join(dir, f)]));
    const check = /(===|!==)\s*"(whatsapp|live_chat|email)"|"(whatsapp|live_chat|email)"\s*(===|!==)|case "(whatsapp|live_chat|email)"/;
    const hits = files(root)
      .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && !f.endsWith(join("chats", "channels.ts")))
      .flatMap((f) => readFileSync(f, "utf8").split("\n").filter((l) => check.test(l)).map((l) => `${f.slice(root.length)}: ${l.trim()}`));
    // The one exception picks the demo email scenario for Customer Sends an Email; it decides no rule.
    expect(hits).toEqual([expect.stringMatching(/^routes[\\/]simulator\.ts: const sc = ctx\.scenarios\.chats\.find\(\(s\) => s\.arrival === "on_demand" && s\.channel === "email"\);$/)]);
  });
});

describe("POST /v1/channels/live-chat/webhook", () => {
  withApp();

  it("creates a live_chat chat that takes a slot, matched by the pre-chat form's phone, and audits it as channel:live_chat", async () => {
    await h.online();
    const r = await sayLive("+60 17-000 2290", "Hi, I want to compare Postpaid 69 and Postpaid 89.", "lc-a");
    expect(r.statusCode).toBe(200);
    expect(WebhookResponse.parse(r.json())).toEqual({ accepted: 1, results: [{ messageId: "lc-a", chatId: "C-1004", duplicate: false, assignedTo: "chiew" }] });
    expect(h.chatRow("C-1004")).toMatchObject({ channel: "live_chat", agentId: "chiew", section: "pulse", customerId: "cus-priya" });
    expect(await summary("C-1004")).toMatchObject({ channel: "live_chat", queued: false });
    expect(await usedSlots()).toBe(1);
    const [a] = h.audits("webhook.message_received");
    expect(a).toMatchObject({ actor: "channel:live_chat", target: "C-1004" });
    expect(JSON.parse(a.payload!)).toMatchObject({ messageId: "lc-a", customerId: "cus-priya", channel: "live_chat", chatCreated: true, assignedTo: "chiew", queued: false });
    expect(JSON.stringify(a.payload)).not.toContain("0002290");

    // the next message continues the same chat
    expect(WebhookResponse.parse((await sayLive(PHONES.priya, "Is there a contract?")).json()).results[0]).toMatchObject({ chatId: "C-1004", duplicate: false });
    expect(await h.list()).toHaveLength(1);
  });

  it("queues when every slot is full, and is assigned when one frees", async () => {
    await h.online();
    for (const p of [PHONES.nadia, PHONES.meiLing, PHONES.jason]) await h.say(p, "Hello");
    const r = WebhookResponse.parse((await sayLive(PHONES.priya, "Hello")).json()).results[0];
    expect(r).toMatchObject({ chatId: "C-1004", assignedTo: null });
    expect(await summary("C-1004")).toMatchObject({ channel: "live_chat", queued: true, agentId: null, section: "warm" });
    expect(JSON.parse(h.audits("webhook.message_received").at(-1)!.payload!)).toMatchObject({ channel: "live_chat", queued: true });
    await h.post("/v1/chats/C-1001/close", { reason: "resolved" });
    await h.app.ctx.engine.settled();
    expect(await summary("C-1004")).toMatchObject({ agentId: "chiew", queued: false });
  });

  it("ignores a repeated message id and changes nothing", async () => {
    await h.online();
    await sayLive(PHONES.priya, "one", "lc-1");
    const before = { messages: h.messages("C-1004").length, audits: h.audits("webhook.message_received").length };
    const dup = WebhookResponse.parse((await sayLive(PHONES.priya, "one", "lc-1")).json());
    expect(dup).toEqual({ accepted: 0, results: [{ messageId: "lc-1", chatId: "C-1004", duplicate: true, assignedTo: "chiew" }] });
    expect({ messages: h.messages("C-1004").length, audits: h.audits("webhook.message_received").length }).toEqual(before);
  });

  it("404s for an unknown phone (audited, masked) and 400s for a bad body", async () => {
    const r = await sayLive("60190009999", "Hi");
    expect(r.statusCode).toBe(404);
    expect(r.json().error).toBe("No customer matches that Live Chat phone number");
    const [a] = h.audits("webhook.unknown_customer");
    expect(a).toMatchObject({ actor: "channel:live_chat", target: null });
    expect(JSON.parse(a.payload!)).toEqual({ senders: ["***9999"] });
    expect((await h.post(CHANNEL_ROUTES.live_chat, { messageId: "x", text: "Hi" })).statusCode).toBe(400);
    expect(await h.list()).toHaveLength(0);
  });
});

describe("POST /v1/channels/email/inbound", () => {
  withApp();

  it("creates an email chat assigned to the available agent without a slot, even when all three slots are full", async () => {
    await h.online();
    for (const p of [PHONES.nadia, PHONES.meiLing, PHONES.jason]) await h.say(p, "Hello");
    expect(await usedSlots()).toBe(3);
    const r = await sayEmail("Hello, could you send me an itemised copy of my November bill?", "em-a");
    expect(WebhookResponse.parse(r.json())).toEqual({ accepted: 1, results: [{ messageId: "em-a", chatId: ARJUN.chatId, duplicate: false, assignedTo: "chiew" }] });
    // No Pulse Check on email: it opens in Active Chats, and Airis sends the customer nothing.
    expect(h.chatRow(ARJUN.chatId)).toMatchObject({ channel: "email", agentId: "chiew", section: "active", customerId: ARJUN.id });
    expect(h.messages(ARJUN.chatId).map((m) => m.sender)).toEqual(["customer"]);
    expect(await summary(ARJUN.chatId)).toMatchObject({ channel: "email", queued: false, waitingOn: "agent", burst: null });
    expect(await usedSlots()).toBe(3);
    const a = h.audits("webhook.message_received").at(-1)!;
    expect(a).toMatchObject({ actor: "channel:email", target: ARJUN.chatId });
    expect(JSON.parse(a.payload!)).toMatchObject({ messageId: "em-a", customerId: ARJUN.id, channel: "email", chatCreated: true, assignedTo: "chiew", queued: false });
    expect(a.payload).not.toContain("arjun.menon");

    // a fourth WhatsApp customer still queues: the email holds no slot
    expect(WebhookResponse.parse((await h.say(PHONES.priya, "Hello")).json()).results[0]).toMatchObject({ assignedTo: null });
  });

  it("the email frees no slot it never held: two WhatsApp chats and an email leave room for a third WhatsApp chat", async () => {
    await h.online();
    await h.say(PHONES.nadia, "Hello");
    await sayEmail("Hello");
    await h.say(PHONES.meiLing, "Hello");
    expect(WebhookResponse.parse((await h.say(PHONES.jason, "Hello")).json()).results[0]).toMatchObject({ assignedTo: "chiew" });
    expect(await usedSlots()).toBe(3);
  });

  it("matches the address in any letter case, continues the open email chat and ignores a repeat", async () => {
    await h.online();
    await sayEmail("Hello", "em-1", "Arjun.Menon@Example.com");
    const again = WebhookResponse.parse((await sayEmail("Re: hello", "em-2")).json()).results[0];
    expect(again).toMatchObject({ chatId: ARJUN.chatId, duplicate: false });
    const dup = WebhookResponse.parse((await sayEmail("Re: hello", "em-2")).json());
    expect(dup).toMatchObject({ accepted: 0, results: [{ duplicate: true }] });
    expect(h.messages(ARJUN.chatId)).toHaveLength(2);
    expect(h.audits("webhook.message_received")).toHaveLength(2);
  });

  it("404s for an unknown address (audited, masked) and 400s for a bad address", async () => {
    const r = await sayEmail("Hi", undefined, "someone@example.com");
    expect(r.statusCode).toBe(404);
    expect(r.json().error).toBe("No customer matches that email address");
    const [a] = h.audits("webhook.unknown_customer");
    expect(a).toMatchObject({ actor: "channel:email", target: null });
    expect(JSON.parse(a.payload!)).toEqual({ senders: ["s***@example.com"] });
    expect((await sayEmail("Hi", undefined, "not-an-address")).statusCode).toBe(400);
    expect(await h.list()).toHaveLength(0);
  });
});

describe("the pacing rules per channel, with reply consolidation and Kept Warm on", () => {
  withApp({ REPLY_CONSOLIDATION: "on", REPLY_CONSOLIDATION_MODE: "hold", KEEP_WARM: "on" });

  it("a queued Live Chat customer is kept warm; an email with nobody available waits unassigned, is never kept warm, and is handed out when an agent comes online", async () => {
    await sayLive(PHONES.priya, "Hello");
    expect(h.messages("C-1004").filter((m) => m.sender === "airis")).toHaveLength(1);
    expect(h.audits("airis.kept_warm")).toHaveLength(1);

    await sayEmail("Hello");
    expect(h.chatRow(ARJUN.chatId)).toMatchObject({ agentId: null, channel: "email" });
    await tick(h.app.ctx, new Date(Date.now() + 3_600_000));
    expect(h.messages(ARJUN.chatId).filter((m) => m.sender !== "customer")).toHaveLength(0);
    expect(h.audits("airis.kept_warm").map((a) => a.target)).not.toContain(ARJUN.chatId);
    await h.online();
    await h.app.ctx.engine.settled();
    expect(h.chatRow(ARJUN.chatId)).toMatchObject({ agentId: "chiew", section: "active" });
  });

  it("Live Chat holds and merges replies as WhatsApp does, but only WhatsApp records cost rows", async () => {
    await h.setTiming({ sendPauseSec: 0 });
    await h.online();
    await sayLive(PHONES.priya, "Hi, I want to compare Postpaid 69 and Postpaid 89.");
    await sayLive(PHONES.priya, "Yes, I’m here.");
    await h.say(PHONES.nadia, "I’m going to Tokyo next week, will my data work?");
    await h.say(PHONES.nadia, "Yes, I’m here.");
    for (const id of ["C-1004", "C-1001"]) {
      expect(ChatDetail.parse((await h.app.inject(`/v1/chats/${id}`)).json()).consolidationOn).toBe(true);
      const held = SendMessageResponse.parse((await send(id, "Let me check the price for you.")).json());
      expect(held.consolidation).toMatchObject({ status: "held" });
      const merged = SendMessageResponse.parse((await send(id, "Asia Roam is RM 38 for 7 days.")).json());
      expect(merged.consolidation).toMatchObject({ status: "held", rule: "merge" });
      await tick(h.app.ctx, new Date(Date.parse(merged.consolidation!.hold!.dueAt)));
      expect(h.messages(id).filter((m) => m.sender === "agent")).toHaveLength(1);
    }
    expect(costRows("C-1004")).toEqual({ service: 0, interventions: 0 });
    expect(costRows("C-1001").service).toBeGreaterThan(0);
    expect(costRows("C-1001").interventions).toBeGreaterThan(0);
  });

  it("Email has no send pause, no hold, no reminders or auto-close and no WhatsApp cost rows", async () => {
    await h.setTiming({ sendPauseSec: 30, remindersEnabled: true });
    await h.online();
    await sayEmail("Hello, could you send me an itemised copy of my November bill?");

    const first = SendMessageResponse.parse((await send(ARJUN.chatId, "Let me check the price for you.")).json());
    expect(first.message).not.toBeNull();
    // the same waiting note is held on Live Chat and WhatsApp; on Email it goes out at once
    expect(first.consolidation).toMatchObject({ status: "sent", hold: null });
    const detail = ChatDetail.parse((await h.app.inject(`/v1/chats/${ARJUN.chatId}`)).json());
    expect(detail).toMatchObject({ sendPausedUntil: null, sendPauseNext: null, consolidationOn: false });
    const second = await send(ARJUN.chatId, "I’ve sent the itemised November bill to your registered email address.");
    expect(second.statusCode).toBe(200);
    expect(SendMessageResponse.parse(second.json()).message).not.toBeNull();
    expect(h.messages(ARJUN.chatId).filter((m) => m.sender === "agent")).toHaveLength(2);

    // waiting on the customer for an hour: no reminder, no No Response close
    expect(await summary(ARJUN.chatId)).toMatchObject({ waitingOn: "customer", reminders: null });
    for (const min of [3, 6, 8, 30, 60]) await tick(h.app.ctx, new Date(Date.now() + min * 60_000));
    expect(h.messages(ARJUN.chatId).filter((m) => m.sender === "airis")).toHaveLength(0);
    expect(h.chatRow(ARJUN.chatId).section).toBe("active");
    expect(h.audits("chat.reminder_sent")).toHaveLength(0);

    expect(costRows(ARJUN.chatId)).toEqual({ service: 0, interventions: 0 });
  });
});

describe("customer burst", () => {
  withApp();
  const m = (sender: "customer" | "agent" | "airis", sec: number, tag: string | null = null, text = "…") => ({ sender, sentAt: at(sec), tag, text });
  const chat = (channel: InteractionChannel, section = "active") => ({ channel, section });

  it("is three or more customer messages within 30 s, with no company message after the first", () => {
    expect(customerBurst(chat("whatsapp"), [m("customer", 0), m("customer", 8), m("customer", 20)], BURST)).toEqual({
      count: 3, firstAt: at(0), lastAt: at(20), text: "The customer sent 3 messages in 20 seconds. Read them all, then answer in one reply.", settlesAt: null,
    });
    expect(customerBurst(chat("live_chat"), [m("customer", 0), m("customer", 5), m("customer", 9), m("customer", 12)], BURST)).toMatchObject({ count: 4, text: "The customer sent 4 messages in 12 seconds. Read them all, then answer in one reply." });
    expect(customerBurst(chat("whatsapp"), [m("customer", 0), m("customer", 0.4), m("customer", 0.8)], BURST)?.text).toBe("The customer sent 3 messages in 1 second. Read them all, then answer in one reply.");
    // two messages, or three spread over more than 30 s, are not a burst
    expect(customerBurst(chat("whatsapp"), [m("customer", 0), m("customer", 5)], BURST)).toBeNull();
    expect(customerBurst(chat("whatsapp"), [m("customer", 0), m("customer", 20), m("customer", 40)], BURST)).toBeNull();
  });

  it("clears once the agent or Airis writes to the customer, but not for an Airis note to the agent", () => {
    const three = [m("customer", 0), m("customer", 5), m("customer", 10)];
    expect(customerBurst(chat("whatsapp"), [...three, m("agent", 15)], BURST)).toBeNull();
    expect(customerBurst(chat("whatsapp"), [...three, m("airis", 15, "Airis to Customer · Kept Warm")], BURST)).toBeNull();
    expect(customerBurst(chat("whatsapp"), [...three, m("airis", 15, "Airis · Suggested Reply")], BURST)).toMatchObject({ count: 3 });
    // only the messages after the company message count
    expect(customerBurst(chat("whatsapp"), [m("customer", 0), m("customer", 2), m("agent", 4), m("customer", 6), m("customer", 8)], BURST)).toBeNull();
  });

  it("never counts identity answers, and is off for Email and for an ended chat", () => {
    const three = [m("customer", 0), m("customer", 5), m("customer", 10)];
    expect(customerBurst(chat("whatsapp"), [m("customer", 0), m("customer", 3, null, "[answer: date of birth]"), m("customer", 6)], BURST)).toBeNull();
    expect(customerBurst(chat("email"), three, BURST)).toBeNull();
    expect(customerBurst(chat("whatsapp", "ended"), three, BURST)).toBeNull();
  });

  it("shows on ChatSummary.burst through the API and clears when the agent replies", async () => {
    await h.setTiming({ sendPauseSec: 0 });
    await h.online();
    await sayLive(PHONES.priya, "Hi, I want to compare Postpaid 69 and Postpaid 89.");
    expect((await summary("C-1004")).burst).toBeNull(); // Airis's Pulse Check greeting followed the first message
    for (const text of ["Yes, I’m here.", "Which one has more data?", "And is there a contract?"]) await sayLive(PHONES.priya, text);
    const burst = (await summary("C-1004")).burst;
    expect(burst).toMatchObject({ count: 3 });
    expect(burst!.text).toMatch(/^The customer sent 3 messages in \d+ seconds?\. Read them all, then answer in one reply\.$/);
    expect(burst!.settlesAt).not.toBeNull();
    // The burst guard (docs/behavioral-intelligence.md 5.5) warns once while the customer is still explaining; the resend goes out.
    const warned = await send("C-1004", "Postpaid 89 has more data, and neither has a contract.");
    expect(warned.statusCode).toBe(409);
    expect(warned.json()).toMatchObject({ code: "burst_settling", count: 3 });
    expect((await send("C-1004", "Postpaid 89 has more data, and neither has a contract.")).statusCode).toBe(200);
    expect((await summary("C-1004")).burst).toBeNull();
  });

  it("is never shown for an email chat", async () => {
    await h.online();
    for (const text of ["Hello", "Also my address", "And one more thing"]) await sayEmail(text);
    expect((await summary(ARJUN.chatId)).burst).toBeNull();
  });
});

describe("ChatDetail.sendPauseNext", () => {
  withApp();
  /** Nadia and Mei Ling both answered the Pulse Check and wait on Chiew; Mei Ling has waited longer. */
  async function twoWaiting() {
    await h.setTiming({ sendPauseSec: 30 });
    await h.online();
    await h.say(PHONES.meiLing, "My wifi keeps dropping");
    await h.say(PHONES.meiLing, "Yes, I’m here.");
    await h.say(PHONES.nadia, "I’m going to Tokyo next week, will my data work?");
    await h.say(PHONES.nadia, "Yes, I’m here.");
  }

  it("names the other assigned chat that has waited longest on the agent, masked, while Send is paused", async () => {
    await twoWaiting();
    const before = ChatDetail.parse((await h.app.inject("/v1/chats/C-1001")).json());
    expect(before.sendPausedUntil).toBeNull();
    expect(before.sendPauseNext).toBeNull();
    expect((await send("C-1001", "Asia Roam is RM 38 for 7 days.")).statusCode).toBe(200);
    const detail = ChatDetail.parse((await h.app.inject("/v1/chats/C-1001")).json());
    expect(detail.sendPausedUntil).not.toBeNull();
    const mei = await summary("C-1002");
    expect(detail.sendPauseNext).toEqual({ chatId: "C-1002", customerName: mei.customerName, channel: "whatsapp", waitingSince: mei.waitingSince });
    expect(detail.sendPauseNext!.customerName).toBe("Mei Ling T.");
  });

  it("is null while paused when no other chat waits on the agent", async () => {
    await h.setTiming({ sendPauseSec: 30 });
    await h.online();
    await h.say(PHONES.nadia, "I’m going to Tokyo next week, will my data work?");
    await h.say(PHONES.nadia, "Yes, I’m here.");
    await h.say(PHONES.meiLing, "My wifi keeps dropping"); // waits on Mei Ling: the Pulse Check is unanswered
    await send("C-1001", "Asia Roam is RM 38 for 7 days.");
    const detail = ChatDetail.parse((await h.app.inject("/v1/chats/C-1001")).json());
    expect(detail.sendPausedUntil).not.toBeNull();
    expect(detail.sendPauseNext).toBeNull();
  });

  it("an email waiting on the agent can be the next chat, with its channel", async () => {
    await h.setTiming({ sendPauseSec: 30 });
    await h.online();
    await sayEmail("Hello, could you send me an itemised copy of my November bill?");
    await h.say(PHONES.nadia, "I’m going to Tokyo next week, will my data work?");
    await h.say(PHONES.nadia, "Yes, I’m here.");
    await send("C-1001", "Asia Roam is RM 38 for 7 days.");
    expect(ChatDetail.parse((await h.app.inject("/v1/chats/C-1001")).json()).sendPauseNext).toMatchObject({ chatId: ARJUN.chatId, channel: "email" });
  });
});

describe("POST /v1/simulator/email", () => {
  withApp();
  it("in Simulator mode asks the simulator for the demo email, audited, and creates nothing itself", async () => {
    const token = (await h.post("/v1/auth/demo", { mode: "simulator" })).json().token as string;
    await h.online();
    const r = await h.post("/v1/simulator/email", undefined, { authorization: `Bearer ${token}` });
    expect(r.statusCode).toBe(200);
    expect(SimulatorEmailResponse.parse(r.json())).toEqual({ requested: true, scenarioId: "arjun-itemised-bill" });
    expect(h.events.filter((e) => e.type === "simulator.email_requested")).toEqual([{ type: "simulator.email_requested", scenarioId: "arjun-itemised-bill" }]);
    const [a] = h.audits("simulator.email_requested");
    expect(a).toMatchObject({ actor: "chiew", target: null });
    expect(JSON.parse(a.payload!)).toEqual({ scenarioId: "arjun-itemised-bill", channel: "email" });
    expect(await h.list()).toHaveLength(0); // the simulator plays the customer; the API waits for its email

    // once the email has arrived, asking again is refused until a reset
    await sayEmail("Hello");
    const again = await h.post("/v1/simulator/email");
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toBe("The demo email has already arrived. Reset the demo to send it again.");
    expect(h.audits("simulator.email_requested")).toHaveLength(1);
  });

  it("is refused in Live Production to a production session (403) and to nobody (401), and audits nothing", async () => {
    const app = await makeTestApp({ LIVE_PRODUCTION_ENABLED: "true" });
    try {
      expect((await app.inject({ method: "POST", url: "/v1/simulator/email", headers: ANONYMOUS })).statusCode).toBe(401);
      const token = app.ctx.sessions.create("chiew", "production", "ewallet").token;
      const r = await app.inject({ method: "POST", url: "/v1/simulator/email", headers: { ...ANONYMOUS, authorization: `Bearer ${token}` } });
      expect(r.statusCode).toBe(403);
      expect(r.json().error).toBe("Customer Sends an Email is a demo control. Use Simulator mode.");
      expect(app.ctx.db.select().from(schema.auditEvents).all().map((x) => x.action)).not.toContain("simulator.email_requested");
    } finally {
      await app.close();
    }
  });
});

describe("simulator payloads", () => {
  withApp();
  const scenarios = loadScenarios().chats;
  const parsers = { whatsapp: WhatsAppWebhook, live_chat: LiveChatWebhook, email: EmailInbound } as const;

  it("each scenario posts to its own channel's route with a body its contract accepts", () => {
    expect(scenarios.map((s) => [s.customer.fullName, s.channel])).toEqual(expect.arrayContaining([["Nadia Aziz", "whatsapp"], ["Priya Nair", "live_chat"], ["Arjun Menon", "email"]]));
    for (const sc of scenarios) {
      const { path, body } = customerPost(sc, `sim-${sc.chatId}-0-0`, "hello", true);
      expect(path).toBe(CHANNEL_ROUTES[sc.channel]);
      parsers[sc.channel].parse(body);
    }
  });

  it("Live Chat sends the pre-chat phone; Email sends the address, the subject first and then a reply to the first email", () => {
    const priya = scenarios.find((s) => s.channel === "live_chat")!;
    expect(LiveChatWebhook.parse(customerPost(priya, "m1", "hi").body)).toMatchObject({ messageId: "m1", customer: { phone: priya.customer.phoneFull }, text: "hi" });
    const arjun = scenarios.find((s) => s.channel === "email")!;
    expect(EmailInbound.parse(customerPost(arjun, "m1", "hi", true).body)).toEqual({ messageId: "m1", from: ARJUN.email, subject: "Itemised bill for November", text: "hi" });
    expect(EmailInbound.parse(customerPost(arjun, "m2", "thanks").body)).toEqual({ messageId: "m2", from: ARJUN.email, subject: "Re: Itemised bill for November", text: "thanks", inReplyTo: `sim-${arjun.chatId}-0-0` });
  });

  it("the body is accepted by the API route it is posted to", async () => {
    await h.online();
    for (const sc of scenarios.filter((s) => s.world === "telco")) {
      const { path, body } = customerPost(sc, `sim-${sc.chatId}-0-0`, "Hello", true);
      const r = await h.post(path, body);
      expect([sc.id, r.statusCode]).toEqual([sc.id, 200]);
    }
    await h.app.ctx.engine.settled();
    const rows = h.app.ctx.db.select({ id: schema.chats.id, channel: schema.chats.channel }).from(schema.chats).all();
    expect(Object.fromEntries(rows.map((c) => [c.id, c.channel]))).toEqual({ "C-1001": "whatsapp", "C-1002": "whatsapp", "C-1003": "whatsapp", "C-1004": "live_chat", "C-1005": "email" });
    expect(h.app.ctx.db.select().from(schema.chats).where(eq(schema.chats.id, "C-1005")).get()).toMatchObject({ agentId: "chiew" });
  });
});
