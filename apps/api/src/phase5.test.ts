import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { ApprovalConflict, ApproveRecommendationResponse, CoverageMetrics, EvaluationDetail, EvaluationList, ImprovementsMetrics, MailboxReadResponse, ReviewQueue, ReviewResponse, RoutingMetrics, SendSurveyResponse, SpendMetrics, SurveyInsightsView, SurveyItem } from "@dairis/contracts";
import { schema } from "@dairis/db";
import { customerEmail, sendMail } from "@dairis/mail";
import { startFakeMailpit, type FakeMailpit } from "../../../tests/support/fake-mailpit.js";
import { EmotionOut } from "./ai/types.js";
import { makeTestApp, ANONYMOUS } from "./testing.js";
import type { App } from "./app.js";

const FROM = "caira-survey@kirana.demo";
let mailpit: FakeMailpit;
let app: App;
beforeAll(async () => {
  mailpit = await startFakeMailpit();
});
afterAll(() => mailpit.stop());
beforeEach(async () => {
  mailpit.reset();
  app = await makeTestApp({ SMTP_HOST: "127.0.0.1", SMTP_PORT: mailpit.smtpPort, MAILPIT_API: mailpit.apiUrl, SURVEY_FROM: FROM });
});
afterEach(() => app.close());

const get = async (url: string, headers: Record<string, string> = {}) => app.inject({ method: "GET", url, headers });
const post = async (url: string, payload: unknown = {}, headers: Record<string, string> = {}) => app.inject({ method: "POST", url, payload: payload as object, headers });
const audit = (action: string) => app.ctx.db.select().from(schema.auditEvents).where(eq(schema.auditEvents.action, action)).all();
const reply = (from: string, ticketId: string, text: string) => sendMail({ host: "127.0.0.1", port: mailpit.smtpPort }, { from: customerEmail(from), to: FROM, subject: `Re: How did we do? (Case ${ticketId})`, text });
const resolveTicket = (id: string) => app.ctx.db.update(schema.tickets).set({ status: "resolved" }).where(eq(schema.tickets.id, id)).run();
const signIn = async () => (await post("/v1/auth/demo", { mode: "simulator" })).json().token as string;

describe("POST /v1/surveys and GET /v1/surveys", () => {
  it("lists the four earlier surveys, newest first, with tiles from the data", async () => {
    const res = await get("/v1/surveys");
    expect(res.statusCode).toBe(200);
    const v = SurveyInsightsView.parse(res.json());
    expect(v.items.map((i) => i.id)).toEqual(["S-2037", "S-2033", "S-2029", "S-2025"]);
    expect(v.tiles.map((t) => t.value)).toEqual(["4 sent · 0 held", "4 of 4", "3 of 4 replies", "1 to model · 1 to human"]);
    expect(v.counts).toMatchObject({ sent: 4, held: 0, replied: 4, awaitingReply: 0, evaluationsTriggered: 3, escalatedToReferenceModel: 1, escalatedToHumanReviewer: 1 });
    expect(v.confidenceThreshold).toBe(0.8);
    const mei = v.items[0];
    expect(mei).toMatchObject({ customerName: "Mei Ling T.", statusLabel: "Replied · Score 1", statusTone: "negative", dateLabel: "2 Dec", sentLabel: "Sent 1 Dec 8:40 pm, after the live chat was closed as Resolved" });
    expect(mei.reply?.receivedLabel).toBe("Reply received 2 Dec 9:15 pm");
    expect(mei.insight).toMatchObject({ score: 1, sentiment: "Negative", themes: ["Closed but not fixed", "Unanswered email"], effort: { level: "high" } });
    expect(mei.evaluation?.id).toBe("EV-88213");
    expect(v.items.find((i) => i.id === "S-2029")).toMatchObject({ evaluationTriggered: false, evaluationNote: "Airis starts an evaluation when the score is 3 or below, or the reply says the issue is unresolved." });
  });

  it("filters by status and finds one survey (404 for an unknown id)", async () => {
    expect(SurveyInsightsView.parse((await get("/v1/surveys?status=held")).json()).items).toEqual([]);
    expect((await get("/v1/surveys?status=banana")).statusCode).toBe(400);
    expect(SurveyItem.parse((await get("/v1/surveys/S-2033")).json()).customerName).toBe("Farid H.");
    expect((await get("/v1/surveys/S-9999")).statusCode).toBe(404);
  });

  it("holds a survey while the case is open, sends it once resolved, and ignores a repeat", async () => {
    expect((await post("/v1/surveys", { ticketId: "DEMO-000000" })).statusCode).toBe(404);
    expect((await post("/v1/surveys", { channel: "sms" })).statusCode).toBe(400);

    const held = await post("/v1/surveys", { ticketId: "DEMO-103402" });
    expect(held.statusCode).toBe(201);
    expect(SendSurveyResponse.parse(held.json())).toMatchObject({ status: "held", email: null, duplicate: false, heldReason: expect.stringContaining("SIM is delivered") });
    expect(mailpit.messages).toHaveLength(0);
    expect(audit("survey.held")).toHaveLength(1);
    expect((await post("/v1/surveys", { ticketId: "DEMO-103402" })).statusCode).toBe(200);

    resolveTicket("DEMO-103402");
    const sent = await post("/v1/surveys", { ticketId: "DEMO-103402" });
    expect(sent.statusCode).toBe(201);
    const body = SendSurveyResponse.parse(sent.json());
    expect(body).toMatchObject({ surveyId: "S-2045", status: "sent", duplicate: false, heldReason: null });
    expect(body.email).toMatchObject({ to: "jason.l@customers.kirana.demo", subject: "How did we do? (Case DEMO-103402)", body: expect.stringContaining("Hi Jason, your case is now closed.") });
    const mail = await mailpit.waitFor((m) => m.Subject.includes("DEMO-103402"));
    expect(mail).toMatchObject({ From: { Address: FROM }, To: [{ Address: "jason.l@customers.kirana.demo" }] });
    expect(mail.Text).toContain("Reply to this email with a score from 1 (poor) to 5 (excellent)");
    expect(audit("survey.sent")).toHaveLength(1);
    expect((await post("/v1/surveys", { ticketId: "DEMO-103402" })).statusCode).toBe(200);
    const item = SurveyItem.parse((await get("/v1/surveys/S-2045")).json());
    expect(item).toMatchObject({ status: "sent", statusLabel: "Sent · Awaiting Reply", statusTone: "info", waitingNote: "No reply read yet for this survey.", reply: null });
  });

  it("keeps the survey 'sent' with an error note when Mailpit is down, and never fails the request", async () => {
    const down = await makeTestApp({ SMTP_HOST: "127.0.0.1", SMTP_PORT: 1, MAILPIT_API: "http://127.0.0.1:1" });
    try {
      down.ctx.db.update(schema.tickets).set({ status: "resolved" }).where(eq(schema.tickets.id, "DEMO-103402")).run();
      const res = await down.inject({ method: "POST", url: "/v1/surveys", payload: { ticketId: "DEMO-103402" } });
      expect(res.statusCode).toBe(201);
      expect(SendSurveyResponse.parse(res.json())).toMatchObject({ status: "sent", email: { messageId: null } });
      const item = SurveyItem.parse((await down.inject({ method: "GET", url: "/v1/surveys/S-2045" })).json());
      expect(item.waitingNote).toContain("could not be delivered to Mailpit");
      expect((await down.inject({ method: "GET", url: "/v1/surveys" })).statusCode).toBe(200);
      const read = await down.inject({ method: "POST", url: "/v1/surveys/mailbox/read", payload: {} });
      expect(read.statusCode).toBe(503);
      expect(read.json().error).toContain("Mailpit");
    } finally {
      await down.close();
    }
  });
});

describe("POST /v1/surveys/mailbox/read", () => {
  it("reads a reply by its case id, stores the insight, and a second read finds nothing new", async () => {
    resolveTicket("DEMO-103402");
    await post("/v1/surveys", { ticketId: "DEMO-103402" });
    const events: string[] = [];
    app.ctx.bus.subscribe((e) => events.push(e.type));
    await reply("Jason L.", "DEMO-103402", "4. The SIM arrived quickly and the agent was clear.\n\n> How did we do?");
    await reply("Jason L.", "DEMO-999999", "5. Great");

    const first = await post("/v1/surveys/mailbox/read", {});
    expect(first.statusCode).toBe(200);
    const r = MailboxReadResponse.parse(first.json());
    expect(r.mailbox).toEqual({ unreadBefore: 2, unreadAfter: 0 });
    expect(r.unmatched).toBe(1);
    expect(r.replies).toHaveLength(1);
    expect(r.replies[0]).toMatchObject({ surveyId: "S-2045", ticketId: "DEMO-103402", score: 4, text: "4. The SIM arrived quickly and the agent was clear." });
    expect(r.insights[0]).toMatchObject({ score: 4, sentiment: "Positive", tone: "positive" });
    expect(r.evaluationsStarted).toEqual([]);
    expect(events).toEqual(expect.arrayContaining(["survey.replied", "insight.created", "survey.mailbox_read"]));
    expect(events).not.toContain("evaluation.created");
    expect(audit("survey.mailbox_read")).toHaveLength(1);
    expect(audit("insight.created")).toHaveLength(1);

    const item = SurveyItem.parse((await get("/v1/surveys/S-2045")).json());
    expect(item).toMatchObject({ status: "replied", statusLabel: "Replied · Score 4", evaluationTriggered: false, evaluation: null });
    expect(item.reply?.receivedLabel).toMatch(/^Reply received today \d{1,2}:\d{2} (am|pm)$/);

    const second = MailboxReadResponse.parse((await post("/v1/surveys/mailbox/read", {})).json());
    expect(second).toMatchObject({ replies: [], mailbox: { unreadBefore: 0, unreadAfter: 0 }, unmatched: 0 });
  });

  it("starts an evaluation for a score of 3 or below and shows its route", async () => {
    resolveTicket("DEMO-103402");
    await post("/v1/surveys", { ticketId: "DEMO-103402" });
    await reply("Jason L.", "DEMO-103402", "2. The SIM still has not arrived and nobody called me back.");
    const r = MailboxReadResponse.parse((await post("/v1/surveys/mailbox/read", {})).json());
    expect(r.evaluationsStarted).toHaveLength(1);
    expect(r.evaluationsStarted[0]).toMatchObject({ evaluationId: "EV-89001", surveyId: "S-2045", route: "reference_model", risk: "low", approvalRequired: false });
    const item = SurveyItem.parse((await get("/v1/surveys/S-2045")).json());
    expect(item.evaluationTriggered).toBe(true);
    expect(item.evaluation).toMatchObject({ id: "EV-89001", route: "reference_model", routeLabel: "Escalated to Reference Model", confidence: 0.87 });
    expect(item.evaluation?.stages.map((s) => [s.stage, s.confidence, s.outcome])).toEqual([["distilled", 0.72, "below_threshold"], ["reference", 0.87, "accepted"], ["human", null, "not_reached"]]);
    expect(item.evaluation?.confidenceLines).toEqual(["Distilled model: 0.72, below the 0.80 threshold", "Escalated to the reference model: 0.87", "Human reviewer: not required"]);
    expect(item.evaluation?.aiUsage.calls.length).toBeGreaterThanOrEqual(2);
    expect(audit("evaluation.created")).toHaveLength(1);
    // the same survey cannot start a second evaluation
    const again = await post("/v1/evaluations", { source: "survey", surveyId: "S-2045" });
    expect(again.statusCode).toBe(200);
    expect(again.json()).toMatchObject({ duplicate: true, evaluation: { id: "EV-89001" } });
  });

  it("starts an evaluation when a high-scoring reply says the issue is unresolved", async () => {
    resolveTicket("DEMO-103402");
    await post("/v1/surveys", { ticketId: "DEMO-103402" });
    await reply("Jason L.", "DEMO-103402", "4. Nice agent but it is still not fixed.");
    const r = MailboxReadResponse.parse((await post("/v1/surveys/mailbox/read", {})).json());
    expect(r.evaluationsStarted).toHaveLength(1);
  });

  it("sends a doubtful finding to a human reviewer, who can then uphold it", async () => {
    resolveTicket("DEMO-103402");
    await post("/v1/surveys", { ticketId: "DEMO-103402" });
    await reply("Jason L.", "DEMO-103402", "1. I will take this to the ombudsman.");
    const r = MailboxReadResponse.parse((await post("/v1/surveys/mailbox/read", {})).json());
    expect(r.evaluationsStarted[0]).toMatchObject({ route: "human_reviewer" });
    const queue = ReviewQueue.parse((await get("/v1/reviews")).json());
    expect(queue.pendingCount).toBe(4);
    expect(queue.reviews.map((x) => x.id)).toContain("EV-89001");
    const done = ReviewResponse.parse((await post("/v1/reviews/EV-89001", { outcome: "upheld" })).json());
    expect(done.pendingCount).toBe(3);
    expect(done.followUp?.kind).toBe("coaching_item");
  });
});

describe("evaluations", () => {
  it("lists the six seeded evaluations and filters", async () => {
    const all = EvaluationList.parse((await get("/v1/evaluations")).json());
    expect(all.total).toBe(6);
    expect(EvaluationList.parse((await get("/v1/evaluations?route=human_reviewer")).json()).total).toBe(4);
    expect(EvaluationList.parse((await get("/v1/evaluations?risk=high")).json()).evaluations.map((e) => e.id)).toEqual(["EV-88213"]);
    expect(EvaluationList.parse((await get("/v1/evaluations?surveyId=S-2033")).json()).evaluations.map((e) => e.id)).toEqual(["EV-88140"]);
    expect((await get("/v1/evaluations?route=nope")).statusCode).toBe(400);
  });

  it("shows Farid's evaluation with evidence, rubric and model versions, and the human reviewer route", async () => {
    const e = EvaluationDetail.parse((await get("/v1/evaluations/EV-88140")).json());
    expect(e).toMatchObject({ source: "survey", surveyId: "S-2033", ticketId: "DEMO-103388", customerName: "Farid H.", finding: "Service Defect (Process)", rubricVersion: "QA-Digital v3.2", route: "human_reviewer", routeLabel: "Escalated to Human Reviewer", confidence: 0.71, reviewStatus: "upheld", voice: null });
    expect(e.modelVersions).toEqual(["airis-distilled v1.4", "airis-reference v2.1"]);
    expect(e.evidenceLines).toHaveLength(3);
    expect(e.evidenceLines[1]).toBe("Ticket DEMO-103388: unassigned from 27 Nov to 29 Nov.");
    expect(e.stages.map((s) => [s.stage, s.confidence, s.outcome])).toEqual([["distilled", 0.58, "below_threshold"], ["reference", 0.71, "below_threshold"], ["human", null, "upheld"]]);
    expect(e.confidenceLines[2]).toBe("Sent to a human reviewer: finding confirmed by QA, used for calibration");
    expect(e.auditLines).toContain("Models: airis-distilled v1.4, then airis-reference v2.1");
    expect(e.approval).toMatchObject({ required: false, label: "Low Risk · No Approval Needed", tone: "neutral" });
    expect(e.aiUsage).toMatchObject({ tokensIn: 9240, tokensOut: 610 });
    expect((await get("/v1/evaluations/EV-00000")).statusCode).toBe(404);
  });

  it("blocks Mei Ling's goodwill credit until a person approves it; approver and time are in the audit", async () => {
    const before = EvaluationDetail.parse((await get("/v1/evaluations/EV-88213")).json());
    expect(before).toMatchObject({ risk: "high", recommendation: "Goodwill credit of RM 30 on the next bill, with the technician visit.", route: "reference_model" });
    expect(before.approval).toMatchObject({ required: true, status: "pending", blocked: true, canApprove: true, approvedBy: null, label: "High Risk · Needs Human Approval", tone: "negative" });

    const token = await signIn();
    const res = await post("/v1/evaluations/EV-88213/recommendation/approve", { note: "Checked with the technician booking" }, { authorization: `Bearer ${token}` });
    expect(res.statusCode).toBe(200);
    const done = ApproveRecommendationResponse.parse(res.json());
    expect(done).toMatchObject({ evaluationId: "EV-88213", approver: "chiew", approval: { status: "approved", blocked: false, canApprove: false, approvedBy: "chiew", label: "Approved by Chiew · Logged", tone: "positive" } });
    const row = audit("evaluation.recommendation_approved");
    expect(row).toHaveLength(1);
    expect(row[0]).toMatchObject({ id: done.auditId, actor: "chiew", target: "EV-88213" });
    expect(JSON.parse(row[0].payload!)).toMatchObject({ approver: "chiew", approvedAt: done.approvedAt, note: "Checked with the technician booking" });
    expect(app.ctx.db.select().from(schema.evaluations).where(eq(schema.evaluations.id, "EV-88213")).get()).toMatchObject({ approvedBy: "chiew", approvedAt: done.approvedAt });

    const again = await post("/v1/evaluations/EV-88213/recommendation/approve", {}, { authorization: `Bearer ${token}` });
    expect(again.statusCode).toBe(409);
    expect(ApprovalConflict.parse(again.json())).toMatchObject({ code: "already_approved", approvedBy: "chiew", approvedAt: done.approvedAt });
    expect(audit("evaluation.recommendation_approved")).toHaveLength(1);
  });

  it("needs a signed-in person (401 for nobody), records who approved, and refuses what cannot be approved", async () => {
    expect((await post("/v1/evaluations/EV-88213/recommendation/approve", {}, ANONYMOUS)).statusCode).toBe(401);
    const res = await post("/v1/evaluations/EV-88213/recommendation/approve", {});
    expect(ApproveRecommendationResponse.parse(res.json()).approver).toBe("chiew");
    const low = await post("/v1/evaluations/EV-88140/recommendation/approve", {});
    expect(low.statusCode).toBe(409);
    expect(ApprovalConflict.parse(low.json()).code).toBe("approval_not_required");
    expect((await post("/v1/evaluations/EV-00000/recommendation/approve", {})).statusCode).toBe(404);
    expect((await post("/v1/evaluations/EV-88213/recommendation/approve", { note: "x".repeat(501) })).statusCode).toBe(400);
  });

  it("holds a high-risk recommendation back while its human review is pending", async () => {
    app.ctx.db.update(schema.evaluations).set({ risk: "high" }).where(eq(schema.evaluations.id, "EV-88302")).run();
    const e = EvaluationDetail.parse((await get("/v1/evaluations/EV-88302")).json());
    expect(e.approval).toMatchObject({ blocked: true, canApprove: false });
    const res = await post("/v1/evaluations/EV-88302/recommendation/approve", {});
    expect(res.statusCode).toBe(409);
    expect(ApprovalConflict.parse(res.json()).code).toBe("review_pending");
  });

  it("POST /v1/evaluations: survey without a reply is 409, unknown is 404, a call with a transcript is not made twice", async () => {
    await post("/v1/surveys", { ticketId: "DEMO-103402" }); // held S-2045
    expect((await post("/v1/evaluations", { source: "survey", surveyId: "S-2045" })).statusCode).toBe(409);
    expect((await post("/v1/evaluations", { source: "survey", surveyId: "S-0" })).statusCode).toBe(404);
    expect((await post("/v1/evaluations", { source: "post_call", ticketId: "DEMO-000" })).statusCode).toBe(404);
    expect((await post("/v1/evaluations", { source: "live", chatId: "C-0" })).statusCode).toBe(404);
    expect((await post("/v1/evaluations", { source: "nope" })).statusCode).toBe(400);
    const call = await post("/v1/evaluations", { source: "post_call", ticketId: "DEMO-103154" });
    expect(call.statusCode).toBe(200);
    expect(call.json()).toMatchObject({ duplicate: true, evaluation: { id: "EV-88067" } });
    const dup = await post("/v1/evaluations", { source: "survey", surveyId: "S-2037" });
    expect(dup.json()).toMatchObject({ duplicate: true, evaluation: { id: "EV-88213" } });
  });

  it("shows the post-call voice evaluation: score 83 of 100 and evidence lines that exist in the transcript", async () => {
    const e = EvaluationDetail.parse((await get("/v1/evaluations/EV-88067")).json());
    const v = e.voice!;
    expect(v).toMatchObject({ customerName: "Kumar R.", agentName: "Hafiz", ticketId: "DEMO-103154", score: 83, maxScore: 100 });
    expect(v.callLine).toBe("Voice · 28 Nov, 1:58 pm · 6:04 · Agent Hafiz · Ticket DEMO-103154 · Evaluated 3 minutes after the call ended");
    expect(v.summaryLine).toBe("Rubric QA-Voice v2.7 · airis-distilled v1.4 · Confidence 0.88, no escalation");
    expect(e).toMatchObject({ confidence: 0.88, route: "distilled_only", routeLabel: "No Escalation", rubricVersion: "QA-Voice v2.7", agentName: "Hafiz" });
    expect(v.transcript.map((l) => l.id)).toEqual(["L0", "L1", "L2", "L3", "L4", "L5", "L6", "L7", "L8"]);
    expect(v.criteria).toHaveLength(6);
    const ids = new Set(v.transcript.map((l) => l.id));
    for (const c of v.criteria) {
      expect(c.evidenceLines.length).toBeGreaterThan(0);
      for (const l of c.evidenceLines) expect(ids.has(l)).toBe(true);
    }
    const notMet = v.criteria.filter((c) => c.result === "Not Met");
    expect(notMet.map((c) => c.name)).toEqual(["Commitments Kept"]);
    const line = v.transcript.find((l) => l.id === notMet[0].evidenceLines[0])!;
    expect(line.text).toContain("I will call you back by 5 pm");
  });
});

describe("reviews and calibration", () => {
  const calibration = async () => ReviewQueue.parse((await get("/v1/reviews")).json()).calibration;

  it("lists the three pending cases with the scenario's wording and the baseline counts", async () => {
    const q = ReviewQueue.parse((await get("/v1/reviews?status=pending")).json());
    expect(q.pendingCount).toBe(3);
    expect(q.reviews.map((r) => [r.id, r.channel, r.agentName, r.referenceConfidence])).toEqual([["EV-88302", "Voice", "Farah", 0.74], ["EV-88317", "WhatsApp", "Daniel", 0.69], ["EV-88329", "Email", "Priya", 0.77]]);
    expect(q.reviews[0].suggestedOverride.reason).toBe("Verified by OTP");
    expect(q.calibration).toMatchObject({ reviewedCases: 1640, overrides: 144, coachingItems: 38, rubricChangesProposed: 3, knowledgeArticlesUpdated: 6, pendingReviews: 3 });
    expect(q.calibration.tiles.map((t) => t.value)).toEqual(["1,640", "91.2%", "144", "38"]);
    expect(q.calibration.changes.map((c) => c.text)).toEqual(["3 changes proposed, 2 approved into QA-Digital v3.2.", "6 articles updated from overridden findings.", "38 coaching items; the most common is confirming the fix before closing.", "3 fixes raised from recurring findings, tracked on the Coverage and ROI tab."]);
    expect(ReviewQueue.parse((await get("/v1/reviews?status=completed")).json()).reviews).toEqual([]);
  });

  it("overriding EV-88302 changes the counts, proposes a rubric change and adds an audit row", async () => {
    const before = await calibration();
    expect((await post("/v1/reviews/EV-88302", { outcome: "overridden" })).statusCode).toBe(400);
    expect((await post("/v1/reviews/EV-88302", { outcome: "overridden", reason: "  " })).statusCode).toBe(400);
    const auditBefore = app.ctx.db.select().from(schema.auditEvents).all().length;

    const res = await post("/v1/reviews/EV-88302", { outcome: "overridden", reason: "Verified by OTP" });
    expect(res.statusCode).toBe(200);
    const r = ReviewResponse.parse(res.json());
    expect(r.outcomeText).toBe("Overridden: Verification was done by one-time PIN on the customer’s phone, so it does not appear in the transcript.");
    expect(r.nextText).toBe("Rubric change proposed: accept a logged OTP event as verification in QA-Voice v2.8.");
    expect(r.followUp).toMatchObject({ kind: "rubric_proposal", rubric: "QA-Voice v2.8" });
    expect(r.review).toMatchObject({ id: "rev-EV-88302", outcome: "overridden", rubricChange: "QA-Voice v2.8", knowledgeChange: null });
    expect(r.pendingCount).toBe(2);
    expect(r.item).toMatchObject({ id: "EV-88302", status: "overridden" });
    expect(r.calibration).toMatchObject({ reviewedCases: 1641, overrides: 145, coachingItems: 38, rubricChangesProposed: 4, pendingReviews: 2 });
    expect(r.calibration.tiles.map((t) => t.value)).toEqual(["1,641", "91.2%", "145", "38"]);
    expect(r.calibration.changes[0].text).toBe("4 changes proposed, 2 approved into QA-Digital v3.2.");
    expect(await calibration()).toMatchObject({ overrides: 145 });

    expect(audit("review.overridden")).toHaveLength(1);
    expect(audit("rubric.change_proposed")).toHaveLength(1);
    expect(app.ctx.db.select().from(schema.auditEvents).all().length).toBe(auditBefore + 2);
    expect(app.ctx.db.select().from(schema.reviewFollowups).all()).toMatchObject([{ evaluationId: "EV-88302", kind: "rubric_proposal" }]);

    expect((await post("/v1/reviews/EV-88302", { outcome: "upheld" })).statusCode).toBe(409);
    const e = EvaluationDetail.parse((await get("/v1/evaluations/EV-88302")).json());
    expect(e).toMatchObject({ reviewStatus: "overridden" });
    expect(e.stages[2].outcome).toBe("overridden");
    // the completed card survives a reload
    const all = ReviewQueue.parse((await get("/v1/reviews?status=all")).json());
    expect(all.reviews.map((x) => x.status)).toEqual(["overridden", "pending", "pending"]);
    expect(all.reviews[0].result?.outcomeText).toBe(r.outcomeText);
  });

  it("upholding EV-88317 creates a coaching item; EV-88329 overridden updates knowledge; a custom reason is kept", async () => {
    const up = ReviewResponse.parse((await post("/v1/reviews/EV-88317", { outcome: "upheld" })).json());
    expect(up.outcomeText).toBe("Upheld.");
    expect(up.nextText).toBe("Coaching item created for Daniel: acknowledge frustration before restating limits.");
    expect(up.followUp).toMatchObject({ kind: "coaching_item", agentName: "Daniel", text: up.nextText });
    expect(up.calibration).toMatchObject({ reviewedCases: 1641, overrides: 144, coachingItems: 39 });
    expect(audit("coaching.created")).toHaveLength(1);
    expect(JSON.parse(audit("coaching.created")[0].payload!)).toMatchObject({ agent: "Daniel" });

    const k = ReviewResponse.parse((await post("/v1/reviews/EV-88329", { outcome: "overridden", reason: "Confirmed by phone" })).json());
    expect(k.followUp?.kind).toBe("knowledge_update");
    expect(k.review.knowledgeChange).toBe("link phone confirmations to the email case.");
    expect(k.calibration).toMatchObject({ knowledgeArticlesUpdated: 7, overrides: 145 });
    expect(k.calibration.changes[1].text).toBe("7 articles updated from overridden findings.");
    expect(audit("knowledge.update_proposed")).toHaveLength(1);

    const c = ReviewResponse.parse((await post("/v1/reviews/EV-88302", { outcome: "overridden", reason: "Some other reason" })).json());
    expect(c.outcomeText).toBe("Overridden: Some other reason");
  });

  it("overriding EV-88317 logs a calibration case, not a coaching item", async () => {
    const r = ReviewResponse.parse((await post("/v1/reviews/EV-88317", { outcome: "overridden", reason: "Tone acceptable" })).json());
    expect(r.outcomeText).toBe("Overridden: Reviewer judged the wording firm but polite.");
    expect(r.nextText).toBe("Logged as a disagreement to recalibrate tone scoring.");
    expect(r.followUp).toMatchObject({ kind: "calibration_case" });
    expect(r.calibration).toMatchObject({ overrides: 145, coachingItems: 38, rubricChangesProposed: 3, knowledgeArticlesUpdated: 6 });
    expect(audit("calibration.case_logged")).toHaveLength(1);
  });

  it("404 for an unknown evaluation, 409 for one that never needed review", async () => {
    expect((await post("/v1/reviews/EV-00000", { outcome: "upheld" })).statusCode).toBe(404);
    expect((await post("/v1/reviews/EV-88213", { outcome: "upheld" })).statusCode).toBe(409);
    expect((await post("/v1/reviews/EV-88302", { outcome: "maybe" })).statusCode).toBe(400);
  });
});

describe("metrics", () => {
  const spend = async (q?: number) => SpendMetrics.parse((await get(`/v1/metrics/spend${q ? `?qaCostPerPersonRm=${q}` : ""}`)).json());

  it("coverage: headline cards and the simulated month", async () => {
    const c = CoverageMetrics.parse((await get("/v1/metrics/coverage")).json());
    expect(c).toMatchObject({ month: "2026-11", monthLabel: "Simulated Month · November 2026", inScope: 80412, evaluated: 80412, coverage: 1, manualCoverage: 0.05 });
    expect(c.heads.map((h) => [h.label, h.value, h.accent])).toEqual([["QA Coverage", "5% to 100%", false], ["Evaluations per Month", "About 80,000", false], ["Dedicated QA Team", "30 to 5", true], ["Voice and Digital", "Post-Call + Live", false]]);
    expect((await get("/v1/metrics/coverage?month=2026-10")).statusCode).toBe(404);
    expect((await get("/v1/metrics/coverage?month=nope")).statusCode).toBe(400);
  });

  it("spend at RM 4,500: AI cost 14,990 summed from ai_usage; RM 135,000 manual, RM 37,490 with Airis, RM 33.75 and RM 0.47 per evaluation", async () => {
    const s = await spend();
    expect(s).toMatchObject({ qaCostPerPersonRm: 4500, totalAiCostRm: 14990, evaluations: 80412 });
    expect(s.lines.map((l) => [l.item, l.volume, l.costRm])).toEqual([["Input tokens", "398.6 M", 5320], ["Output tokens", "29.4 M", 860], ["Voice transcription", "240,136 min", 5760], ["Infrastructure", "", 3050]]);
    expect(s.manual).toMatchObject({ monthlyCostRm: 135000, costPerEvaluationRm: 33.75 });
    expect(s.withAiris).toMatchObject({ qaCostRm: 22500, monthlyCostRm: 37490, costPerEvaluationRm: 0.47 });
    expect(s.saving).toMatchObject({ monthlyRm: 97510, perEvaluationRm: 33.28 });
    expect(s.table.map((r) => [r.manual, r.withAiris])).toEqual([["About 4,000", "80,412"], ["RM 135,000", "RM 37,490"], ["RM 33.75", "RM 0.47"], ["—", "25"]]);
    expect(s.totalRow).toEqual({ label: "Total AI Cost", volume: "80,412 evaluations", cost: "14,990" });
    expect(s.aiUsage).toMatchObject({ rows: 0, evaluations: 0 });
    // spend is a SUM over ai_usage: the table's monthly rows are the 14,990
    const sum = app.ctx.sqlite!.prepare("SELECT ROUND(SUM(cost_rm), 2) AS c FROM ai_usage WHERE id LIKE 'use-sim-%'").get() as { c: number };
    expect(sum.c).toBe(14990);
  });

  it("changing QA cost per person changes cost per evaluation, computed from the ai_usage totals", async () => {
    const low = await spend(2000);
    const high = await spend(9000);
    expect(low.withAiris.costPerEvaluationRm).toBe(0.31);
    expect(high.withAiris.costPerEvaluationRm).toBe(0.75);
    expect(high.manual.costPerEvaluationRm).toBe(67.5);
    expect(high.table[2]).toMatchObject({ manual: "RM 67.50", withAiris: "RM 0.75" });
    expect(high.totalAiCostRm).toBe(low.totalAiCostRm);
    expect((await get("/v1/metrics/spend?qaCostPerPersonRm=500")).statusCode).toBe(400);
    expect((await get("/v1/metrics/spend?qaCostPerPersonRm=abc")).statusCode).toBe(400);
  });

  it("a live mock call raises spend, and a live evaluation adds to the evaluation count and its route", async () => {
    const before = await spend();
    const routeBefore = RoutingMetrics.parse((await get("/v1/metrics/routing")).json());
    await app.ctx.ai.run("emotion", { scenarioId: "mei-ling-wifi", step: 2 }, EmotionOut, { chatId: "C-1002" });
    const after = await spend();
    expect(after.totalAiCostRm).toBeGreaterThan(before.totalAiCostRm);
    expect(after.aiUsage.rows).toBe(1);
    expect(after.aiUsage.tokensIn).toBeGreaterThan(0);
    expect(after.lines[0].volumeValue).toBeGreaterThan(before.lines[0].volumeValue!);
    expect(after.lines[0].costRm).toBeGreaterThan(before.lines[0].costRm);

    resolveTicket("DEMO-103402");
    await post("/v1/surveys", { ticketId: "DEMO-103402" });
    await reply("Jason L.", "DEMO-103402", "2. Not happy, still not fixed.");
    await post("/v1/surveys/mailbox/read", {});
    const withEval = await spend();
    expect(withEval.evaluations).toBe(80413);
    expect(withEval.aiUsage.evaluations).toBe(1);
    expect(withEval.totalRow.volume).toBe("80,413 evaluations");
    const routeAfter = RoutingMetrics.parse((await get("/v1/metrics/routing")).json());
    expect(routeAfter.total).toBe(routeBefore.total + 1);
    expect(routeAfter.routes.find((r) => r.route === "reference_model")!.count).toBe(routeBefore.routes.find((r) => r.route === "reference_model")!.count + 1);
  });

  it("routing: counts, shares and the distilled against reference table", async () => {
    const r = RoutingMetrics.parse((await get("/v1/metrics/routing")).json());
    expect(r.total).toBe(80412);
    expect(r.routes.map((x) => [x.label, x.valueLabel, x.tooltip])).toEqual([
      ["Distilled model only", "73,594 · 91.5%", "Confidence at or above 0.80 on first pass"],
      ["Escalated to reference model", "5,178 · 6.4%", "Below 0.80 on the distilled model"],
      ["Escalated to human reviewer", "1,640 · 2.0%", "Still below 0.80 on the reference model"],
    ]);
    expect(r.routes[0].share).toBeCloseTo(0.9152, 3);
    expect(r.distillationTable).toEqual([{ measure: "Agreement with human reviewer", distilled: "91.2%", reference: "94.6%" }, { measure: "Cost per evaluation", distilled: "RM 0.04", reference: "RM 0.10" }, { measure: "Share of evaluations handled", distilled: "91.5%", reference: "6.4%" }]);
    expect(r.footnote).toBe("Below the 0.80 confidence threshold a result goes to the reference model, then to a human reviewer if still below.");
  });

  it("improvements map one to one to metrics.yaml", async () => {
    const i = ImprovementsMetrics.parse((await get("/v1/metrics/improvements")).json());
    expect(i.improvements.map((x) => [x.id, x.fromEvaluationId, x.statusLabel, x.tone, x.after])).toEqual([["imp-1", "EV-88140", "Verified", "positive", "9.7%"], ["imp-2", "EV-88067", "Verified", "positive", "21"], ["imp-3", "EV-88213", "Measuring", "mixed", "Day 12 of 30"]]);
  });
});

describe("Live Production stays closed", () => {
  it("a production session is refused on the approval route while the flag is off", async () => {
    const t = app.ctx.sessions.create("chiew", "production").token;
    const res = await post("/v1/evaluations/EV-88213/recommendation/approve", {}, { authorization: `Bearer ${t}` });
    expect(res.statusCode).toBe(403);
    expect(audit("evaluation.recommendation_approved")).toHaveLength(0);
  });
});
