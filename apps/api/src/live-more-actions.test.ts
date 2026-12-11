import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { AdviseDraftResponse, ChatDetail, LiveDemoDraftResponse, LiveNextResponse, LiveQuietResponse, SendMessageResponse, Session } from "@dairis/contracts";
import { schema } from "@dairis/db";
import { loadScenarios } from "@dairis/scenarios";
import { hashPassword } from "./auth/livePassword.js";
import { buildApp, type App } from "./app.js";
import type { AppEnv } from "./context.js";
import { chaseDue } from "./live/chase.js";
import { freshDb, waPayload } from "./testing.js";

/** More Chat Actions in Live (docs/live-ewallet.md, "More Chat Actions"). Throwaway password, fictional customers, Mock provider, no network. */

const USER = "demo-owner";
const PASSWORD = "throwaway-more-actions-password-1";
const BASE_ENV: AppEnv = {
  AI_PROVIDER: "mock",
  HEARTBEAT_MS: 15000,
  AIRIS_AUTO_DELAY_MS: 30000,
  CHAT_REMINDERS: "off",
  SEND_PAUSE: "off",
  NEXT_STEP_CHECK: "off",
  REPLY_CONSOLIDATION: "off",
  SMTP_HOST: "",
  MAILPIT_API: "http://127.0.0.1:1",
  LIVE_PRODUCTION_ENABLED: "true",
  LIVE_USERNAME: USER,
  LIVE_PASSWORD_HASH: hashPassword(PASSWORD),
  LIVE_ARRIVAL_MIN_SECONDS: "0",
  LIVE_ARRIVAL_MAX_SECONDS: "0",
};
const S = loadScenarios();

// The demo seed is built once per file, so the first test does not pay for it against its own limit.
beforeAll(() => { freshDb(); }, 120_000);

let app: App;
afterEach(async () => {
  await app?.close();
});

const post = (url: string, payload: unknown, token?: string) => app.inject({ method: "POST", url, payload: payload as object, headers: token ? { authorization: `Bearer ${token}` } : {} });
const get = (url: string, token?: string) => app.inject({ method: "GET", url, headers: token ? { authorization: `Bearer ${token}` } : {} });
const auditRows = (action: string) => app.ctx.db.select().from(schema.auditEvents).where(eq(schema.auditEvents.action, action)).all();
const customerMsgs = (chatId: string) => app.ctx.db.select().from(schema.messages).where(eq(schema.messages.chatId, chatId)).all().filter((m) => m.sender === "customer");

/** One Live customer of the given persona has arrived (opener posted) and been assigned to the Live agent. */
async function arriveAs(persona: string, extra: AppEnv = {}) {
  const { sqlite, db } = freshDb();
  app = await buildApp({ db, sqlite, env: { ...BASE_ENV, LIVE_PERSONA_ORDER: persona, ...extra } });
  const live = Session.parse((await post("/v1/auth/live", { username: USER, password: PASSWORD })).json()).token;
  expect((await post("/v1/agents/chiew/status", { status: "available" }, live)).statusCode).toBe(200);
  const a = LiveNextResponse.parse(await app.ctx.live.next());
  expect((await post("/v1/channels/whatsapp/webhook", waPayload(a.from, a.opener))).statusCode).toBe(200);
  await app.ctx.engine.settled();
  const chat = () => app.ctx.db.select().from(schema.chats).where(eq(schema.chats.id, a.chatId)).get()!;
  expect(chat().agentId).toBe("chiew");
  return { live, a, chat, persona: S.live.personas.find((p) => p.id === persona)! };
}

describe("Live: Customer Goes Quiet (Demo) and Customer Replies Again (Demo)", { timeout: 20_000 }, () => {
  it("a quiet AI customer neither replies nor chases; Replies Again answers what was left unanswered, through the webhook", async () => {
    const { live, a, chat, persona } = await arriveAs("inquiry_limit");
    const quiet = LiveQuietResponse.parse((await post(`/v1/live/chats/${a.chatId}/quiet`, { quiet: true }, live)).json());
    expect(quiet).toEqual({ chatId: a.chatId, quiet: true, replied: false });
    expect(ChatDetail.parse((await get(`/v1/chats/${a.chatId}`, live)).json()).customerQuiet).toBe(true);
    expect(JSON.parse(auditRows("live.customer_quiet")[0].payload!)).toEqual({ quiet: true, previous: false, replied: false });

    // The agent writes; the simulator asks for the customer's turn and is refused while quiet (the reply is owed).
    const sent = SendMessageResponse.parse((await post(`/v1/chats/${a.chatId}/messages`, { text: "Thanks for waiting. Let me check your wallet limit now." }, live)).json());
    expect(sent.message).not.toBeNull();
    expect((await post("/v1/simulator/customer-turn", { chatId: a.chatId })).statusCode).toBe(409);
    expect(JSON.parse(chat().state).liveQuietOwed).toBe(true);
    // A quiet customer does not chase, however long the wait (live/chase.ts).
    const far = new Date(Date.now() + 24 * 3600_000);
    expect(chaseDue(app.ctx, chat(), far)).toBeNull();

    const before = customerMsgs(a.chatId).length;
    const again = LiveQuietResponse.parse((await post(`/v1/live/chats/${a.chatId}/quiet`, { quiet: false }, live)).json());
    expect(again).toEqual({ chatId: a.chatId, quiet: false, replied: true });
    await app.ctx.engine.settled();
    const after = customerMsgs(a.chatId);
    expect(after).toHaveLength(before + 1);
    // The Mock plays the persona's mockLines in order: the opener was the first customer message, so this is the first mock line.
    expect(persona.mockLines).toContain(after.at(-1)!.text);
    expect(after.at(-1)!.id).toMatch(new RegExp(`^sim-live-${a.chatId}-resume-`));
    expect(JSON.parse(chat().state)).toMatchObject({ quiet: false, liveQuietOwed: false });
    expect(JSON.parse(auditRows("live.customer_quiet")[1].payload!)).toEqual({ quiet: false, previous: true, replied: true });
    expect(auditRows("simulator.customer_turn").length).toBeGreaterThanOrEqual(1);
    expect(ChatDetail.parse((await get(`/v1/chats/${a.chatId}`, live)).json()).customerQuiet).toBe(false);
  });

  it("Replies Again with nothing owed sends nothing (a pending simulator reply still comes on its own)", async () => {
    const { live, a } = await arriveAs("inquiry_duitnow");
    await post(`/v1/live/chats/${a.chatId}/quiet`, { quiet: true }, live);
    const before = customerMsgs(a.chatId).length;
    const r = LiveQuietResponse.parse((await post(`/v1/live/chats/${a.chatId}/quiet`, { quiet: false }, live)).json());
    expect(r.replied).toBe(false);
    expect(customerMsgs(a.chatId)).toHaveLength(before);
    // Pressing it twice is harmless and still audited.
    expect(LiveQuietResponse.parse((await post(`/v1/live/chats/${a.chatId}/quiet`, { quiet: false }, live)).json()).replied).toBe(false);
    expect(auditRows("live.customer_quiet")).toHaveLength(3);
  });

  it("is for Live sessions and Live chats only: 401 without a session, 403 for a Simulator session, 404 for a Simulator chat, 409 once ended, 400 on a bad body", async () => {
    const { live, a } = await arriveAs("inquiry_device");
    const sim = Session.parse((await post("/v1/auth/demo", { mode: "simulator" })).json()).token;
    expect((await post(`/v1/live/chats/${a.chatId}/quiet`, { quiet: true })).statusCode).toBe(401);
    expect((await post(`/v1/live/chats/${a.chatId}/quiet`, { quiet: true }, sim)).statusCode).toBe(403);
    expect((await post(`/v1/live/chats/${a.chatId}/demo-draft`, { kind: "technical" }, sim)).statusCode).toBe(403);
    expect((await post("/v1/live/chats/C-1002/quiet", { quiet: true }, live)).statusCode).toBe(404);
    expect((await post("/v1/live/chats/C-1002/demo-draft", { kind: "technical" }, live)).statusCode).toBe(404);
    expect((await post(`/v1/live/chats/${a.chatId}/quiet`, { quiet: "yes" }, live)).statusCode).toBe(400);
    expect((await post(`/v1/live/chats/${a.chatId}/demo-draft`, { kind: "another_account" }, live)).statusCode).toBe(400);
    // The Simulator's own controls stay Simulator-only (unchanged).
    expect((await post(`/v1/simulator/chats/${a.chatId}/quiet`, { quiet: true }, live)).statusCode).toBe(403);
    expect((await post(`/v1/simulator/chats/${a.chatId}/another-account`, {}, live)).statusCode).toBe(403);
    app.ctx.db.update(schema.chats).set({ section: "ended" }).where(eq(schema.chats.id, a.chatId)).run();
    expect((await post(`/v1/live/chats/${a.chatId}/quiet`, { quiet: true }, live)).statusCode).toBe(409);
    expect(auditRows("live.customer_quiet")).toHaveLength(0);
    expect(auditRows("live.demo_draft")).toHaveLength(0);
  });
});

describe("Live: Agent Types a Technical Reply (Demo) and an Incomplete Reply (Demo)", { timeout: 20_000 }, () => {
  it("gives the persona's technical draft, which the Articulator AI flags as Hard to Follow, and audits it", async () => {
    const { live, a, persona } = await arriveAs("waiver_paylater");
    const r = LiveDemoDraftResponse.parse((await post(`/v1/live/chats/${a.chatId}/demo-draft`, { kind: "technical" }, live)).json());
    expect(r).toEqual({ chatId: a.chatId, kind: "technical", text: persona.technicalDraft });
    expect(JSON.parse(auditRows("live.demo_draft")[0].payload!)).toEqual({ kind: "technical", persona: "waiver_paylater", length: persona.technicalDraft.length });
    const advice = AdviseDraftResponse.parse((await post(`/v1/chats/${a.chatId}/messages/advise`, { text: r.text }, live)).json());
    expect(advice.articulator?.fit).toBe("hard");
    expect(advice.articulator?.hardWords.length).toBeGreaterThanOrEqual(2);
    // Nothing was sent: the draft only goes in the reply box.
    expect(app.ctx.db.select().from(schema.messages).where(eq(schema.messages.chatId, a.chatId)).all().filter((m) => m.sender === "agent")).toHaveLength(0);
  });

  it("gives the persona's No Next Step demoDraft as the incomplete reply, which the check flags once verified", async () => {
    const { live, a, persona } = await arriveAs("scam_victim", { NEXT_STEP_CHECK: "on" });
    const r = LiveDemoDraftResponse.parse((await post(`/v1/live/chats/${a.chatId}/demo-draft`, { kind: "incomplete" }, live)).json());
    expect(r).toEqual({ chatId: a.chatId, kind: "incomplete", text: persona.nextStep.demoDraft });
    expect(JSON.parse(auditRows("live.demo_draft")[0].payload!)).toMatchObject({ kind: "incomplete", persona: "scam_victim" });
    app.ctx.db.update(schema.chats).set({ verified: true }).where(eq(schema.chats.id, a.chatId)).run();
    const check = (await post(`/v1/chats/${a.chatId}/messages/check`, { text: r.text }, live)).json();
    expect(check.nextStep).toMatchObject({ title: "No Next Step" });
    // The technical draft covers the next step, so only the Articulator AI flags it.
    const tech = LiveDemoDraftResponse.parse((await post(`/v1/live/chats/${a.chatId}/demo-draft`, { kind: "technical" }, live)).json());
    const techCheck = (await post(`/v1/chats/${a.chatId}/messages/check`, { text: tech.text }, live)).json();
    expect(techCheck.nextStep).toBeNull();
    expect(techCheck.check.result).toBe("passed");
  });

  it("every persona's technical draft passes the message check and reads as Hard to Follow", async () => {
    // Abusive personas are left out here only for speed (Airis waits AIRIS_AUTO_DELAY_MS before it acts on them); packages/scenarios checks every persona's draft.
    for (const p of S.live.personas.filter((x) => x.type !== "abusive")) {
      const { live, a } = await arriveAs(p.id);
      const tech = LiveDemoDraftResponse.parse((await post(`/v1/live/chats/${a.chatId}/demo-draft`, { kind: "technical" }, live)).json());
      const c = (await post(`/v1/chats/${a.chatId}/messages/check`, { text: tech.text }, live)).json();
      expect(c.check.result, p.id).toBe("passed");
      expect(c.articulator?.fit, p.id).toBe("hard");
      await app.close();
    }
  }, 60_000);

  it("is refused while the chat waits for an agent", async () => {
    const { live, a } = await arriveAs("inquiry_limit");
    app.ctx.db.update(schema.chats).set({ agentId: null }).where(eq(schema.chats.id, a.chatId)).run();
    expect((await post(`/v1/live/chats/${a.chatId}/demo-draft`, { kind: "technical" }, live)).statusCode).toBe(409);
  });
});
