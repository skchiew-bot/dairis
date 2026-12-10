import { afterEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { ChatDetail, LiveNextResponse, Session } from "@dairis/contracts";
import { schema } from "@dairis/db";
import { hashPassword } from "./auth/livePassword.js";
import { buildApp, type App } from "./app.js";
import type { AppEnv } from "./context.js";
import { chaseDue, nextChase } from "./live/chase.js";
import { tick } from "./chats/scheduler.js";
import { freshDb, waPayload, TEST_SIMULATOR_KEY } from "./testing.js";
import { SIMULATOR_KEY_HEADER } from "./auth/simulatorKey.js";
/** A call with no Live token here comes from the Simulator demo laptop: Chiew's Simulator session and the simulator's key (webhooks, customer turns). */
const simulatorSide = () => ({ [SIMULATOR_KEY_HEADER]: TEST_SIMULATOR_KEY, authorization: `Bearer ${app.ctx.sessions.create("chiew", "simulator").token}` });

/** Live chasing (live-ewallet.yaml chase, live/chase.ts): a Live customer the agent leaves waiting writes again, more impatient each time. */

const PASSWORD = "throwaway-test-password-2";
const ENV: AppEnv = {
  SIMULATOR_KEY: TEST_SIMULATOR_KEY,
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
  LIVE_USERNAME: "owner",
  LIVE_PASSWORD_HASH: hashPassword(PASSWORD),
  LIVE_ARRIVAL_MIN_SECONDS: "0",
  LIVE_ARRIVAL_MAX_SECONDS: "0",
};

let app: App;
let token = "";
afterEach(async () => {
  await app?.close();
});

const post = (url: string, payload?: unknown) => app.inject({ method: "POST", url, payload: payload as object, headers: token ? { authorization: `Bearer ${token}`, [SIMULATOR_KEY_HEADER]: TEST_SIMULATOR_KEY } : simulatorSide() });
const get = (url: string) => app.inject({ method: "GET", url, headers: { authorization: `Bearer ${token}` } });
const chase = () => app.ctx.scenarios.live.chase;
const at = (iso: string, seconds: number) => new Date(Date.parse(iso) + seconds * 1000);
const chatRow = (id: string) => app.ctx.db.select().from(schema.chats).where(eq(schema.chats.id, id)).get()!;
const lastCustomerAt = (id: string) => app.ctx.db.select().from(schema.messages).where(and(eq(schema.messages.chatId, id), eq(schema.messages.sender, "customer"))).all().map((m) => m.sentAt).sort().at(-1)!;
const chasedAudits = () => app.ctx.db.select().from(schema.auditEvents).where(eq(schema.auditEvents.action, "live.customer_chased")).all().map((r) => JSON.parse(r.payload ?? "{}"));

async function boot() {
  const { sqlite, db } = freshDb();
  app = await buildApp({ db, sqlite, env: ENV });
  token = "";
  const r = await post("/v1/auth/live", { username: "owner", password: PASSWORD });
  token = Session.parse(r.json()).token;
  expect((await post("/v1/agents/chiew/status", { status: "available" })).statusCode).toBe(200);
}

/** One Live customer arrives and writes their opener; returns the chat id and phone. */
async function arrive() {
  const a = LiveNextResponse.parse(await app.ctx.live.next());
  await post("/v1/channels/whatsapp/webhook", waPayload(a.from, a.opener));
  return a;
}

describe("Live chasing", () => {
  it("chases after firstAfterSeconds, then every everySeconds, more impatient each time, at most max times", async () => {
    await boot();
    const a = await arrive();
    expect(chatRow(a.chatId).agentId).toBe("chiew");
    const opener = lastCustomerAt(a.chatId);
    const c = chase();

    expect(await nextChase(app.ctx, at(opener, c.firstAfterSeconds - 1))).toBeNull();
    const sent: string[] = [];
    for (let n = 1; n <= c.max; n++) {
      const due = at(opener, c.firstAfterSeconds + (n - 1) * c.everySeconds + 1);
      const out = await nextChase(app.ctx, due);
      expect(out).toMatchObject({ chatId: a.chatId, number: n, queued: false, text: c.mockLines[n - 1].text });
      // Claimed: the next poll at the same moment sends nothing.
      expect(await nextChase(app.ctx, due)).toBeNull();
      // The simulator posts it like any customer message; the mood follows the line.
      await post("/v1/channels/whatsapp/webhook", waPayload(out!.from, out!.text));
      expect(ChatDetail.parse((await get(`/v1/chats/${a.chatId}`)).json()).emotion).toBe(c.mockLines[n - 1].emotion);
      sent.push(out!.text);
    }
    expect(await nextChase(app.ctx, at(opener, 3600))).toBeNull();
    expect(chasedAudits().map((p) => p.number)).toEqual([1, 2, 3]);
    expect(chasedAudits().every((p) => p.queued === false && p.source === "model")).toBe(true);
  });

  it("starts the count again after the agent replies, and never chases while the customer owes the reply", async () => {
    await boot();
    const a = await arrive();
    const opener = lastCustomerAt(a.chatId);
    const first = await nextChase(app.ctx, at(opener, chase().firstAfterSeconds + 1));
    expect(first?.number).toBe(1);
    await post("/v1/channels/whatsapp/webhook", waPayload(first!.from, first!.text));

    expect((await post(`/v1/chats/${a.chatId}/messages`, { text: "Thanks for waiting. Let me check your account now." })).statusCode).toBe(200);
    expect(chaseDue(app.ctx, chatRow(a.chatId), at(opener, 3600))).toBeNull();

    await post("/v1/channels/whatsapp/webhook", waPayload(a.from, "Okay, thank you."));
    const again = lastCustomerAt(a.chatId);
    expect(chaseDue(app.ctx, chatRow(a.chatId), at(again, chase().firstAfterSeconds - 1))).toBeNull();
    expect(chaseDue(app.ctx, chatRow(a.chatId), at(again, chase().firstAfterSeconds + 1))).toMatchObject({ number: 1, queued: false });
  });

  it("a customer still waiting for a free slot asks once, everySeconds after the second Kept Warm message", async () => {
    await boot();
    const arrived = [];
    for (let i = 0; i < 4; i++) arrived.push(await arrive());
    const waiting = arrived.map((x) => chatRow(x.chatId)).find((r) => r.agentId === null)!;
    const firstAt = (JSON.parse(waiting.state) as { keptWarm: { firstAt: string } }).keptWarm.firstAt;
    const followUp = app.ctx.scenarios.reminders.keepWarm.followUpAfterSeconds;

    // Before the second Kept Warm message there is no queue chase.
    expect(chaseDue(app.ctx, chatRow(waiting.id), at(firstAt, followUp + chase().everySeconds + 1))).toBeNull();
    await tick(app.ctx, at(firstAt, followUp + 1));
    expect(chaseDue(app.ctx, chatRow(waiting.id), at(firstAt, followUp + chase().everySeconds - 1))).toBeNull();

    const now = at(firstAt, followUp + chase().everySeconds + 1);
    const outs = [];
    for (let out = await nextChase(app.ctx, now); out; out = await nextChase(app.ctx, now)) outs.push(out);
    expect(outs.filter((o) => o.queued)).toEqual([expect.objectContaining({ chatId: waiting.id, number: 1, text: chase().queueLine.text })]);
    expect(chaseDue(app.ctx, chatRow(waiting.id), at(firstAt, 3600))).toBeNull();
  });

  it("serves POST /v1/simulator/live/chase: 204 when nothing is due", async () => {
    await boot();
    await arrive();
    expect((await post("/v1/simulator/live/chase")).statusCode).toBe(204);
  });
});
