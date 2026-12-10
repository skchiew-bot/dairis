import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { Journey, LiveNextResponse, NextStepDetails, OpenCaseResponse, SendMessageResponse, Session } from "@dairis/contracts";
import { schema } from "@dairis/db";
import { liveIssues, loadScenarios } from "@dairis/scenarios";
import { hashPassword } from "./auth/livePassword.js";
import { buildApp, type App } from "./app.js";
import type { AppEnv } from "./context.js";
import { freshDb, waPayload, TEST_SIMULATOR_KEY } from "./testing.js";
import { SIMULATOR_KEY_HEADER } from "./auth/simulatorKey.js";
/** A call with no Live token here comes from the Simulator demo laptop: Chiew's Simulator session and the simulator's key (webhooks, customer turns). */
const simulatorSide = () => ({ [SIMULATOR_KEY_HEADER]: TEST_SIMULATOR_KEY, authorization: `Bearer ${app.ctx.sessions.create("chiew", "simulator").token}` });

/** Live mode gaps: Case Check, No Next Step and LIVE_PERSONA_ORDER (docs/live-ewallet.md). Throwaway password, fictional customers, no network. */

const USER = "demo-owner";
const PASSWORD = "throwaway-test-password-2";
const BASE_ENV: AppEnv = {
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
  LIVE_USERNAME: USER,
  LIVE_PASSWORD_HASH: hashPassword(PASSWORD),
  LIVE_ARRIVAL_MIN_SECONDS: "0",
  LIVE_ARRIVAL_MAX_SECONDS: "0",
};
const ON: AppEnv = { NEXT_STEP_CHECK: "on" };

// The demo seed (about 290,000 rows) is built once per file. Doing it here, with room to spare, keeps the first test from paying for it against its own 5 s limit.
beforeAll(() => { freshDb(); }, 120_000);

let app: App;
afterEach(async () => {
  await app?.close();
});

async function boot(env: AppEnv = {}): Promise<App> {
  const { sqlite, db } = freshDb();
  app = await buildApp({ db, sqlite, env: { ...BASE_ENV, ...env } });
  return app;
}
const post = (url: string, payload: unknown, token?: string) => app.inject({ method: "POST", url, payload: payload as object, headers: token ? { authorization: `Bearer ${token}` } : simulatorSide() });
const get = (url: string, token?: string) => app.inject({ method: "GET", url, headers: token ? { authorization: `Bearer ${token}` } : simulatorSide() });
const auditRows = (action: string) => app.ctx.db.select().from(schema.auditEvents).where(eq(schema.auditEvents.action, action)).all();
const liveToken = async () => Session.parse((await post("/v1/auth/live", { username: USER, password: PASSWORD })).json()).token;
const simulatorToken = async () => Session.parse((await post("/v1/auth/demo", { mode: "simulator" })).json()).token;

/** One Live customer of the given persona has arrived and been assigned to the Live agent. */
async function arriveAs(persona: string, extra: AppEnv = {}) {
  await boot({ LIVE_PERSONA_ORDER: persona, ...extra });
  const live = await liveToken();
  expect((await post("/v1/agents/chiew/status", { status: "available" }, live)).statusCode).toBe(200);
  const a = LiveNextResponse.parse(await app.ctx.live.next());
  await post("/v1/channels/whatsapp/webhook", waPayload(a.from, a.opener));
  const chat = () => app.ctx.db.select().from(schema.chats).where(eq(schema.chats.id, a.chatId)).get()!;
  return { live, a, chat, persona: app.ctx.scenarios.live.personas.find((p) => p.id === persona)! };
}
const verify = (chatId: string) => app.ctx.db.update(schema.chats).set({ verified: true }).where(eq(schema.chats.id, chatId)).run();

describe("LIVE_PERSONA_ORDER", () => {
  it("cycles through the listed personas in order, then starts again", async () => {
    await boot({ LIVE_PERSONA_ORDER: " scam_victim, inquiry_limit ,waiver_repeat", LIVE_MAX_CUSTOMERS: "20" });
    await post("/v1/agents/chiew/status", { status: "available" }, await liveToken());
    const seen: string[] = [];
    for (let i = 0; i < 7; i++) {
      const r = LiveNextResponse.parse(await app.ctx.live.next());
      const row = app.ctx.db.select().from(schema.chats).where(eq(schema.chats.id, r.chatId)).get()!;
      seen.push(row.scenarioId);
      // Ending the chat frees its slot, so the next arrival is not "full".
      app.ctx.db.update(schema.chats).set({ section: "ended" }).where(eq(schema.chats.id, r.chatId)).run();
    }
    expect(seen).toEqual(["scam_victim", "inquiry_limit", "waiver_repeat", "scam_victim", "inquiry_limit", "waiver_repeat", "scam_victim"]);
  });

  it("fails at startup with a clear message for an unknown id", async () => {
    const { sqlite, db } = freshDb();
    await expect(buildApp({ db, sqlite, env: { ...BASE_ENV, LIVE_PERSONA_ORDER: "scam_victim,not_a_persona" } })).rejects.toThrow(/LIVE_PERSONA_ORDER names unknown persona id not_a_persona\. Known ids: abusive_unauthorised/);
  });

  it("unset keeps the weighted pick", async () => {
    await boot();
    await post("/v1/agents/chiew/status", { status: "available" }, await liveToken());
    app.ctx.live.setRand(() => 0);
    const r = LiveNextResponse.parse(await app.ctx.live.next());
    expect(app.ctx.db.select().from(schema.chats).where(eq(schema.chats.id, r.chatId)).get()!.scenarioId).toBe("abusive_unauthorised");
  });
});

describe("Case Check in Live", () => {
  it("the journey shows the persona's own verdict, and Open New Case opens a simulated case that Agent Brief lists", async () => {
    const { live, a, chat } = await arriveAs("waiver_paylater");
    const customerId = chat().customerId;
    const j = Journey.parse((await get(`/v1/customers/${customerId}/journey`, live)).json());
    expect(j.caseCheck).toMatchObject({ verdict: "New Case", action: "new", confidence: 0.94 });
    expect(j.caseCheck!.reasons[0]).toMatch(/first RM 10 PayLater late fee/);
    const opened = OpenCaseResponse.parse((await post(`/v1/chats/${a.chatId}/case`, { action: "new" }, live)).json());
    expect(opened.ticketId).toMatch(/^DEMO-\d{6}$/);
    expect(opened.alreadyOpen).toBe(false);
    expect(app.ctx.db.select().from(schema.tickets).where(eq(schema.tickets.id, opened.ticketId)).get()).toMatchObject({ customerId, status: "open" });
    expect(OpenCaseResponse.parse((await post(`/v1/chats/${a.chatId}/case`, { action: "new" }, live)).json()).alreadyOpen).toBe(true);
    expect(auditRows("case.opened").map((r) => r.target)).toEqual([a.chatId]);
    const panel = (await get(`/v1/chats/${a.chatId}/airis`, live)).json();
    expect(panel.openedCase).toMatchObject({ ticketId: opened.ticketId, action: "new" });
    expect(panel.brief.soFar).toContain(`Case ${opened.ticketId} opened`);
    expect((await post(`/v1/chats/${a.chatId}/case`, { action: "reopen" }, live)).statusCode).toBe(409);
    // World isolation: a Simulator session cannot see the Live customer's journey.
    expect((await get(`/v1/customers/${customerId}/journey`, await simulatorToken())).statusCode).toBe(404);
  });

  it("every Live verdict is New Case, and the repeat waiver says why it needs a supervisor", async () => {
    const s = loadScenarios();
    for (const p of s.live.personas) expect(p.caseCheck.verdict, p.id).toBe("New Case");
    const repeat = s.live.personas.find((p) => p.id === "waiver_repeat")!;
    expect(repeat.caseCheck.explanation).toMatch(/second late fee waiver request in 4 months/);
    expect(repeat.caseCheck.explanation).toMatch(/supervisor approval/);
    const { live, a, chat } = await arriveAs("waiver_repeat");
    const j = Journey.parse((await get(`/v1/customers/${chat().customerId}/journey`, live)).json());
    expect(j.caseCheck).toMatchObject({ verdict: "New Case", action: "new" });
    expect(OpenCaseResponse.parse((await post(`/v1/chats/${a.chatId}/case`, { action: "new" }, live)).json()).ticketId).toMatch(/^DEMO-/);
  });
});

describe("No Next Step in Live", () => {
  it("no flag before verification, a flag for the demoDraft after it, Send Anyway does not count, a sent reply with the next step stops the check", async () => {
    const { live, a, chat, persona } = await arriveAs("scam_victim", ON);
    const demo = persona.nextStep.demoDraft;
    const check = async (text: string) => (await post(`/v1/chats/${a.chatId}/messages/check`, { text }, live)).json().nextStep;
    expect(await check(demo)).toBeNull();
    expect((await get(`/v1/chats/${a.chatId}`, live)).json().nextStepDemoDraft).toBeNull();
    verify(a.chatId);
    expect((await get(`/v1/chats/${a.chatId}`, live)).json().nextStepDemoDraft).toBe(demo);
    expect(await check(demo)).toMatchObject({ title: "No Next Step" });
    const stopped = SendMessageResponse.parse((await post(`/v1/chats/${a.chatId}/messages`, { text: demo }, live)).json());
    expect(stopped.message).toBeNull();
    expect(stopped.nextStep).not.toBeNull();
    expect(auditRows("chat.next_step_flagged")).toHaveLength(1);
    const anyway = SendMessageResponse.parse((await post(`/v1/chats/${a.chatId}/messages`, { text: demo, skipNextStep: true }, live)).json());
    expect(anyway.message).not.toBeNull();
    expect(auditRows("chat.next_step_overridden")).toHaveLength(1);
    expect(JSON.parse(chat().state).nextStepGiven).toBeUndefined();
    expect(await check(demo)).not.toBeNull();
    // Find Verified Details returns the persona's details.
    const details = NextStepDetails.parse((await post(`/v1/chats/${a.chatId}/next-step/details`, {}, live)).json());
    expect(details).toEqual(persona.nextStep.verified);
    expect(auditRows("chat.next_step_details_retrieved")).toHaveLength(1);
    const full = `${demo} ${details.insert}`;
    const sent = SendMessageResponse.parse((await post(`/v1/chats/${a.chatId}/messages`, { text: full }, live)).json());
    expect(sent.message?.text).toBe(full);
    expect(JSON.parse(chat().state).nextStepGiven).toBe(true);
    expect(auditRows("chat.next_step_given")).toHaveLength(1);
    expect(await check(demo)).toBeNull();
    expect((await get(`/v1/chats/${a.chatId}`, live)).json().nextStepDemoDraft).toBeNull();
  });

  it("for every persona the insert passes the message check and its own rule, and the demoDraft is flagged", async () => {
    for (const id of loadScenarios().live.personas.map((p) => p.id)) {
      const { live, a, persona } = await arriveAs(id, ON);
      verify(a.chatId);
      const c = async (text: string) => (await post(`/v1/chats/${a.chatId}/messages/check`, { text }, live)).json();
      expect((await c(persona.nextStep.demoDraft)).nextStep, id).not.toBeNull();
      const good = await c(`${persona.nextStep.demoDraft} ${persona.nextStep.verified.insert}`);
      expect(good.nextStep, id).toBeNull();
      expect(good.check.result, id).toBe("passed");
      await app.close();
    }
  });
});

describe("Live close labels, placement and the suggested reply", () => {
  it("a chat closed under the abuse policy says so, a resolved one says Resolved, and the words come from the YAML", async () => {
    const { live, a } = await arriveAs("abusive_reload");
    const labels = app.ctx.scenarios.live.brand.closeLabels;
    expect(labels).toEqual({ resolved: "Chat Closed · Resolved", notResolved: "Chat Closed · Not Resolved", abusePolicy: "Chat Closed by Airis · Abuse Policy" });
    expect((await post(`/v1/chats/${a.chatId}/close`, { reason: "abuse_policy" }, live)).statusCode).toBe(200);
    expect((await get(`/v1/chats/${a.chatId}/airis`, live)).json().closed).toMatchObject({ label: labels.abusePolicy, reason: "abuse_policy" });
  });

  it("a resolved Live chat keeps the Resolved label", async () => {
    const { live, a } = await arriveAs("inquiry_limit");
    expect((await post(`/v1/chats/${a.chatId}/close`, { reason: "resolved" }, live)).statusCode).toBe(200);
    expect((await get(`/v1/chats/${a.chatId}/airis`, live)).json().closed).toMatchObject({ label: "Chat Closed · Resolved", reason: "resolved" });
  });

  it("a Live chat that waited for a slot goes to Active Chats when assigned, with a suggestion and a mood, and never to Pulse Check", async () => {
    await boot({ LIVE_PERSONA_ORDER: "inquiry_limit,inquiry_duitnow,inquiry_device,scam_victim" });
    const live = await liveToken();
    await post("/v1/agents/chiew/status", { status: "available" }, live);
    const arrivals = [];
    for (let i = 0; i < 4; i++) {
      const a = LiveNextResponse.parse(await app.ctx.live.next());
      await post("/v1/channels/whatsapp/webhook", waPayload(a.from, a.opener));
      arrivals.push(a);
    }
    const row = (id: string) => app.ctx.db.select().from(schema.chats).where(eq(schema.chats.id, id)).get()!;
    await app.ctx.engine.settled();
    expect(arrivals.slice(0, 3).map((a) => row(a.chatId).section)).toEqual(["active", "active", "active"]);
    expect(row(arrivals[3].chatId)).toMatchObject({ agentId: null, section: "warm" });
    expect((await post(`/v1/chats/${arrivals[0].chatId}/close`, { reason: "resolved" }, live)).statusCode).toBe(200);
    await app.ctx.engine.settled();
    expect(row(arrivals[3].chatId)).toMatchObject({ agentId: "chiew", section: "active" });
    expect(row(arrivals[3].chatId).emotion).toBeTruthy();
    expect((await get(`/v1/chats/${arrivals[3].chatId}/airis`, live)).json().suggestedReply).toBeTruthy();
    const list = (await get("/v1/chats", live)).json().chats as Array<{ section: string }>;
    expect(list.filter((c) => c.section === "pulse")).toHaveLength(0);
  });

  it("offers Use Suggested Reply once verified while there is a suggestion, and Close Chat after the agent has replied", async () => {
    const { live, a } = await arriveAs("inquiry_duitnow");
    const panel = () => get(`/v1/chats/${a.chatId}/airis`, live).then((r) => r.json());
    expect((await panel()).nextAgentAction).toBe("Verify Identity");
    await post(`/v1/chats/${a.chatId}/actions`, { type: "verify_identity" }, live);
    for (const t of ["[Answer: date of birth]", "[Answer: NRIC last 4]", "[Answer: phone number]"]) await post("/v1/channels/whatsapp/webhook", waPayload(a.from, t));
    await app.ctx.engine.settled();
    const p = await panel();
    expect(p.suggestedReply).toBeTruthy();
    expect(p.nextAgentAction).toBe("Use Suggested Reply");
    expect((await post(`/v1/chats/${a.chatId}/messages`, { text: p.suggestedReply }, live)).statusCode).toBe(200);
    const after = await panel();
    expect(after.suggestedReply).toBeNull();
    // With the next-step check off, verified plus an agent reply is enough: the action is now Close Chat, and it stays when the customer writes again.
    expect(after.nextAgentAction).toBe("Close Chat");
    await post("/v1/channels/whatsapp/webhook", waPayload(a.from, "Okay, how long will it take?"));
    await app.ctx.engine.settled();
    expect((await panel()).nextAgentAction).toBe("Close Chat");
  });
});

describe("Close Chat in Live", () => {
  it("is offered once the customer is verified and the next step has been given, and closing as Resolved sends the survey", async () => {
    const { live, a, persona } = await arriveAs("scam_victim", ON);
    const panel = () => get(`/v1/chats/${a.chatId}/airis`, live).then((r) => r.json());
    expect((await panel()).nextAgentAction).toBe("Verify Identity");
    await post(`/v1/chats/${a.chatId}/actions`, { type: "verify_identity" }, live);
    for (const t of ["[Answer: date of birth]", "[Answer: NRIC last 4]", "[Answer: phone number]"]) await post("/v1/channels/whatsapp/webhook", waPayload(a.from, t));
    await app.ctx.engine.settled();
    // Verified, but the next step has not been given yet: not Close Chat.
    expect((await panel()).nextAgentAction).not.toBe("Close Chat");
    const demo = persona.nextStep.demoDraft;
    expect(SendMessageResponse.parse((await post(`/v1/chats/${a.chatId}/messages`, { text: demo }, live)).json()).message).toBeNull();
    expect((await panel()).nextAgentAction).not.toBe("Close Chat");
    expect((await post(`/v1/chats/${a.chatId}/messages`, { text: `${demo} ${persona.nextStep.verified.insert}` }, live)).statusCode).toBe(200);
    expect((await panel()).nextAgentAction).toBe("Close Chat");
    // The next customer message brings a new suggestion, and Close Chat stays.
    await post("/v1/channels/whatsapp/webhook", waPayload(a.from, "Thank you, I will call now."));
    await app.ctx.engine.settled();
    expect((await panel()).nextAgentAction).toBe("Close Chat");
    const closed = await post(`/v1/chats/${a.chatId}/close`, { reason: "resolved" }, live);
    expect(closed.statusCode).toBe(200);
    expect(closed.json().survey.status).toBe("sent");
    expect(auditRows("survey.sent")).toHaveLength(1);
    expect((await panel()).closed.label).toBe("Chat Closed · Resolved");
  });

  it("a Not Resolved close holds the survey and says so in the banner", async () => {
    const { live, a } = await arriveAs("inquiry_limit");
    const closed = await post(`/v1/chats/${a.chatId}/close`, { reason: "pending_technician" }, live);
    expect(closed.json().survey.status).toBe("held");
    expect((await get(`/v1/chats/${a.chatId}/airis`, live)).json().closed.label).toBe("Chat Closed · Not Resolved");
  });
});

describe("a blocked reply in Live", () => {
  it("blocks an unconfirmed promise, offers a rewrite, and the rewrite passes the check so Use Rewrite can be sent", async () => {
    const { live, a } = await arriveAs("waiver_paylater");
    const blocked = (await post(`/v1/chats/${a.chatId}/messages`, { text: "I guarantee the late fee will be waived." }, live)).json();
    expect(blocked.message).toBeNull();
    expect(blocked.check).toMatchObject({ result: "blocked", reason: "unconfirmed_promise" });
    const rewrite = blocked.check.rewrite as string;
    expect((await post(`/v1/chats/${a.chatId}/messages/check`, { text: rewrite }, live)).json().check.result).toBe("passed");
    const sent = (await post(`/v1/chats/${a.chatId}/messages`, { text: "ignored", useRewrite: true }, live)).json();
    expect(sent.message.text).toBe(rewrite);
  });
});

describe("a verified Live chat is on step 1", () => {
  it("keeps the suggested reply and the mood, and runs No Next Step there until a reply gives it", async () => {
    const { live, a, chat, persona } = await arriveAs("inquiry_duitnow", ON);
    const panel = () => get(`/v1/chats/${a.chatId}/airis`, live).then((r) => r.json());
    expect(chat().step).toBe(0);
    expect((await panel()).suggestedReply).toBeTruthy();
    expect((await post(`/v1/chats/${a.chatId}/actions`, { type: "verify_identity" }, live)).statusCode).toBe(200);
    for (const t of ["[Answer: date of birth]", "[Answer: NRIC last 4]", "[Answer: phone number]"]) await post("/v1/channels/whatsapp/webhook", waPayload(a.from, t));
    await app.ctx.engine.settled();
    expect(chat()).toMatchObject({ step: 1, verified: true, emotion: persona.emotion });
    const p = await panel();
    expect(p.emotion).toBe(persona.emotion);
    expect(p.suggestedReply).toBeTruthy();
    const check = async (text: string) => (await post(`/v1/chats/${a.chatId}/messages/check`, { text }, live)).json().nextStep;
    expect(await check(persona.nextStep.demoDraft)).toMatchObject({ title: "No Next Step" });
    expect((await post(`/v1/chats/${a.chatId}/messages`, { text: `${persona.nextStep.demoDraft} ${persona.nextStep.verified.insert}` }, live)).statusCode).toBe(200);
    expect(await check(persona.nextStep.demoDraft)).toBeNull();
  });
});

describe("persona nextStep validation", () => {
  const s = loadScenarios();
  const issuesWith = (mut: (p: (typeof s.live.personas)[number]) => void) => {
    const live = structuredClone(s.live);
    mut(live.personas[0]);
    return liveIssues(live, s.kb);
  };
  it("passes the shipped file", () => expect(liveIssues(s.live, s.kb)).toEqual([]));
  it("flags an insert that misses its own mustMention", () => {
    expect(issuesWith((p) => { p.nextStep.verified.insert = "Please wait."; })).toEqual([expect.stringMatching(/abusive_unauthorised nextStep\.verified\.insert does not satisfy/)]);
  });
  it("flags a demoDraft that already gives the next step", () => {
    expect(issuesWith((p) => { p.nextStep.demoDraft = p.nextStep.verified.insert; })).toEqual([expect.stringMatching(/demoDraft must miss the next step/)]);
  });
  it("flags a promise and a source that is not one of the persona's articles", () => {
    expect(issuesWith((p) => { p.nextStep.verified.insert += " I promise."; })[0]).toMatch(/promise/);
    expect(issuesWith((p) => { p.nextStep.verified.source = "Sutera Pay policy KB-SP-12"; })[0]).toMatch(/source must cite one of its own articles/);
  });
});
