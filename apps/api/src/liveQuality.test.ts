import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { z } from "zod";
import { CloseChatResponse, LiveCoverageMetrics, LiveImprovementsMetrics, LiveNextResponse, LiveReviewQueue, LiveRoutingMetrics, LiveSpendMetrics, MailboxReadResponse, ReviewQueue, ReviewResponse, Session, SurveyReplyResponse } from "@dairis/contracts";
import { schema } from "@dairis/db";
import { sendMail } from "@dairis/mail";
import { startFakeMailpit, type FakeMailpit } from "../../../tests/support/fake-mailpit.js";
import { hashPassword } from "./auth/livePassword.js";
import { buildApp, type App } from "./app.js";
import type { AppEnv } from "./context.js";
import type { AirisModel, AirisRunResult, AirisTask } from "./ai/types.js";
import type { Models } from "./ai/service.js";
import { worldOf } from "./routes/events.js";
import { freshDb, waPayload } from "./testing.js";

/** Quality and ROI in Live (docs/live-ewallet.md "Quality and ROI"): measured figures only, a Live review queue, and no crossing between worlds. Fictional customers, a fake Mailpit, no network. */

const USER = "demo-owner";
const PASSWORD = "throwaway-test-password-4";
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
  SURVEY_FROM: "caira-survey@kirana.demo",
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
const post = (url: string, payload: unknown, token?: string) => app.inject({ method: "POST", url, payload: payload as object, headers: token ? { authorization: `Bearer ${token}` } : {} });
const get = (url: string, token?: string) => app.inject({ method: "GET", url, headers: token ? { authorization: `Bearer ${token}` } : {} });
const liveToken = async () => Session.parse((await post("/v1/auth/live", { username: USER, password: PASSWORD })).json()).token;
const simulatorToken = async () => Session.parse((await post("/v1/auth/demo", { mode: "simulator" })).json()).token;

const METRICS = ["/v1/metrics/coverage", "/v1/metrics/spend", "/v1/metrics/routing", "/v1/metrics/improvements", "/v1/reviews?status=all", "/v1/quality/articulator"];
const snapshot = (token?: string) => Promise.all(METRICS.map(async (u) => (await get(u, token)).json()));

/** A Live customer arrives, the chat is closed, the AI customer answers the survey with text, and the Live mailbox is read. Returns the evaluation started. */
async function liveEvaluation(text: (score: number) => string) {
  const live = await liveToken();
  expect((await post("/v1/agents/chiew/status", { status: "available" }, live)).statusCode).toBe(200);
  const a = LiveNextResponse.parse(await app.ctx.live.next());
  await post("/v1/channels/whatsapp/webhook", waPayload(a.from, a.opener));
  const closed = CloseChatResponse.parse((await post(`/v1/chats/${a.chatId}/close`, { reason: "resolved" }, live)).json());
  const r = SurveyReplyResponse.parse((await post("/v1/simulator/survey-reply", { surveyId: closed.survey.surveyId })).json());
  await sendMail({ host: "127.0.0.1", port: mailpit.smtpPort }, { from: r.from, to: r.to, subject: r.subject, text: text(r.score), inReplyTo: r.inReplyTo });
  const read = MailboxReadResponse.parse((await post("/v1/surveys/mailbox/read", {}, live)).json());
  expect(read.evaluationsStarted).toHaveLength(1);
  return { live, chatId: a.chatId, evaluationId: read.evaluationsStarted[0].evaluationId };
}
/** On the Mock provider a reply that names the regulator stays below the threshold on both models, so it goes to a human reviewer. */
const toHuman = () => "2. Still not fixed. I will take this to the regulator.";

describe("Quality and ROI in Live", () => {
  it("shows measured figures only, with an honest empty state and none of the simulated month", async () => {
    await boot();
    const live = await liveToken();
    const [cov, spend, routing, improvements, reviews] = await snapshot(live);
    const c = LiveCoverageMetrics.parse(cov);
    expect(c.measured).toMatchObject({ world: "ewallet", basis: "measured", empty: true });
    expect(c.measured.emptyText).toBeTruthy();
    expect(c.monthLabel).toMatch(/^Measured · Live · /);
    expect(c).toMatchObject({ inScope: 0, evaluated: 0 });
    expect(c.heads.map((h) => h.key)).toEqual(["live_evaluations", "human_review", "ai_spend", "ai_calls"]);
    const s = LiveSpendMetrics.parse(spend);
    expect(s).toMatchObject({ totalAiCostRm: 0, evaluations: 0, costPerEvaluationRm: null, byTask: [], aiUsage: { rows: 0 } });
    expect(s.measured.empty).toBe(true);
    const r = LiveRoutingMetrics.parse(routing);
    expect(r.total).toBe(0);
    expect(r.routes.map((x) => x.count)).toEqual([0, 0, 0]);
    expect(LiveImprovementsMetrics.parse(improvements).improvements).toEqual([]);
    const q = LiveReviewQueue.parse(reviews);
    expect(q).toMatchObject({ pendingCount: 0, reviews: [], calibration: { reviewedCases: 0, overrides: 0, coachingItems: 0, rubricChangesApproved: 0 } });
    expect(q.measured.empty).toBe(true);

    // None of the metrics.yaml figures reaches Live.
    const d = app.ctx.scenarios.metricsData;
    const all = JSON.stringify([cov, spend, routing, improvements, reviews]);
    expect(all).not.toMatch(/Simulated/);
    expect(all).not.toContain(d.headline.source);
    for (const n of [d.simulated.evaluations, d.simulated.calibration.reviewedCases, d.simulated.distillation.casesCompared]) expect(all).not.toContain(n.toLocaleString("en-MY"));
    // The Simulator's own seeded queue card is not in Live.
    expect(ReviewQueue.parse((await get("/v1/reviews?status=all")).json()).reviews.map((x) => x.id)).toContain("EV-88302");
  });

  it("a Live evaluation routed to a human reviewer lands in the Live queue only; an override changes the Live counts and is audited", async () => {
    await boot({ LIVE_PERSONA_ORDER: "inquiry_limit" });
    const sim = await simulatorToken();
    const simBefore = await snapshot(sim);
    const { live, evaluationId } = await liveEvaluation(toHuman);
    expect(app.ctx.db.select().from(schema.evaluations).where(eq(schema.evaluations.id, evaluationId)).get()?.route).toBe("human_reviewer");

    // Live: the card is there, pending, and the counts show it.
    const q = LiveReviewQueue.parse((await get("/v1/reviews", live)).json());
    expect(q.reviews.map((x) => x.id)).toEqual([evaluationId]);
    expect(q).toMatchObject({ pendingCount: 1, measured: { empty: false }, calibration: { reviewedCases: 0, overrides: 0, pendingReviews: 1 } });
    expect(LiveRoutingMetrics.parse((await get("/v1/metrics/routing", live)).json()).routes.find((x) => x.route === "human_reviewer")!.count).toBe(1);
    const cov = LiveCoverageMetrics.parse((await get("/v1/metrics/coverage", live)).json());
    expect(cov).toMatchObject({ inScope: 1, evaluated: 1 });
    expect(cov.heads.find((h) => h.key === "human_review")).toMatchObject({ value: "1", note: "1 pending, 0 reviewed" });
    // Spend: the Live ai_usage rows, including the evaluation's two model calls.
    const spend = LiveSpendMetrics.parse((await get("/v1/metrics/spend", live)).json());
    expect(spend.aiUsage.rows).toBeGreaterThan(0);
    expect(spend.byTask.find((t) => t.key === "evaluate")?.calls).toBe(2);

    // Simulator: nothing moved, and the Live card is not there.
    expect(await snapshot(sim)).toEqual(simBefore);
    expect(ReviewQueue.parse((await get("/v1/reviews?status=all", sim)).json()).reviews.map((x) => x.id)).not.toContain(evaluationId);

    // Each world's review is 404 from the other.
    expect((await post(`/v1/reviews/${evaluationId}`, { outcome: "upheld" }, sim)).statusCode).toBe(404);
    expect((await post(`/v1/reviews/${evaluationId}`, { outcome: "upheld" })).statusCode).toBe(404);
    expect((await post("/v1/reviews/EV-88302", { outcome: "upheld" }, live)).statusCode).toBe(404);
    expect(app.ctx.db.select().from(schema.reviews).all().filter((r) => r.evaluationId === "EV-88302")).toHaveLength(0);

    // The Live override: reviews and audit_events are written, and the Live counts change.
    const res = await post(`/v1/reviews/${evaluationId}`, { outcome: "overridden", reason: q.reviews[0].suggestedOverride.reason }, live);
    expect(res.statusCode).toBe(200);
    const out = ReviewResponse.parse(res.json());
    expect(out).toMatchObject({ pendingCount: 0, calibration: { reviewedCases: 1, overrides: 1, reviewerAgreement: 0, pendingReviews: 0 }, item: { status: "overridden" } });
    const audit = app.ctx.db.select().from(schema.auditEvents).where(eq(schema.auditEvents.id, out.auditId)).get()!;
    expect(audit).toMatchObject({ action: "review.overridden", target: evaluationId, actor: "chiew" });
    expect(JSON.parse(audit.payload!)).toMatchObject({ evaluationId, outcome: "overridden", world: "ewallet" });
    expect(app.ctx.db.select().from(schema.reviews).where(eq(schema.reviews.evaluationId, evaluationId)).get()).toMatchObject({ outcome: "overridden", reviewer: "chiew" });
    const after = LiveReviewQueue.parse((await get("/v1/reviews?status=all", live)).json());
    expect(after).toMatchObject({ pendingCount: 0, calibration: { reviewedCases: 1, overrides: 1 } });
    expect(after.calibration.tiles.find((t) => t.key === "overrides")!.value).toBe("1");
    expect(LiveCoverageMetrics.parse((await get("/v1/metrics/coverage", live)).json()).heads.find((h) => h.key === "human_review")!.note).toBe("0 pending, 1 reviewed");
    // A second review of the same case is refused.
    expect((await post(`/v1/reviews/${evaluationId}`, { outcome: "upheld" }, live)).statusCode).toBe(409);
    // The review event belongs to Live.
    expect(worldOf(app.ctx, { type: "review.completed", reviewId: evaluationId, outcome: "overridden" })).toBe("ewallet");
    expect(worldOf(app.ctx, { type: "review.completed", reviewId: "EV-88302", outcome: "upheld" })).toBe("telco");

    // Still nothing moved in the Simulator after the Live review.
    expect(await snapshot(sim)).toEqual(simBefore);
  });

  it("a Simulator review changes the Simulator counts and never the Live ones", async () => {
    await boot();
    const live = await liveToken();
    const liveBefore = await snapshot(live);
    const sim = await simulatorToken();
    const before = ReviewQueue.parse((await get("/v1/reviews", sim)).json());
    const res = await post("/v1/reviews/EV-88302", { outcome: "upheld" }, sim);
    expect(res.statusCode).toBe(200);
    expect(ReviewResponse.parse(res.json()).calibration.reviewedCases).toBe(before.calibration.reviewedCases + 1);
    expect(await snapshot(live)).toEqual(liveBefore);
  });

  it("an upheld Live review adds a coaching item to the Live counts", async () => {
    await boot({ LIVE_PERSONA_ORDER: "inquiry_limit" });
    const { live, evaluationId } = await liveEvaluation(toHuman);
    const out = ReviewResponse.parse((await post(`/v1/reviews/${evaluationId}`, { outcome: "upheld" }, live)).json());
    expect(out.calibration).toMatchObject({ reviewedCases: 1, overrides: 0, coachingItems: 1, reviewerAgreement: 1 });
    expect(out.followUp?.kind).toBe("coaching_item");
    expect(app.ctx.db.select().from(schema.auditEvents).where(eq(schema.auditEvents.action, "coaching.created")).all().map((a) => a.target)).toEqual([evaluationId]);
  });
});

describe("Live spend on a metered provider", () => {
  /** A fake Live provider: every call costs costRm; evaluate answers below the threshold on both models, so it needs a human. */
  function fakeLiveModels(costRm: number) {
    const canned = (task: AirisTask): unknown => {
      switch (task) {
        case "survey_reply": return { score: 2, text: "Still not sorted." };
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
      async run<T>(task: AirisTask, _input: unknown, _schema: z.ZodType<T>): Promise<AirisRunResult<T>> {
        return { output: canned(task) as T, confidence: task === "evaluate" ? 0.5 : 0.95, model: "fake-live-1", tokensIn: 100, tokensOut: 20, tokensCached: 0, costRm, latencyMs: 1 };
      },
    };
    return { primary: model, reference: model, info: { requested: "anthropic", active: "anthropic", ready: true } } satisfies Models;
  }

  it("totals exactly the Live ai_usage rows, by task and model, and the cost per Live evaluation", async () => {
    await boot({ LIVE_PERSONA_ORDER: "inquiry_limit" }, fakeLiveModels(0.01));
    const sim = await simulatorToken();
    const simSpend = (await get("/v1/metrics/spend", sim)).json();
    const { live, chatId, evaluationId } = await liveEvaluation(() => "2. Still not sorted.");
    const rows = app.ctx.db.select().from(schema.aiUsage).where(eq(schema.aiUsage.chatId, chatId)).all();
    const s = LiveSpendMetrics.parse((await get("/v1/metrics/spend", live)).json());
    expect(s.aiUsage.rows).toBe(rows.length);
    expect(s.totalAiCostRm).toBeCloseTo(rows.reduce((a, r) => a + r.costRm, 0), 6);
    expect(s.totalAiCostRm).toBeGreaterThan(0);
    expect(s.lines.reduce((a, l) => a + l.costRm, 0)).toBeCloseTo(s.totalAiCostRm, 6);
    expect(s.models).toEqual([{ provider: "anthropic", model: "fake-live-1", calls: rows.length, costRm: s.totalAiCostRm }]);
    expect(s.evaluations).toBe(1);
    expect(s.costPerEvaluationRm).toBeCloseTo(0.02, 6);
    expect(s.measured.empty).toBe(false);
    expect(LiveReviewQueue.parse((await get("/v1/reviews", live)).json()).reviews.map((r) => r.id)).toEqual([evaluationId]);
    // The Simulator's spend did not move.
    expect((await get("/v1/metrics/spend", sim)).json()).toEqual(simSpend);
  });
});
