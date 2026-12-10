import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq, like } from "drizzle-orm";
import type { z } from "zod";
import { CloseChatResponse, EvaluationList, LiveNextResponse, MailboxReadResponse, Session, SurveyInsightsView, SurveyItem, SurveyReplyResponse } from "@dairis/contracts";
import { schema } from "@dairis/db";
import { customerEmail, sendMail } from "@dairis/mail";
import { startFakeMailpit, type FakeMailpit } from "../../../tests/support/fake-mailpit.js";
import { hashPassword } from "./auth/livePassword.js";
import { buildApp, type App } from "./app.js";
import type { AppEnv } from "./context.js";
import type { AirisModel, AirisRunResult, AirisTask } from "./ai/types.js";
import type { Models } from "./ai/service.js";
import { worldOf } from "./routes/events.js";
import { freshDb, waPayload, TEST_SIMULATOR_KEY } from "./testing.js";
import { SIMULATOR_KEY_HEADER } from "./auth/simulatorKey.js";
/** A call with no Live token here comes from the Simulator demo laptop: Chiew's Simulator session and the simulator's key (webhooks, customer turns). */
const simulatorSide = () => ({ [SIMULATOR_KEY_HEADER]: TEST_SIMULATOR_KEY, authorization: `Bearer ${app.ctx.sessions.create("chiew", "simulator").token}` });

/** Caira's survey in Live (docs/live-ewallet.md): close, email, AI customer reply, mailbox read, insight and evaluation. Throwaway password, fictional customers, a fake Mailpit, no network. */

const USER = "demo-owner";
const PASSWORD = "throwaway-test-password-3";
const TELCO_FROM = "caira-survey@kirana.demo";
const LIVE_FROM = "caira-survey@suterapay.demo";
let mailpit: FakeMailpit;
let app: App;

beforeAll(async () => {
  mailpit = await startFakeMailpit();
  freshDb();
}, 120_000);
afterAll(() => mailpit.stop());
beforeEach(() => mailpit.reset());
afterEach(async () => {
  await app?.close();
});

const env = (extra: AppEnv = {}): AppEnv => ({
  SIMULATOR_KEY: TEST_SIMULATOR_KEY,
  AI_PROVIDER: "mock",
  HEARTBEAT_MS: 15000,
  AIRIS_AUTO_DELAY_MS: 30000,
  CHAT_REMINDERS: "off",
  SEND_PAUSE: "off",
  NEXT_STEP_CHECK: "off",
  REPLY_CONSOLIDATION: "off",
  SMTP_HOST: "127.0.0.1",
  SMTP_PORT: mailpit.smtpPort,
  MAILPIT_API: mailpit.apiUrl,
  SURVEY_FROM: TELCO_FROM,
  LIVE_PRODUCTION_ENABLED: "true",
  LIVE_USERNAME: USER,
  LIVE_PASSWORD_HASH: hashPassword(PASSWORD),
  LIVE_ARRIVAL_MIN_SECONDS: "0",
  LIVE_ARRIVAL_MAX_SECONDS: "0",
  ...extra,
});
async function boot(extra: AppEnv = {}, liveModels?: Models) {
  const { sqlite, db } = freshDb();
  app = await buildApp({ db, sqlite, env: env(extra), liveModels });
  return app;
}
const post = (url: string, payload: unknown, token?: string) => app.inject({ method: "POST", url, payload: payload as object, headers: token ? { authorization: `Bearer ${token}` } : simulatorSide() });
const get = (url: string, token?: string) => app.inject({ method: "GET", url, headers: token ? { authorization: `Bearer ${token}` } : simulatorSide() });
const auditRows = (action: string) => app.ctx.db.select().from(schema.auditEvents).where(eq(schema.auditEvents.action, action)).all();
const liveToken = async () => Session.parse((await post("/v1/auth/live", { username: USER, password: PASSWORD })).json()).token;
const simulatorToken = async () => Session.parse((await post("/v1/auth/demo", { mode: "simulator" })).json()).token;

/** One Live customer of the given persona arrives, is assigned, and the chat is closed. Returns the close answer. */
async function closedAs(persona: string, reason: "resolved" | "abuse_policy" | "no_response" = "resolved") {
  const live = await liveToken();
  expect((await post("/v1/agents/chiew/status", { status: "available" }, live)).statusCode).toBe(200);
  const a = LiveNextResponse.parse(await app.ctx.live.next());
  await post("/v1/channels/whatsapp/webhook", waPayload(a.from, a.opener));
  const res = await post(`/v1/chats/${a.chatId}/close`, { reason }, live);
  expect(res.statusCode).toBe(200);
  return { live, a, closed: CloseChatResponse.parse(res.json()) };
}
const persona = (id: string) => app.ctx.scenarios.live.personas.find((p) => p.id === id)!;
const surveyReply = async (surveyId: string) => SurveyReplyResponse.parse((await post("/v1/simulator/survey-reply", { surveyId })).json());
/** What the simulator does: ask the API for the customer's words and email them to Mailpit. */
async function customerAnswers(surveyId: string) {
  const r = await surveyReply(surveyId);
  await sendMail({ host: "127.0.0.1", port: mailpit.smtpPort }, { from: r.from, to: r.to, subject: r.subject, text: r.text, inReplyTo: r.inReplyTo });
  return r;
}

describe("closing a Live chat", () => {
  it("sends the Sutera Pay survey to the Live survey address when the case is resolved", async () => {
    await boot({ LIVE_PERSONA_ORDER: "inquiry_limit" });
    const { live, a, closed } = await closedAs("inquiry_limit");
    expect(closed.survey).toMatchObject({ status: "sent", reason: null });
    expect(closed.ticketId).toMatch(/^DEMO-\d+$/);
    const mail = await mailpit.waitFor((m) => m.Subject.includes(closed.ticketId!));
    expect(mail.From.Address).toBe(LIVE_FROM);
    expect(mail.To[0].Address).toMatch(/@customers\.kirana\.demo$/);
    expect(mail.Subject).toBe(`How did we do? (Case ${closed.ticketId})`);
    expect(mail.Text).toContain("thank you for contacting Sutera Pay Care");
    // A Live name is masked down to its first letter, so the greeting carries no name and no mask dots.
    expect(mail.Text).not.toContain("•");
    expect(mail.Text).toContain("score from 1 (poor) to 5 (excellent)");
    expect(mail.Text).not.toMatch(/kirana mobile/i);
    expect(auditRows("survey.sent").map((r) => r.target)).toEqual([closed.survey.surveyId]);
    const panel = (await get(`/v1/chats/${a.chatId}/airis`, live)).json();
    expect(panel.surveyOnClose).toMatchObject({ status: "Sent by Email", tone: "ok", explanation: app.ctx.scenarios.live.brand.survey.sent });
    // The topic reads from the persona, not "General Enquiry".
    const item = SurveyItem.parse((await get(`/v1/surveys/${closed.survey.surveyId}`, live)).json());
    expect(item).toMatchObject({ topic: `${persona("inquiry_limit").label} · WhatsApp`, status: "sent", statusLabel: "Sent · Awaiting Reply" });
    expect(item.email?.body).toMatch(/^Hello, /);
  });

  it("holds the survey while the case is open, with the Live reason and no email", async () => {
    await boot({ LIVE_PERSONA_ORDER: "abusive_reload" });
    const { live, a, closed } = await closedAs("abusive_reload", "abuse_policy");
    expect(closed.survey).toMatchObject({ status: "held", reason: app.ctx.scenarios.live.brand.survey.heldReason });
    expect(mailpit.messages).toHaveLength(0);
    expect(auditRows("survey.held")).toHaveLength(1);
    const panel = (await get(`/v1/chats/${a.chatId}/airis`, live)).json();
    expect(panel.surveyOnClose).toMatchObject({ status: "Held · Case Open", tone: "amber", explanation: app.ctx.scenarios.live.brand.survey.heldReason });
    const item = SurveyItem.parse((await get(`/v1/surveys/${closed.survey.surveyId}`, live)).json());
    expect(item).toMatchObject({ status: "held", statusLabel: "Held · Case Open", heldReason: app.ctx.scenarios.live.brand.survey.heldReason });
  });

  it("sends no survey when a no-response close has no case", async () => {
    await boot({ LIVE_PERSONA_ORDER: "inquiry_duitnow" });
    const { live, a, closed } = await closedAs("inquiry_duitnow", "no_response");
    expect(closed.ticketId).toBeNull();
    expect(closed.survey).toMatchObject({ status: "not_sent", surveyId: null });
    expect(mailpit.messages).toHaveLength(0);
    expect(app.ctx.db.select().from(schema.surveys).all().filter((s) => s.customerId.startsWith("cus-live-"))).toHaveLength(0);
    expect((await get(`/v1/chats/${a.chatId}/airis`, live)).json().surveyOnClose).toMatchObject({ status: "Not Sent", tone: "neutral" });
  });
});

describe("POST /v1/simulator/survey-reply", () => {
  it("gives the persona's YAML answer on the Mock provider, score first, and writes an audit row", async () => {
    await boot({ LIVE_PERSONA_ORDER: "abusive_reload" });
    const { closed } = await closedAs("abusive_reload");
    const r = await surveyReply(closed.survey.surveyId!);
    const yaml = persona("abusive_reload").surveyReply;
    expect(r).toMatchObject({ to: LIVE_FROM, subject: `Re: How did we do? (Case ${closed.ticketId})`, score: yaml.score, source: "fallback", text: `${yaml.score}. ${yaml.text}` });
    expect(r.from).toMatch(/@customers\.kirana\.demo$/);
    expect(r.inReplyTo).toBe(`<survey-${closed.survey.surveyId}@suterapay.demo>`);
    const row = auditRows("simulator.survey_reply").at(-1)!;
    expect(row.target).toBe(closed.survey.surveyId);
    expect(JSON.parse(row.payload!)).toMatchObject({ surveyId: closed.survey.surveyId, persona: "abusive_reload", source: "fallback", score: yaml.score, world: "ewallet" });
  });

  it("refuses a held survey, an unknown survey and a Simulator survey", async () => {
    await boot({ LIVE_PERSONA_ORDER: "abusive_unauthorised" });
    const { closed } = await closedAs("abusive_unauthorised", "abuse_policy");
    expect((await post("/v1/simulator/survey-reply", { surveyId: closed.survey.surveyId })).statusCode).toBe(409);
    expect((await post("/v1/simulator/survey-reply", { surveyId: "S-nope" })).statusCode).toBe(404);
    expect((await post("/v1/simulator/survey-reply", { surveyId: "S-2037" })).statusCode).toBe(409);
    expect((await post("/v1/simulator/survey-reply", {})).statusCode).toBe(400);
  });
});

describe("reading the Live mailbox", () => {
  it("matches only Live replies, leaves Simulator mail unread, and starts an evaluation at a score of 3 or below", async () => {
    await boot({ LIVE_PERSONA_ORDER: "abusive_reload,inquiry_limit" });
    // Simulator side: a survey sent to the Kirana address, and the customer's reply waiting in the same Mailpit.
    app.ctx.db.update(schema.tickets).set({ status: "resolved" }).where(eq(schema.tickets.id, "DEMO-103402")).run();
    expect((await post("/v1/surveys", { ticketId: "DEMO-103402" })).statusCode).toBe(201);
    await sendMail({ host: "127.0.0.1", port: mailpit.smtpPort }, { from: customerEmail("Jason L."), to: TELCO_FROM, subject: "Re: How did we do? (Case DEMO-103402)", text: "4. Fixed in the end." });

    const sad = await closedAs("abusive_reload");
    const happy = await (async () => {
      // A second Live customer: the first chat is closed, so its slot is free.
      const a = LiveNextResponse.parse(await app.ctx.live.next());
      await post("/v1/channels/whatsapp/webhook", waPayload(a.from, a.opener));
      const closed = CloseChatResponse.parse((await post(`/v1/chats/${a.chatId}/close`, { reason: "resolved" }, sad.live)).json());
      return { a, closed };
    })();
    const rSad = await customerAnswers(sad.closed.survey.surveyId!);
    const rHappy = await customerAnswers(happy.closed.survey.surveyId!);
    expect(rSad.score).toBeLessThanOrEqual(3);
    expect(rHappy.score).toBeGreaterThanOrEqual(4);

    // A Live session reads only the Live address.
    const sim = await simulatorToken();
    const list = SurveyInsightsView.parse((await get("/v1/surveys", sad.live)).json());
    expect(list.mailbox.unread).toBe(2);
    expect(SurveyInsightsView.parse((await get("/v1/surveys", sim)).json()).mailbox.unread).toBe(1);
    const read = MailboxReadResponse.parse((await post("/v1/surveys/mailbox/read", {}, sad.live)).json());
    expect(read.mailbox).toEqual({ unreadBefore: 2, unreadAfter: 0 });
    expect(read.unmatched).toBe(0);
    expect(read.replies.map((r) => r.surveyId).sort()).toEqual([sad.closed.survey.surveyId!, happy.closed.survey.surveyId!].sort());
    expect(read.evaluationsStarted.map((e) => e.surveyId)).toEqual([sad.closed.survey.surveyId]);
    expect(mailpit.messages.filter((m) => m.To.some((t) => t.Address === TELCO_FROM) && !m.Read)).toHaveLength(1);
    expect(app.ctx.db.select().from(schema.surveys).where(eq(schema.surveys.ticketId, "DEMO-103402")).get()?.status).toBe("sent");

    const item = SurveyItem.parse((await get(`/v1/surveys/${sad.closed.survey.surveyId}`, sad.live)).json());
    expect(item).toMatchObject({ status: "replied", evaluationTriggered: true });
    expect(item.insight?.score).toBe(rSad.score);
    expect(item.evaluation?.id).toMatch(/^EV-89\d+$/);
    const fine = SurveyItem.parse((await get(`/v1/surveys/${happy.closed.survey.surveyId}`, sad.live)).json());
    expect(fine).toMatchObject({ evaluationTriggered: false, insight: { score: rHappy.score } });
    expect(auditRows("survey.mailbox_read").map((r) => r.target)).toEqual(["mailbox:ewallet"]);
    expect(auditRows("insight.created")).toHaveLength(2);
    expect(auditRows("evaluation.created")).toHaveLength(1);

    // Then the Simulator reads its own mail, and Live has nothing left.
    const simRead = MailboxReadResponse.parse((await post("/v1/surveys/mailbox/read", {}, sim)).json());
    expect(simRead.replies.map((r) => r.ticketId)).toEqual(["DEMO-103402"]);
    expect(simRead.mailbox.unreadBefore).toBe(1);
    expect(MailboxReadResponse.parse((await post("/v1/surveys/mailbox/read", {}, sad.live)).json()).replies).toEqual([]);
  });

  it("a Live reply that says the issue is unresolved starts an evaluation even at a high score", async () => {
    await boot({ LIVE_PERSONA_ORDER: "inquiry_limit" });
    const { live, closed } = await closedAs("inquiry_limit");
    const r = await surveyReply(closed.survey.surveyId!);
    await sendMail({ host: "127.0.0.1", port: mailpit.smtpPort }, { from: r.from, to: r.to, subject: r.subject, text: "4. The limit is still not raised.", inReplyTo: r.inReplyTo });
    const read = MailboxReadResponse.parse((await post("/v1/surveys/mailbox/read", {}, live)).json());
    expect(read.evaluationsStarted).toHaveLength(1);
  });
});

describe("worlds", () => {
  it("a Live survey is 404 in the Simulator and a Simulator survey is 404 in Live; the lists never mix", async () => {
    await boot({ LIVE_PERSONA_ORDER: "inquiry_limit" });
    const { live, closed } = await closedAs("inquiry_limit");
    const sim = await simulatorToken();
    const id = closed.survey.surveyId!;
    expect((await get(`/v1/surveys/${id}`, sim)).statusCode).toBe(404);
    expect((await get(`/v1/surveys/${id}`)).statusCode).toBe(404);
    expect((await get("/v1/surveys/S-2037", live)).statusCode).toBe(404);
    expect(SurveyInsightsView.parse((await get("/v1/surveys", sim)).json()).items.map((i) => i.id)).toEqual(["S-2037", "S-2033", "S-2029", "S-2025"]);
    const liveList = SurveyInsightsView.parse((await get("/v1/surveys", live)).json());
    expect(liveList.items.map((i) => i.id)).toEqual([id]);
    expect(liveList.counts).toMatchObject({ sent: 1, held: 0, replied: 0, awaitingReply: 1 });
    expect(liveList.tiles[0].value).toBe("1 sent · 0 held");
    // Creating a survey for a Live ticket from a Simulator session is 404 too.
    expect((await post("/v1/surveys", { ticketId: closed.ticketId }, sim)).statusCode).toBe(404);
  });

  it("an evaluation is visible only in its own world", async () => {
    await boot({ LIVE_PERSONA_ORDER: "abusive_reload" });
    const { live, closed } = await closedAs("abusive_reload");
    await customerAnswers(closed.survey.surveyId!);
    const read = MailboxReadResponse.parse((await post("/v1/surveys/mailbox/read", {}, live)).json());
    const evalId = read.evaluationsStarted[0].evaluationId;
    const sim = await simulatorToken();
    expect((await get(`/v1/evaluations/${evalId}`, live)).statusCode).toBe(200);
    expect((await get(`/v1/evaluations/${evalId}`, sim)).statusCode).toBe(404);
    expect((await post(`/v1/evaluations/${evalId}/recommendation/approve`, {}, sim)).statusCode).toBe(404);
    expect(EvaluationList.parse((await get("/v1/evaluations", live)).json()).evaluations.map((e) => e.id)).toEqual([evalId]);
    expect(EvaluationList.parse((await get("/v1/evaluations", sim)).json()).evaluations.map((e) => e.id)).not.toContain(evalId);
    // The Live user can approve a high-risk recommendation, and it is audited; a low-risk one needs no approval.
    const detail = (await get(`/v1/evaluations/${evalId}`, live)).json();
    const approve = await post(`/v1/evaluations/${evalId}/recommendation/approve`, {}, live);
    expect(approve.statusCode).toBe(detail.risk === "high" ? 200 : 409);
  });

  it("survey and evaluation events reach their own world only", async () => {
    await boot({ LIVE_PERSONA_ORDER: "abusive_reload" });
    const { closed } = await closedAs("abusive_reload");
    const surveyId = closed.survey.surveyId!;
    expect(worldOf(app.ctx, { type: "survey.sent", surveyId, ticketId: closed.ticketId!, world: "ewallet" })).toBe("ewallet");
    expect(worldOf(app.ctx, { type: "survey.replied", surveyId, score: 2 })).toBe("ewallet");
    expect(worldOf(app.ctx, { type: "insight.created", surveyId, score: 2, sentiment: "Negative", evaluationId: null })).toBe("ewallet");
    expect(worldOf(app.ctx, { type: "survey.mailbox_read", read: 1, insights: 1, evaluations: 0, world: "ewallet" })).toBe("ewallet");
    expect(worldOf(app.ctx, { type: "survey.mailbox_read", read: 1, insights: 1, evaluations: 0 })).toBe("telco");
    expect(worldOf(app.ctx, { type: "survey.replied", surveyId: "S-2037", score: 1 })).toBe("telco");
    await customerAnswers(surveyId);
    const read = MailboxReadResponse.parse((await post("/v1/surveys/mailbox/read", {}, await liveToken())).json());
    expect(worldOf(app.ctx, { type: "evaluation.created", evaluationId: read.evaluationsStarted[0].evaluationId, route: "distilled_only" })).toBe("ewallet");
    expect(worldOf(app.ctx, { type: "evaluation.created", evaluationId: "EV-88213", route: "distilled_only" })).toBe("telco");
  });

  it("Simulator Quality and ROI figures do not move for Live surveys, replies or evaluations", async () => {
    await boot({ LIVE_PERSONA_ORDER: "abusive_reload" });
    const urls = ["/v1/metrics/coverage", "/v1/metrics/spend", "/v1/metrics/routing", "/v1/metrics/improvements", "/v1/reviews?status=all"];
    const snapshot = async () => Promise.all(urls.map(async (u) => (await get(u)).json()));
    const before = await snapshot();
    const { live, closed } = await closedAs("abusive_reload");
    await customerAnswers(closed.survey.surveyId!);
    const read = MailboxReadResponse.parse((await post("/v1/surveys/mailbox/read", {}, live)).json());
    expect(read.evaluationsStarted).toHaveLength(1);
    const used = app.ctx.db.select().from(schema.aiUsage).where(like(schema.aiUsage.task, "survey_%")).all();
    expect(used.length).toBeGreaterThan(0);
    expect(await snapshot()).toEqual(before);
    // Telco survey figures are unchanged too.
    expect(SurveyInsightsView.parse((await get("/v1/surveys")).json()).counts).toMatchObject({ sent: 4, held: 0, replied: 4, evaluationsTriggered: 3 });
  });
});

describe("the Live provider", () => {
  function fakeLiveModels(costRm = 0.01) {
    const calls: Array<{ task: AirisTask; input: Record<string, any> }> = [];
    const canned = (task: AirisTask): unknown => {
      switch (task) {
        case "survey_reply": return { score: 2, text: "I had to push before the agent explained anything." };
        case "survey_insight": return { score: 2, sentiment: "Negative", themes: ["Slow answer"], effort: { level: "high", text: "High: repeat contact likely" } };
        case "evaluate": return { finding: "Slow Answer", rationale: "The customer waited.", evidence: ["Customer reply: 2."], recommendation: "Call the customer back.", risk: "low" };
        case "play_customer": return { text: "Please help with my wallet limit." };
        case "emotion": return { emotion: "Concerned" };
        case "abuse_detect": return { abusive: false, severity: "none" };
        case "handover_summary": return { path: "Wallet › Support", summary: "Wallet limit", intent: "raise_wallet_limit", language: "English" };
        case "case_check": return { action: "new", linkedTicket: "", reasons: ["No open case"], confidence: 0.9, verdict: "New Case", tone: "ok" };
        case "message_check": return { result: "passed", reason: "", rewrite: "" };
        case "suggest_reply": return { reply: "A fake suggested reply." };
        default: return {};
      }
    };
    const model: AirisModel = {
      provider: "anthropic",
      model: "fake-live-1",
      async run<T>(task: AirisTask, input: unknown, _schema: z.ZodType<T>): Promise<AirisRunResult<T>> {
        calls.push({ task, input: input as Record<string, any> });
        return { output: canned(task) as T, confidence: 0.95, model: "fake-live-1", tokensIn: 100, tokensOut: 20, tokensCached: 0, costRm, latencyMs: 1 };
      },
    };
    return { calls, models: { primary: model, reference: model, info: { requested: "anthropic", active: "anthropic", ready: true } } satisfies Models };
  }

  it("writes the survey answer, the insight and the evaluation on the Live provider, with the persona and the masked transcript", async () => {
    const fake = fakeLiveModels();
    await boot({ LIVE_PERSONA_ORDER: "abusive_reload" }, fake.models);
    const { live, closed, a } = await closedAs("abusive_reload");
    const r = await surveyReply(closed.survey.surveyId!);
    expect(r).toMatchObject({ score: 2, source: "model", text: "2. I had to push before the agent explained anything." });
    const input = fake.calls.find((c) => c.task === "survey_reply")!.input;
    expect(input).toMatchObject({ world: "ewallet", personaId: "abusive_reload", closeReason: "resolved", ticketId: closed.ticketId });
    expect(input.persona.goal).toBeTruthy();
    expect(Array.isArray(input.transcript)).toBe(true);
    const seen = JSON.stringify(input);
    const customer = app.ctx.db.select().from(schema.customers).where(eq(schema.customers.id, app.ctx.db.select().from(schema.chats).where(eq(schema.chats.id, a.chatId)).get()!.customerId)).get()!;
    expect(seen).not.toContain(customer.nricFull);
    expect(seen).not.toContain(customer.phoneFull);
    await sendMail({ host: "127.0.0.1", port: mailpit.smtpPort }, { from: r.from, to: r.to, subject: r.subject, text: r.text, inReplyTo: r.inReplyTo });
    const read = MailboxReadResponse.parse((await post("/v1/surveys/mailbox/read", {}, live)).json());
    expect(read.evaluationsStarted).toHaveLength(1);
    for (const task of ["survey_insight", "evaluate"] as const) {
      const c = fake.calls.find((x) => x.task === task)!;
      expect(c.input.world, task).toBe("ewallet");
    }
    const usage = app.ctx.db.select().from(schema.aiUsage).where(eq(schema.aiUsage.chatId, a.chatId)).all().filter((u) => ["survey_reply", "survey_insight", "evaluate"].includes(u.task));
    expect(usage.map((u) => u.task).sort()).toEqual(["evaluate", "survey_insight", "survey_reply"]);
    expect(new Set(usage.map((u) => u.provider))).toEqual(new Set(["anthropic"]));
  });

  it("falls back to the persona's YAML answer when the Live budget is spent", async () => {
    const fake = fakeLiveModels(1);
    await boot({ LIVE_PERSONA_ORDER: "scam_victim", LIVE_DAILY_BUDGET_RM: "0.5" }, fake.models);
    const { closed } = await closedAs("scam_victim");
    expect(app.ctx.live.budgetReached()).toBe(true);
    const before = fake.calls.length;
    const r = await surveyReply(closed.survey.surveyId!);
    expect(fake.calls.length).toBe(before);
    expect(r).toMatchObject({ source: "fallback", score: persona("scam_victim").surveyReply.score });
  });

  it("falls back to the persona's YAML answer when the model fails", async () => {
    const fake = fakeLiveModels();
    const run = fake.models.primary.run.bind(fake.models.primary);
    let failing = false;
    (fake.models.primary as { run: unknown }).run = async (task: AirisTask, input: unknown, schema: z.ZodType<unknown>) => {
      if (failing && task === "survey_reply") throw new Error("model down");
      return run(task, input, schema);
    };
    await boot({ LIVE_PERSONA_ORDER: "inquiry_device" }, fake.models);
    const { closed } = await closedAs("inquiry_device");
    failing = true;
    const r = await surveyReply(closed.survey.surveyId!);
    expect(r).toMatchObject({ source: "fallback", score: persona("inquiry_device").surveyReply.score });
  });
});
