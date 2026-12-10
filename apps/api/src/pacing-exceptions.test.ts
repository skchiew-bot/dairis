import { afterEach, describe, expect, it } from "vitest";
import { BurstSettlingError, ChatList, SendMessageResponse, SendPausedError, type PauseOverrideReason } from "@dairis/contracts";
import { schema } from "@dairis/db";
import { CHANNEL_ROUTES } from "../../simulator/src/simulator.js";
import { bearerFor, makeTestApp, PHONES, waPayload } from "./testing.js";
import { HttpError, type AppEnv } from "./context.js";
import type { App } from "./app.js";

/** Pacing wave 2 (docs/behavioral-intelligence.md 5.3 and 5.5): the cooldown's controlled exceptions and the burst guard. */
const NADIA = "C-1001";
const PRIYA = "C-1004";
const ARJUN = "C-1005";
const REPLY = "Asia Roam is RM 38 for 7 days with 5 GB of data, so your data will work in Tokyo.";

let app: App;
let n = 0;
let t0 = 0;
const at = (s: number) => new Date(t0 + s * 1000);
afterEach(async () => {
  await app?.close();
  app = undefined as unknown as App;
});

const post = (url: string, payload?: unknown) => app.inject({ method: "POST", url, payload: payload as object });
/** Settings changes need settings.manage: Rina (Team Lead) makes them. */
const put = async (url: string, payload: unknown) => {
  const r = await app.inject({ method: "PUT", url, headers: await bearerFor(app, "rina"), payload: payload as object });
  if (r.statusCode !== 200) throw new Error(`PUT ${url} answered ${r.statusCode}`);
  return r;
};
const settle = () => app.ctx.engine.settled();
const sayWa = async (phone: string, text: string) => {
  await post("/v1/channels/whatsapp/webhook", waPayload(phone, text, `pe-${++n}`));
  await settle();
};
const sayLive = async (phone: string, text: string) => {
  await post(CHANNEL_ROUTES.live_chat, { sessionId: "pe-session", messageId: `pe-lc-${++n}`, customer: { phone, name: "Test" }, text });
  await settle();
};
const sayEmail = async (text: string) => {
  await post(CHANNEL_ROUTES.email, { messageId: `pe-em-${++n}`, from: "arjun.menon@example.com", subject: "Itemised bill for November", text });
  await settle();
};
const send = async (id: string, body: Record<string, unknown>, sec: number) => SendMessageResponse.parse(await app.ctx.engine.send(id, body as { text: string }, "chiew", at(sec)));
const refusal = async (id: string, body: Record<string, unknown>, sec: number) => {
  const err = await app.ctx.engine.send(id, body as { text: string }, "chiew", at(sec)).then(() => null, (e: unknown) => e);
  expect(err).toBeInstanceOf(HttpError);
  expect((err as HttpError).statusCode).toBe(409);
  return (err as HttpError).body as Record<string, unknown>;
};
const audits = (action: string) => app.ctx.db.select().from(schema.auditEvents).all().filter((a) => a.action === action).map((a) => JSON.parse(a.payload ?? "{}") as Record<string, unknown>);

/** Nadia on WhatsApp with a 30 s cooldown; t0 is taken after her messages. */
async function boot(env: AppEnv = {}, pauseSec = 30) {
  app = await makeTestApp({ AIRIS_AUTO_DELAY_MS: 0, ...env });
  await put("/v1/settings/chat-timing", { sendPauseSec: pauseSec });
  await post("/v1/agents/chiew/status", { status: "available" });
  await sayWa(PHONES.nadia, "I’m going to Tokyo next week, will my data work?");
  t0 = Date.now() + 5;
}

describe("5.3 controlled exceptions", () => {
  it.each([
    ["link", "Here are the Asia Roam details: https://example.test/asia-roam"],
    ["document", "[Document: Asia Roam terms.pdf]"],
    ["payment", "To settle the Asia Roam charge, pay by bank transfer to the account on your bill."],
    ["legal", "Terms and conditions apply to Asia Roam."],
  ])("essential content (%s) goes out during the cooldown, audited chat.send_pause_exception", async (kind, text) => {
    await boot();
    await send(NADIA, { text: REPLY }, 0);
    const r = await send(NADIA, { text }, 5);
    expect(r.message?.text).toBe(text);
    expect(audits("chat.send_pause_exception")).toEqual([{ kind, pausedUntil: at(30).toISOString() }]);
  });

  it("with essentialBypass off, essential content waits like any reply", async () => {
    await boot();
    await put("/v1/settings/pacing", { essentialBypass: false });
    await send(NADIA, { text: REPLY }, 0);
    await refusal(NADIA, { text: "Terms and conditions apply to Asia Roam." }, 5);
    expect(audits("chat.send_pause_exception")).toEqual([]);
  });

  it("the 409 lists the override reasons; each reason sends at once and is audited with its note and the cooldown end", async () => {
    await boot();
    await send(NADIA, { text: REPLY }, 0);
    const body = SendPausedError.parse(await refusal(NADIA, { text: "You’re only charged once Asia Roam starts." }, 2));
    expect(body.overrideReasons).toEqual([
      { reason: "correction", label: "Correction" },
      { reason: "urgent_safety", label: "Urgent Safety" },
      { reason: "customer_requested", label: "Customer Requested" },
      { reason: "essential_information", label: "Essential Information" },
    ]);
    const reasons: PauseOverrideReason[] = ["correction", "urgent_safety", "customer_requested", "essential_information"];
    const texts = ["Sorry, Asia Roam starts when you land, not before.", "Please keep your phone charged while you travel.", "Here is the Asia Roam price again: RM 38 for 7 days.", "You’re only charged once Asia Roam starts."];
    for (const [i, reason] of reasons.entries()) {
      const r = await send(NADIA, { text: texts[i], pauseOverride: { reason, note: i === 0 ? "Wrong start date" : undefined }, acknowledgeWarnings: true }, 3 + i);
      expect(r.message?.text).toBe(texts[i]);
    }
    const rows = audits("chat.send_pause_override");
    expect(rows.map((r) => r.reason)).toEqual(reasons);
    expect(rows[0]).toEqual({ reason: "correction", note: "Wrong start date", pausedUntil: at(30).toISOString() });
    expect(rows[1]).toEqual({ reason: "urgent_safety", note: null, pausedUntil: at(33).toISOString() });
  });

  it("with overrides off the 409 lists no reasons and a resend with a reason is refused", async () => {
    await boot();
    await put("/v1/settings/pacing", { overridesAllowed: false });
    await send(NADIA, { text: REPLY }, 0);
    const body = SendPausedError.parse(await refusal(NADIA, { text: "Sorry, one more thing.", pauseOverride: { reason: "correction" } }, 2));
    expect(body.overrideReasons).toEqual([]);
    expect(audits("chat.send_pause_override")).toEqual([]);
  });

  it("an override that validation then stops is not audited as an override", async () => {
    await boot();
    await send(NADIA, { text: REPLY }, 0);
    const r = await send(NADIA, { text: "Please rate us 5 stars!", pauseOverride: { reason: "correction" } }, 2);
    expect(r.message).toBeNull();
    expect(audits("chat.send_pause_override")).toEqual([]);
  });

  it("Live Chat uses liveChatPauseSec when it is set; WhatsApp keeps chat timing's sendPauseSec", async () => {
    await boot();
    await put("/v1/settings/pacing", { liveChatPauseSec: 5 });
    await sayLive(PHONES.priya, "Hi, I want to compare Postpaid 69 and Postpaid 89.");
    t0 = Date.now() + 5;
    const text = "Postpaid 89 gives you 80 GB instead of 40 GB, plus 5 GB of roaming data each month.";
    await send(PRIYA, { text }, 0);
    await refusal(PRIYA, { text: "It costs RM 20 more a month." }, 3);
    expect((await send(PRIYA, { text: "It costs RM 20 more a month." }, 6)).message).not.toBeNull();
    const chats = ChatList.parse((await app.inject("/v1/chats")).json()).chats;
    expect(Date.parse(chats.find((c) => c.id === PRIYA)!.sendPausedUntil!)).toBe(at(11).getTime());
    await send(NADIA, { text: REPLY }, 0);
    await refusal(NADIA, { text: "You’re only charged once Asia Roam starts." }, 6);
  });
});

describe("5.5 burst guard", () => {
  /** Nadia's Pulse Check greeting, then three customer messages in a row: a burst, still settling for 8 s after the last. */
  async function burst() {
    await boot({}, 0);
    for (const text of ["Yes, I’m here.", "Which add-on is cheapest?", "And does it include calls?"]) await sayWa(PHONES.nadia, text);
    const last = app.ctx.db.select().from(schema.messages).all().filter((m) => m.chatId === NADIA && m.sender === "customer").at(-1)!;
    return Date.parse(last.sentAt);
  }
  const reply = { text: "Asia Roam 7D is the cheapest at RM 38, and calls are charged at roaming rates." };

  it("ChatSummary.burst.settlesAt is the customer's last message plus burstSettleSec", async () => {
    const lastMs = await burst();
    const b = ChatList.parse((await app.inject("/v1/chats")).json()).chats.find((c) => c.id === NADIA)!.burst!;
    expect(b.count).toBe(3);
    expect(Date.parse(b.settlesAt!)).toBe(lastMs + 8000);
  });

  it("warns once per burst with 409 burst_settling (audited), then the next send goes out", async () => {
    await burst();
    const err = await app.ctx.engine.send(NADIA, reply, "chiew").then(() => null, (e: unknown) => e as HttpError);
    expect(err?.statusCode).toBe(409);
    const body = BurstSettlingError.parse(err!.body);
    expect(body).toMatchObject({ code: "burst_settling", count: 3 });
    expect(body.message).toMatch(/^The customer is still explaining: 3 messages so far\. Read them all first\. Send is fine in \d+ seconds, or send now\.$/);
    expect(audits("chat.burst_guard_warned")).toEqual([{ count: 3, firstAt: expect.any(String), settlesAt: body.settlesAt }]);
    expect(app.ctx.db.select().from(schema.messages).all().filter((m) => m.chatId === NADIA && m.sender === "agent")).toHaveLength(0);
    const sent = SendMessageResponse.parse(await app.ctx.engine.send(NADIA, reply, "chiew"));
    expect(sent.message?.text).toBe(reply.text);
    expect(audits("chat.burst_guard_warned")).toHaveLength(1);
    expect(audits("chat.burst_guard_overridden")).toEqual([]);
  });

  it("ignoreBurst sends at once and is audited chat.burst_guard_overridden", async () => {
    await burst();
    const sent = SendMessageResponse.parse(await app.ctx.engine.send(NADIA, { ...reply, ignoreBurst: true }, "chiew"));
    expect(sent.message).not.toBeNull();
    expect(audits("chat.burst_guard_warned")).toEqual([]);
    expect(audits("chat.burst_guard_overridden")).toEqual([{ count: 3, firstAt: expect.any(String), settlesAt: expect.any(String) }]);
  });

  it("no guard once the burst has settled", async () => {
    const lastMs = await burst();
    const sent = SendMessageResponse.parse(await app.ctx.engine.send(NADIA, reply, "chiew", new Date(lastMs + 8001)));
    expect(sent.message).not.toBeNull();
    expect(audits("chat.burst_guard_warned")).toEqual([]);
  });

  it("no guard with burstGuard off", async () => {
    await burst();
    await put("/v1/settings/pacing", { burstGuard: "off" });
    expect(SendMessageResponse.parse(await app.ctx.engine.send(NADIA, reply, "chiew")).message).not.toBeNull();
    expect(audits("chat.burst_guard_warned")).toEqual([]);
  });

  it("no guard on Email (no burst rule)", async () => {
    await boot({}, 0);
    for (const text of ["Hello, I need my itemised November bill.", "It is for a company claim.", "Please send it soon."]) await sayEmail(text);
    const sent = SendMessageResponse.parse(await app.ctx.engine.send(ARJUN, { text: "I’ve sent the itemised November bill to your registered email address." }, "chiew"));
    expect(sent.message).not.toBeNull();
    expect(audits("chat.burst_guard_warned")).toEqual([]);
  });
});
