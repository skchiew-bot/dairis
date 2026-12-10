import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { ChatDetail, ChatList, ChatTimingSettings, SendMessageResponse, SendPausedError } from "@dairis/contracts";
import { schema } from "@dairis/db";
import { bearerFor, makeTestApp, PHONES, waPayload } from "./testing.js";
import { tick } from "./chats/scheduler.js";
import { getChatDetail } from "./chats/views.js";
import { sendPausedUntil } from "./chats/sendPause.js";
import { HttpError } from "./context.js";
import type { AppEnv } from "./context.js";
import type { App } from "./app.js";

/** Message Sent and the Send Pause (docs/send-pause.md section 4). The pause is on here (30 s) through the settings route; SEND_PAUSE=off is the test default. */
const ID = "C-1001";
const REPLY = "Asia Roam is RM 38 for 7 days.";
const NEXT = "It includes 5 GB of data for the week.";

let app: App;
let n = 0;
let t0 = 0;
/** A time `s` seconds after t0, which is taken after the customer's messages, so the messages sort in the order they were made. */
const at = (s: number) => new Date(t0 + s * 1000);

async function boot(env: AppEnv = {}, pauseSec: number | null = 30) {
  app = await makeTestApp({ AIRIS_AUTO_DELAY_MS: 0, ...env });
  if (pauseSec !== null) await put({ sendPauseSec: pauseSec });
  await post("/v1/agents/chiew/status", { status: "available" });
  await say(PHONES.nadia, "I’m going to Tokyo next week, will my data work?");
  await say(PHONES.nadia, "Yes, I’m here.");
  t0 = Date.now() + 5;
}
afterEach(async () => { await app?.close(); app = undefined as unknown as App; });

const post = (url: string, payload?: unknown) => app.inject({ method: "POST", url, payload: payload as object });
/** Settings changes need settings.manage: made as rina, the Team Lead. */
const put = async (payload: unknown, url = "/v1/settings/chat-timing") => app.inject({ method: "PUT", url, payload: payload as object, headers: await bearerFor(app) });
const say = async (phone: string, text: string) => {
  await post("/v1/channels/whatsapp/webhook", waPayload(phone, text, `sp-${++n}`));
  await app.ctx.engine.settled();
};
const engineSend = async (text: string, sec: number, extra: { sendAnyway?: boolean } = {}) => SendMessageResponse.parse(await app.ctx.engine.send(ID, { text, ...extra }, "chiew", at(sec)));
const pausedAt = (sec: number) => getChatDetail(app.ctx, ID, at(sec))!.sendPausedUntil;
const agentMsgs = () => app.ctx.db.select().from(schema.messages).where(eq(schema.messages.chatId, ID)).all().filter((m) => m.sender === "agent");
const counts = () => ({ messages: app.ctx.db.select().from(schema.messages).all().length, usage: app.ctx.db.select().from(schema.aiUsage).all().length, audits: app.ctx.db.select().from(schema.auditEvents).all().length });
const audits = (a: string) => app.ctx.db.select().from(schema.auditEvents).all().filter((x) => x.action === a);

describe("sendPausedUntil", () => {
  const m = (sender: string, s: number) => ({ sender, sentAt: at(s).toISOString() });
  it("is the last agent message plus the pause, until a customer message or the time passes", () => {
    t0 = Date.parse("2026-12-07T10:00:00.000Z");
    expect(sendPausedUntil([m("customer", 0), m("agent", 10)], 30, at(20))).toBe(at(40).toISOString());
    expect(sendPausedUntil([m("customer", 0), m("agent", 10), m("airis", 12)], 30, at(20))).toBe(at(40).toISOString());
    expect(sendPausedUntil([m("customer", 0), m("agent", 10), m("customer", 15)], 30, at(20))).toBeNull();
    expect(sendPausedUntil([m("customer", 0), m("agent", 10)], 30, at(40))).toBeNull();
    expect(sendPausedUntil([m("customer", 0), m("agent", 10)], 0, at(20))).toBeNull();
    expect(sendPausedUntil([m("customer", 0)], 30, at(20))).toBeNull();
  });
});

describe("a delivered send starts the pause", () => {
  beforeEach(() => boot());

  it("sendPausedUntil is the send time plus 30 s, and a second send gets 409 send_paused and writes nothing", async () => {
    const first = await post(`/v1/chats/${ID}/messages`, { text: REPLY });
    expect(first.statusCode).toBe(200);
    const sentAt = SendMessageResponse.parse(first.json()).message!.sentAt;
    const until = new Date(Date.parse(sentAt) + 30_000).toISOString();
    const detail = ChatDetail.parse((await app.inject(`/v1/chats/${ID}`)).json());
    expect(detail.sendPausedUntil).toBe(until);
    expect(ChatList.parse((await app.inject("/v1/chats")).json()).chats.find((c) => c.id === ID)!.sendPausedUntil).toBe(until);

    const before = counts();
    const second = await post(`/v1/chats/${ID}/messages`, { text: NEXT });
    expect(second.statusCode).toBe(409);
    const body = SendPausedError.parse(second.json());
    expect(body.pausedUntil).toBe(until);
    expect(body.message).toMatch(/^Message sent\. Send unlocks in \d+ seconds?, or as soon as the customer replies\.$/);
    expect(counts()).toEqual(before);
    expect(agentMsgs()).toHaveLength(1);
  });

  it("the 409 message counts the seconds left", async () => {
    await engineSend(REPLY, 0);
    const err = await app.ctx.engine.send(ID, { text: NEXT }, "chiew", at(6)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect((err as HttpError).statusCode).toBe(409);
    // docs/behavioral-intelligence.md 5.3: the body also lists the reasons the agent may give to send now (overrides are on by default).
    expect((err as HttpError).body).toEqual({
      code: "send_paused",
      message: "Message sent. Send unlocks in 24 seconds, or as soon as the customer replies.",
      pausedUntil: at(30).toISOString(),
      overrideReasons: [
        { reason: "correction", label: "Correction" },
        { reason: "urgent_safety", label: "Urgent Safety" },
        { reason: "customer_requested", label: "Customer Requested" },
        { reason: "essential_information", label: "Essential Information" },
      ],
    });
  });

  it("a customer message ends the pause at once and the next send is accepted", async () => {
    await engineSend(REPLY, 0);
    expect(pausedAt(1)).toBe(at(30).toISOString());
    await say(PHONES.nadia, "Thanks, what does it include?");
    expect(pausedAt(1)).toBeNull();
    const r = await post(`/v1/chats/${ID}/messages`, { text: NEXT });
    expect(r.statusCode).toBe(200);
    expect(SendMessageResponse.parse(r.json()).message).not.toBeNull();
  });

  it("the pause ends at 30 s (with a given time)", async () => {
    await engineSend(REPLY, 0);
    expect(pausedAt(29)).toBe(at(30).toISOString());
    expect(pausedAt(30)).toBeNull();
    await expect(app.ctx.engine.send(ID, { text: NEXT }, "chiew", at(29))).rejects.toMatchObject({ statusCode: 409 });
    const r = await engineSend(NEXT, 30);
    expect(r.message).not.toBeNull();
    expect(pausedAt(31)).toBe(at(60).toISOString());
  });
});

describe("sends that deliver nothing start no pause", () => {
  beforeEach(() => boot({ REPLY_CONSOLIDATION: "on", REPLY_CONSOLIDATION_MODE: "hold" }));

  it("a held send starts no pause, adding to the hold is accepted, and the pause starts when the hold is delivered", async () => {
    const held = await engineSend("Let me check the price for you.", 0);
    expect(held.consolidation).toMatchObject({ status: "held" });
    expect(pausedAt(1)).toBeNull();
    const added = await engineSend(REPLY, 5);
    expect(added.consolidation).toMatchObject({ status: "held", rule: "merge" });
    expect(pausedAt(6)).toBeNull();
    const dueAt = Date.parse(added.consolidation!.hold!.dueAt);
    await tick(app.ctx, new Date(dueAt));
    const [m] = agentMsgs();
    expect(m.sentAt).toBe(new Date(dueAt).toISOString());
    expect(pausedAt((dueAt - t0) / 1000 + 1)).toBe(new Date(dueAt + 30_000).toISOString());
    await expect(app.ctx.engine.send(ID, { text: NEXT }, "chiew", new Date(dueAt + 2000))).rejects.toMatchObject({ statusCode: 409 });
  });

  it("a greeting-only warning, a blocked greeting, a blocked draft and a debounced repeat start no pause", async () => {
    expect((await engineSend("Hi Nadia!", 0)).consolidation).toMatchObject({ status: "greeting_warning" });
    expect(pausedAt(1)).toBeNull();
    await put({ sendPauseSec: 30 });
    await put({ greetingMode: "block" }, "/v1/settings/reply-consolidation");
    expect((await engineSend("Hi Nadia!", 2)).consolidation).toMatchObject({ status: "greeting_blocked" });
    expect(pausedAt(3)).toBeNull();
    await put({ greetingMode: "warn" }, "/v1/settings/reply-consolidation");
    const blocked = await engineSend("I guarantee you won't pay anything extra", 4);
    expect(blocked.check.result).toBe("blocked");
    expect(blocked.message).toBeNull();
    expect(pausedAt(5)).toBeNull();
    expect((await engineSend("Let me check the price for you.", 6)).consolidation?.status).toBe("held");
    expect((await engineSend("Let me check the price for you.", 6.5)).consolidation?.status).toBe("debounced");
    expect(pausedAt(7)).toBeNull();
    expect(agentMsgs()).toHaveLength(0);
  });

  it("Send Now delivers the hold and starts the pause", async () => {
    await engineSend(REPLY, 0);
    expect(pausedAt(1)).toBeNull();
    const r = await post(`/v1/chats/${ID}/hold/send`);
    expect(r.statusCode).toBe(200);
    const sentAt = r.json().message.sentAt as string;
    expect(getChatDetail(app.ctx, ID, new Date(Date.parse(sentAt) + 1000))!.sendPausedUntil).toBe(new Date(Date.parse(sentAt) + 30_000).toISOString());
  });

  it("a reply sent separately (a link) starts the pause", async () => {
    const r = await engineSend("Details: https://example.test/roam", 0);
    expect(r.consolidation).toMatchObject({ status: "sent", rule: "exception_link" });
    expect(pausedAt(1)).toBe(at(30).toISOString());
    await expect(app.ctx.engine.send(ID, { text: NEXT }, "chiew", at(2))).rejects.toMatchObject({ statusCode: 409 });
  });

  it("Hold Send Now and Edit are accepted during a pause", async () => {
    // A reply is held while the pause is off; the pause is then switched on with a fresh agent message inside it.
    await put({ sendPauseSec: 0 });
    await engineSend("Details: https://example.test/roam", 0);
    await engineSend(REPLY, 1);
    await put({ sendPauseSec: 120 });
    expect(getChatDetail(app.ctx, ID)!.hold).not.toBeNull();
    expect(getChatDetail(app.ctx, ID)!.sendPausedUntil).not.toBeNull();
    expect((await post(`/v1/chats/${ID}/hold/cancel`)).statusCode).toBe(200);
    await put({ sendPauseSec: 0 });
    await engineSend(NEXT, 2);
    await put({ sendPauseSec: 120 });
    expect(getChatDetail(app.ctx, ID)!.sendPausedUntil).not.toBeNull();
    expect((await post(`/v1/chats/${ID}/hold/send`)).statusCode).toBe(200);
  });
});

describe("not sends, never paused", () => {
  beforeEach(() => boot());

  it("the Waiting for switch, identity checks, the presenter controls and the check and advise routes are accepted during a pause", async () => {
    await engineSend(REPLY, 0);
    expect(getChatDetail(app.ctx, ID)!.sendPausedUntil).not.toBeNull();
    expect((await post(`/v1/chats/${ID}/waiting`, { waitingOn: "agent" })).statusCode).toBe(200);
    expect((await post(`/v1/chats/${ID}/actions`, { type: "verify_identity" })).statusCode).toBe(200);
    expect((await post(`/v1/simulator/chats/${ID}/quiet`, { quiet: true })).statusCode).toBe(200);
    expect((await post(`/v1/simulator/chats/${ID}/quiet`, { quiet: false })).statusCode).toBe(200);
    expect((await post(`/v1/chats/${ID}/messages/check`, { text: NEXT })).statusCode).toBe(200);
    expect((await post(`/v1/chats/${ID}/messages/advise`, { text: NEXT })).statusCode).toBe(200);
  });
});

describe("the setting", () => {
  it("sendPauseSec 0 means no pause", async () => {
    await boot({}, 0);
    await engineSend(REPLY, 0);
    expect(pausedAt(1)).toBeNull();
    expect((await engineSend(NEXT, 1)).message).not.toBeNull();
  });

  it("validates 0 to 120 whole seconds and audits the change", async () => {
    await boot({}, null);
    expect(ChatTimingSettings.parse((await app.inject("/v1/settings/chat-timing")).json()).sendPauseSec).toBe(0);
    for (const bad of [-1, 121, 1.5, "30", null]) expect((await put({ sendPauseSec: bad })).statusCode, String(bad)).toBe(400);
    expect(audits("settings.updated").filter((a) => a.target === "chatTiming.sendPauseSec")).toHaveLength(0);
    for (const ok of [120, 0, 30]) expect((await put({ sendPauseSec: ok })).json().sendPauseSec).toBe(ok);
    const rows = audits("settings.updated").filter((a) => a.target === "chatTiming.sendPauseSec").map((a) => JSON.parse(a.payload as string));
    const change = (from: number, to: number) => ({ area: "chat-timing", before: { sendPauseSec: from }, after: { sendPauseSec: to } });
    expect(rows).toEqual([change(0, 120), change(120, 0), change(0, 30)]);
    // The same value again is not a change.
    await put({ sendPauseSec: 30 });
    expect(audits("settings.updated").filter((a) => a.target === "chatTiming.sendPauseSec")).toHaveLength(3);
  });

  it("SEND_PAUSE=off gives the default 0; without it the default is 30", async () => {
    app = await makeTestApp({});
    expect(ChatTimingSettings.parse((await app.inject("/v1/settings/chat-timing")).json()).sendPauseSec).toBe(0);
    await app.close();
    app = await makeTestApp({ SEND_PAUSE: "" });
    expect(ChatTimingSettings.parse((await app.inject("/v1/settings/chat-timing")).json()).sendPauseSec).toBe(30);
  });
});
