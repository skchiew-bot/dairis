import { describe, expect, it } from "vitest";
import { loadScenarios } from "../../scenarios/src/index";
import * as c from "./index";

const sc = loadScenarios();
const survey = (id: string) => sc.surveys.surveys.find((s) => s.id === id)!;
const lines = (s: string) => s.split("\n");
const THRESHOLD = 0.8;
const metrics = sc.metrics.simulated as any;

/** Build an Evaluation from a survey's scenario evaluation block (the same values the seed uses). */
function evaluationFrom(surveyId: string, approvedBy: string | null = null): c.Evaluation {
  const s = survey(surveyId);
  const e = s.evaluation!;
  const route = e.route.includes("Human") ? "human_reviewer" : e.route.includes("Reference") ? "reference_model" : "distilled_only";
  const confs = [...e.conf.matchAll(/(\d\.\d\d)/g)].map((m) => Number(m[1])).filter((n) => n !== THRESHOLD);
  const rubric = e.audit.match(/Rubric: ([^\n]+)/)![1];
  const model = e.audit.match(/Models?: ([^\n]+)/)![1];
  const tokens = e.audit.match(/Tokens: ([\d,]+) in · ([\d,]+) out/)!;
  const cost = Number(e.audit.match(/Cost RM ([\d.]+)/)![1]);
  const high = e.risk === "high";
  const stages: c.EvaluationStage[] = [
    { stage: "distilled", model: "airis-distilled v1.4", confidence: confs[0], threshold: THRESHOLD, outcome: confs[0] >= THRESHOLD ? "accepted" : "below_threshold" },
    { stage: "reference", model: "airis-reference v2.1", confidence: route === "distilled_only" ? null : confs[1], threshold: THRESHOLD, outcome: route === "distilled_only" ? "not_reached" : route === "reference_model" ? "accepted" : "below_threshold" },
    { stage: "human", model: null, confidence: null, threshold: THRESHOLD, outcome: route === "human_reviewer" ? "upheld" : "not_reached" },
  ];
  return {
    id: e.id, source: s.topic.includes("Voice") ? "post_call" : "survey", surveyId: s.id, ticketId: s.caseRef, chatId: null, customerName: s.customer, agentName: null,
    channel: s.topic.split(" · ").at(-1)!, finding: e.finding, rationale: e.why, evidenceLines: lines(e.evidence), rubricVersion: rubric, modelVersion: model,
    modelVersions: model.replace(/^then /, "").split(/, then |, /), confidence: confs.at(-1)!, threshold: THRESHOLD, stages, route, routeLabel: e.route,
    confidenceLines: lines(e.conf), auditLines: lines(e.audit), recommendation: e.rec, risk: e.risk,
    approval: {
      required: high, status: !high ? "not_required" : approvedBy ? "approved" : "pending", blocked: high && !approvedBy, canApprove: high && !approvedBy,
      approvedBy, approvedAt: approvedBy ? "2026-12-07T10:20:00+08:00" : null, auditId: approvedBy ? "aud-approve-1" : null,
      label: !high ? "Low Risk · No Approval Needed" : approvedBy ? "Approved by Chiew · Logged" : "High Risk · Needs Human Approval", tone: !high ? "neutral" : approvedBy ? "positive" : "negative",
    },
    reviewStatus: route === "human_reviewer" ? "upheld" : "not_required",
    review: route === "human_reviewer" ? { id: `rev-${e.id}`, evaluationId: e.id, reviewer: "qa.lead", outcome: "upheld", reason: "Finding confirmed by QA", rubricChange: null, knowledgeChange: null, at: "2026-11-30" } : null,
    aiUsage: {
      tokensIn: Number(tokens[1].replace(/,/g, "")), tokensOut: Number(tokens[2].replace(/,/g, "")), transcriptionMin: Number(e.audit.match(/Transcription (\d+) min/)?.[1] ?? 0), costRm: cost,
      calls: [{ id: `use-${e.id}`, task: "evaluate", provider: "mock", model, tokensIn: Number(tokens[1].replace(/,/g, "")), tokensOut: Number(tokens[2].replace(/,/g, "")), transcriptionMin: Number(e.audit.match(/Transcription (\d+) min/)?.[1] ?? 0), costRm: cost, at: "2026-11-30" }],
    },
    createdAt: "2026-11-30",
  };
}

const insightFor = (id: string): c.SurveyInsightRecord => {
  const s = survey(id);
  const level = s.effort!.split(":")[0].toLowerCase() as c.SurveyInsight["effort"]["level"];
  return { surveyId: s.id, score: s.score!, sentiment: s.sentiment as c.SurveyInsight["sentiment"], themes: s.themes!.split(" · "), effort: { level, text: s.effort! }, tone: s.score! >= 4 ? "positive" : s.score! <= 2 ? "negative" : "mixed", createdAt: "2026-12-07T10:07:00+08:00" };
};

const ASK = (id: string) => sc.surveys.askTemplate.replace("{case}", survey(id).caseRef).replace("{first}", survey(id).firstName);
const email = (id: string): c.SurveyEmail => ({ to: `${survey(id).caseRef.toLowerCase()}@survey.simulated.test`, subject: ASK(id).split("\n")[0].replace("Subject: ", ""), body: ASK(id).split("\n").slice(2).join("\n"), messageId: "mp-1" });

function surveyItem(id: string): c.SurveyItem {
  const s = survey(id);
  const held = s.status === "held";
  const replied = !!s.reply;
  const evaluation = s.evaluation ? evaluationFrom(id) : null;
  return {
    id: s.id, ticketId: s.caseRef, customerId: "cus-x", customerName: s.customer, firstName: s.firstName, dateLabel: s.date, topic: s.topic,
    status: held ? "held" : replied ? "replied" : "sent",
    statusLabel: held ? "Held · Case Open" : `Replied · Score ${s.score}`, statusTone: held ? "held" : s.score! >= 4 ? "positive" : s.score! <= 2 ? "negative" : "mixed",
    heldReason: s.heldReason ?? null, sentAt: held ? null : "2026-11-30T16:10:00+08:00", sentLabel: s.sent ?? null, email: held ? null : email(id),
    reply: replied ? { text: s.reply!, receivedAt: "2026-11-30T18:02:00+08:00", receivedLabel: s.replied!, mailMessageId: "mp-2" } : null,
    waitingNote: null, insight: replied ? insightFor(id) : null,
    caseLink: { ticketId: s.caseRef, ticketStatus: held ? "open" : "resolved", explanation: s.link ?? null, chatId: null }, action: s.action ?? null,
    evaluationTriggered: !!evaluation, evaluationNote: evaluation ? null : "Airis starts an evaluation when the score is 3 or below, or the reply says the issue is unresolved.", evaluation,
  };
}

describe("Caira shapes", () => {
  it("parses a SendSurvey request with defaults and its sent and held responses", () => {
    expect(c.SendSurvey.parse({ ticketId: "DEMO-104233" })).toEqual({ ticketId: "DEMO-104233", channel: "email", trigger: "case_resolved" });
    expect(() => c.SendSurvey.parse({ ticketId: "DEMO-104233", channel: "sms" })).toThrow();
    const sent = { surveyId: "S-2041", ticketId: "DEMO-104233", customerId: "cus-nadia", status: "sent", heldReason: null, sentAt: "2026-12-07T09:52:00+08:00", email: email("S-2041"), duplicate: false, auditId: "aud-1" };
    expect(c.SendSurveyResponse.parse(sent).status).toBe("sent");
    const held = { ...sent, surveyId: "S-2044", ticketId: "DEMO-103655", status: "held", heldReason: survey("S-2044").heldReason, sentAt: null, email: null };
    expect(c.SendSurveyResponse.parse(held).email).toBeNull();
  });

  it("parses the survey insight for every replied scenario survey", () => {
    for (const s of sc.surveys.surveys.filter((x) => x.reply)) {
      const parsed = c.SurveyInsightRecord.parse(insightFor(s.id));
      expect(parsed.score).toBe(s.score);
    }
    expect(c.SurveyInsight.safeParse({ score: 6, sentiment: "Positive", themes: [], effort: { level: "low", text: "x" } }).success).toBe(false);
    expect(insightFor("S-2037").themes).toEqual(["Closed but not fixed", "Unanswered email"]);
  });

  it("parses the Survey Insights view built from all seven scenario surveys", () => {
    const items = sc.surveys.surveys.map((s) => surveyItem(s.id));
    const view = {
      tiles: [
        { key: "sent", label: "Surveys Sent by Email", value: "5 sent · 2 held", note: "Held while the case is still open" },
        { key: "replies_read", label: "Replies Read From Mailbox", value: "5 of 5", note: "Mailbox read just now" },
        { key: "evaluations_triggered", label: "Airis Evaluations Triggered", value: "3 of 5 replies", note: "Score of 3 or below, or issue reported as unresolved" },
        { key: "escalations", label: "Escalations on Low Confidence", value: "1 to model · 1 to human", note: "Below the 0.80 confidence threshold" },
      ],
      counts: { sent: 5, held: 2, replied: 5, awaitingReply: 0, unreadInMailbox: 0, evaluationsTriggered: 3, escalatedToReferenceModel: 1, escalatedToHumanReviewer: 1 },
      confidenceThreshold: 0.8,
      mailbox: { unread: 0, lastReadAt: "2026-12-07T10:07:00+08:00" },
      items,
    };
    const parsed = c.SurveyInsightsView.parse(view);
    expect(parsed.items.map((i) => i.status).filter((s) => s === "held")).toHaveLength(2);
    expect(parsed.items.find((i) => i.id === "S-2037")!.evaluation!.id).toBe("EV-88213");
    expect(c.SurveyListQuery.parse({ status: "held" }).status).toBe("held");
    expect(c.SurveyDetailResponse.parse(items[1]).id).toBe("S-2037");
  });

  it("parses a mailbox read that reads Nadia's reply, creates an insight and starts no evaluation", () => {
    const read = {
      readAt: "2026-12-07T10:07:00+08:00", mailbox: { unreadBefore: 1, unreadAfter: 0 },
      replies: [{ surveyId: "S-2041", ticketId: "DEMO-104233", customerName: "Nadia A.", mailMessageId: "mp-9", receivedAt: "2026-12-07T10:07:00+08:00", score: 5, text: survey("S-2041").reply }],
      insights: [insightFor("S-2041")], evaluationsStarted: [], unmatched: 0, auditId: "aud-2",
    };
    expect(c.MailboxReadResponse.parse(read).insights[0].sentiment).toBe("Positive");
    expect(c.ReadMailbox.parse({})).toEqual({ unreadOnly: true });
  });
});

describe("Evaluation shapes", () => {
  it("parses Farid's EV-88140 (human reviewer, upheld, low risk)", () => {
    const e = c.Evaluation.parse(evaluationFrom("S-2033"));
    expect(e.id).toBe("EV-88140");
    expect(e.route).toBe("human_reviewer");
    expect(e.risk).toBe("low");
    expect(e.rubricVersion).toBe("QA-Digital v3.2");
    expect(e.stages.map((s) => s.confidence)).toEqual([0.58, 0.71, null]);
    expect(e.evidenceLines).toHaveLength(3);
    expect(e.approval.blocked).toBe(false);
  });

  it("parses Mei Ling's EV-88213 with route reference_model and risk high, blocked until approved", () => {
    const e = c.Evaluation.parse(evaluationFrom("S-2037"));
    expect(e.route).toBe("reference_model");
    expect(e.risk).toBe("high");
    expect(e.confidence).toBe(0.93);
    expect(e.approval).toMatchObject({ required: true, status: "pending", blocked: true, canApprove: true });
    expect(e.aiUsage.costRm).toBe(0.05);
    const approved = c.Evaluation.parse(evaluationFrom("S-2037", "chiew"));
    expect(approved.approval).toMatchObject({ status: "approved", blocked: false, approvedBy: "chiew" });
  });

  it("parses the start request variants and the response", () => {
    expect(c.StartEvaluation.parse({ source: "survey", surveyId: "S-2037" }).source).toBe("survey");
    expect(c.StartEvaluation.parse({ source: "post_call", ticketId: "DEMO-103154" }).source).toBe("post_call");
    expect(c.StartEvaluation.parse({ source: "live", chatId: "chat-1" }).source).toBe("live");
    expect(c.StartEvaluation.safeParse({ source: "survey" }).success).toBe(false);
    const res = c.StartEvaluationResponse.parse({ evaluation: evaluationFrom("S-2037"), duplicate: false, auditId: "aud-3" });
    expect(res.evaluation.id).toBe("EV-88213");
    expect(c.EvaluationListQuery.parse({ route: "human_reviewer", risk: "low" }).route).toBe("human_reviewer");
    expect(c.EvaluationList.parse({ total: 3, evaluations: ["S-2037", "S-2033", "S-2025"].map((id) => evaluationFrom(id)) }).evaluations).toHaveLength(3);
  });

  it("parses the voice evaluation EV-88067: score 83 of 100, ids on lines, evidence lines per criterion", () => {
    const v = sc.quality.voiceEvaluation;
    const voice = {
      customerName: v.customer, agentName: v.agent, ticketId: v.ticket,
      callLine: "Voice · 28 Nov, 1:58 pm · 6:04 · Agent Hafiz · Ticket DEMO-103154 · Evaluated 3 minutes after the call ended",
      summaryLine: `Rubric ${v.rubric} · ${v.model} · confidence ${v.confidence}, no escalation`,
      score: v.score, maxScore: 100,
      transcript: v.transcript.map((l, i) => ({ id: `L${i}`, t: l.t, who: l.who, text: l.text })),
      criteria: v.criteria.map((k, i) => ({ id: `K${i}`, name: k.name, result: k.result, why: k.why, evidenceLines: k.evidenceLines.map((n) => `L${n}`) })),
    };
    const detail = c.EvaluationDetail.parse({ ...evaluationFrom("S-2025"), voice });
    expect(detail.id).toBe("EV-88067");
    expect(detail.voice!.score).toBe(83);
    expect(detail.voice!.maxScore).toBe(100);
    expect(detail.voice!.transcript).toHaveLength(9);
    const commitments = detail.voice!.criteria.find((k) => k.name === "Commitments Kept")!;
    expect(commitments.result).toBe("Not Met");
    expect(commitments.evidenceLines).toEqual(["L7"]);
    const ids = new Set(detail.voice!.transcript.map((l) => l.id));
    for (const k of detail.voice!.criteria) for (const l of k.evidenceLines) expect(ids.has(l)).toBe(true);
    expect(c.EvaluationDetail.parse({ ...evaluationFrom("S-2037"), voice: null }).voice).toBeNull();
  });

  it("parses the approval request, response and conflict shapes", () => {
    expect(c.ApproveRecommendation.parse({})).toEqual({});
    const approved = evaluationFrom("S-2037", "chiew").approval;
    const ok = c.ApproveRecommendationResponse.parse({ evaluationId: "EV-88213", approver: "chiew", approvedAt: approved.approvedAt, auditId: "aud-4", approval: approved });
    expect(ok.approval.blocked).toBe(false);
    expect(c.ApprovalConflict.parse({ error: "Already approved", code: "already_approved", approvedBy: "chiew", approvedAt: "2026-12-07T10:20:00+08:00" }).code).toBe("already_approved");
    expect(c.ApprovalConflict.safeParse({ error: "x", code: "nope" }).success).toBe(false);
  });
});

describe("Review shapes", () => {
  const q = sc.quality.reviewQueue;
  const item = (id: string, status: c.ReviewQueueItem["status"] = "pending", result: c.ReviewResult | null = null): c.ReviewQueueItem => {
    const r = q.find((x) => x.id === id)!;
    return { id: r.id, channel: r.ch, agentName: r.agent, referenceConfidence: Number(r.conf), finding: r.finding, evidence: r.ev, status, suggestedOverride: { reason: r.reason, explanation: r.over }, result };
  };
  const calibration = (over = 0, up = 0): c.CalibrationSummary => {
    const k = metrics.calibration;
    return {
      month: "2026-11", reviewedCases: k.reviewedCases + over + up, overrides: k.overrides + over, coachingItems: k.coachingItems + up, rubricChangesProposed: k.rubricChangesProposed + (over ? 1 : 0), rubricChangesApproved: 2,
      knowledgeArticlesUpdated: k.knowledgeArticlesUpdated, reviewerAgreement: metrics.distillation.distilledAgreement, pendingReviews: 3 - over - up,
      tiles: [
        { key: "reviewed_cases", label: "Human-Reviewed Cases", value: "1,640", note: "This month, from the escalation route" },
        { key: "reviewer_agreement", label: "Reviewer Agreement", value: "91.2%", note: "Distilled model against human outcome" },
        { key: "overrides", label: "Overrides", value: "144", note: "Each one becomes a calibration case" },
        { key: "coaching_items", label: "Coaching Items Created", value: "38", note: "Sent to team leaders with the evidence" },
      ],
      changes: [{ key: "rubric", label: "Rubric", text: "3 changes proposed, 2 approved into QA-Digital v3.2.", tone: "purple" }],
    };
  };

  it("parses the pending review queue with EV-88302, EV-88317 and EV-88329", () => {
    const queue = c.ReviewQueue.parse({ pendingCount: 3, reviews: q.map((r) => item(r.id)), calibration: calibration() });
    expect(queue.reviews.map((r) => r.id)).toEqual(["EV-88302", "EV-88317", "EV-88329"]);
    expect(queue.reviews[0].referenceConfidence).toBe(0.74);
    expect(queue.reviews[1].suggestedOverride.reason).toBe("Tone acceptable");
    expect(c.ReviewListQuery.parse({})).toEqual({ status: "pending" });
  });

  it("parses an override of EV-88302 (rubric proposal) and an uphold of EV-88317 (coaching item)", () => {
    const rec = (id: string, outcome: "upheld" | "overridden", reason: string | null, rubricChange: string | null = null): c.ReviewRecord => ({ id: `rev-${id}`, evaluationId: id, reviewer: "qa.lead", outcome, reason, rubricChange, knowledgeChange: null, at: "2026-12-07T10:30:00+08:00" });
    const a = q.find((x) => x.id === "EV-88302")!;
    const over: c.ReviewResult = { review: rec("EV-88302", "overridden", a.reason, a.overNext), outcomeText: `Overridden: ${a.over}`, nextText: a.overNext, followUp: { kind: "rubric_proposal", id: "rp-1", rubric: "QA-Voice v2.8", text: a.overNext, createdAt: "2026-12-07T10:30:00+08:00" } };
    const b = q.find((x) => x.id === "EV-88317")!;
    const up: c.ReviewResult = { review: rec("EV-88317", "upheld", null), outcomeText: "Upheld.", nextText: b.upNext, followUp: { kind: "coaching_item", id: "ci-1", agentName: "Daniel", text: b.upNext, createdAt: "2026-12-07T10:31:00+08:00" } };
    const r1 = c.ReviewResponse.parse({ ...over, item: item("EV-88302", "overridden", over), calibration: calibration(1, 0), pendingCount: 2, auditId: "aud-5" });
    expect(r1.followUp?.kind).toBe("rubric_proposal");
    expect(r1.calibration.overrides).toBe(145);
    expect(r1.calibration.rubricChangesProposed).toBe(4);
    const r2 = c.ReviewResponse.parse({ ...up, item: item("EV-88317", "upheld", up), calibration: calibration(1, 1), pendingCount: 1, auditId: "aud-6" });
    expect(r2.followUp?.kind).toBe("coaching_item");
    expect(r2.calibration.coachingItems).toBe(39);
  });

  it("uses the existing ReviewOutcome and the strict ReviewSubmission", () => {
    expect(c.ReviewOutcome.parse({ outcome: "overridden" }).outcome).toBe("overridden");
    expect(c.ReviewSubmission.safeParse({ outcome: "overridden" }).success).toBe(false);
    expect(c.ReviewSubmission.safeParse({ outcome: "overridden", reason: "  " }).success).toBe(false);
    expect(c.ReviewSubmission.safeParse({ outcome: "overridden", reason: "Verified by OTP" }).success).toBe(true);
    expect(c.ReviewSubmission.safeParse({ outcome: "upheld" }).success).toBe(true);
  });
});

describe("Metrics shapes (November 2026)", () => {
  const nf = (n: number, d = 0) => n.toLocaleString("en-MY", { minimumFractionDigits: d, maximumFractionDigits: d });

  it("parses coverage", () => {
    const h = sc.metrics.headline as any;
    const cov = c.CoverageMetrics.parse({
      month: sc.metrics.month, monthLabel: "Simulated Month · November 2026", inScope: metrics.evaluations, evaluated: metrics.evaluations, coverage: 1, manualCoverage: 0.05, evaluationsPerMonth: h.evaluationsPerMonth, qaTeam: h.qaTeam,
      heads: [
        { key: "qa_coverage", label: "QA Coverage", value: "5% to 100%", note: "Manual sampling to AI monitoring of every interaction in scope", accent: false },
        { key: "evaluations_per_month", label: "Evaluations per Month", value: "About 80,000", note: "Scale Airis runs at in Daythree operations", accent: false },
        { key: "qa_team", label: "Dedicated QA Team", value: "30 to 5", note: "25 roles redirected; the 5 calibrate AI and coach agents", accent: true },
        { key: "voice_and_digital", label: "Voice and Digital", value: "Post-Call + Live", note: "Calls evaluated after completion; chats monitored in real time", accent: false },
      ],
      disclosure: "Top row: results stated in the APICTA submission. Everything below it is simulated data for this demonstration.",
    });
    expect(cov.heads.filter((x) => x.accent)).toHaveLength(1);
    expect(cov.evaluated).toBe(80412);
  });

  it("parses spend at RM 4,500 and recalculates at RM 6,000", () => {
    expect(c.SpendQuery.parse({})).toEqual({ qaCostPerPersonRm: 4500 });
    expect(c.SpendQuery.parse({ qaCostPerPersonRm: "6000", month: "2026-11" }).qaCostPerPersonRm).toBe(6000);
    expect(c.SpendQuery.safeParse({ qaCostPerPersonRm: 500 }).success).toBe(false);
    const labels: Record<string, [c.SpendLine["key"], string]> = { "Input tokens": ["input_tokens", "Input tokens"], "Output tokens": ["output_tokens", "Output tokens"], "Voice transcription": ["voice_transcription", "Voice transcription"], Infrastructure: ["infrastructure", "Infrastructure"] };
    const lines = (metrics.spend as any[]).map((s) => ({ key: labels[s.item][0], item: s.item, volume: s.volume, volumeValue: null, costRm: s.costRm }));
    const total = lines.reduce((a, l) => a + l.costRm, 0);
    expect(total).toBe(14990);
    const build = (fte: number): c.SpendMetrics => {
      const m = metrics.manualBaseline, evals = metrics.evaluations;
      const manualMonthly = m.qaStaff * fte, airisQa = 5 * fte, airisMonthly = airisQa + total;
      const round2 = (n: number) => Math.round(n * 100) / 100;
      return {
        month: "2026-11", qaCostPerPersonRm: fte, lines, totalAiCostRm: total, evaluations: evals,
        aiUsage: { rows: 4, evaluations: 4, tokensIn: 5910 + 9240 + 7380, tokensOut: 480 + 610 + 420, transcriptionMin: 6, costRm: 0.25 },
        manual: { qaStaff: m.qaStaff, interactionsPerMonth: m.interactionsPerMonth, monthlyCostRm: manualMonthly, costPerEvaluationRm: round2(manualMonthly / m.interactionsPerMonth) },
        withAiris: { qaStaff: 5, evaluations: evals, qaCostRm: airisQa, aiCostRm: total, monthlyCostRm: airisMonthly, costPerEvaluationRm: round2(airisMonthly / evals) },
        qaStaffRedirected: 25,
        saving: { monthlyRm: manualMonthly - airisMonthly, perEvaluationRm: round2(manualMonthly / m.interactionsPerMonth - airisMonthly / evals), percent: 1 - airisMonthly / manualMonthly },
        table: [
          { key: "interactions_evaluated", measure: "Interactions evaluated per month", manual: "About 4,000", withAiris: nf(evals) },
          { key: "monthly_cost", measure: "Monthly cost (QA staff + AI)", manual: `RM ${nf(manualMonthly)}`, withAiris: `RM ${nf(airisMonthly)}` },
          { key: "cost_per_evaluation", measure: "Cost per evaluation", manual: `RM ${nf(manualMonthly / 4000, 2)}`, withAiris: `RM ${nf(airisMonthly / evals, 2)}` },
          { key: "qa_staff_redirected", measure: "QA staff redirected to other roles", manual: "—", withAiris: "25" },
        ],
        totalRow: { label: "Total AI Cost", volume: `${nf(evals)} evaluations`, cost: nf(total) },
        footnote: "Manual baseline: 30 QA staff reviewing about 4,000 interactions a month. With Airis: 5 QA staff plus the AI cost on the left.",
      };
    };
    const at4500 = c.SpendMetrics.parse(build(4500));
    expect(at4500.withAiris.monthlyCostRm).toBe(37490);
    expect(at4500.withAiris.costPerEvaluationRm).toBe(0.47);
    expect(at4500.manual.costPerEvaluationRm).toBe(33.75);
    expect(at4500.totalRow.cost).toBe("14,990");
    const at6000 = c.SpendMetrics.parse(build(6000));
    expect(at6000.withAiris.costPerEvaluationRm).toBeGreaterThan(at4500.withAiris.costPerEvaluationRm);
    expect(at6000.saving.monthlyRm).toBeGreaterThan(at4500.saving.monthlyRm);
  });

  it("parses routing with counts summing to 80,412 and the distillation comparison", () => {
    const labels = { distilled_only: "Distilled model only", reference_model: "Escalated to reference model", human_reviewer: "Escalated to human reviewer" } as const;
    const tips = { distilled_only: "Confidence at or above 0.80 on first pass", reference_model: "Below 0.80 on the distilled model", human_reviewer: "Still below 0.80 on the reference model" } as const;
    const total = (metrics.routing as any[]).reduce((a, r) => a + r.count, 0);
    const routes = (metrics.routing as any[]).map((r) => {
      const share = r.count / total;
      return { route: r.route, label: labels[r.route as keyof typeof labels], count: r.count, share, shareLabel: `${nf(share * 100, 1)}%`, tooltip: tips[r.route as keyof typeof tips], valueLabel: `${nf(r.count)} · ${nf(share * 100, 1)}%` };
    });
    const d = metrics.distillation;
    const parsed = c.RoutingMetrics.parse({
      month: "2026-11", total, threshold: metrics.confidenceThreshold, routes,
      distillation: { casesCompared: d.casesCompared, distilled: { agreement: d.distilledAgreement, costPerEvaluationRm: d.distilledCostRm, shareOfEvaluations: routes[0].share }, reference: { agreement: d.referenceAgreement, costPerEvaluationRm: d.referenceCostRm, shareOfEvaluations: routes[1].share } },
      distillationTable: [
        { measure: "Agreement with human reviewer", distilled: "91.2%", reference: "94.6%" },
        { measure: "Cost per evaluation", distilled: "RM 0.04", reference: "RM 0.10" },
        { measure: "Share of evaluations handled", distilled: "91.5%", reference: "6.4%" },
      ],
      footnote: "Below the 0.80 confidence threshold a result goes to the reference model, then to a human reviewer if still below.",
    });
    expect(parsed.total).toBe(80412);
    expect(parsed.routes.map((r) => r.shareLabel)).toEqual(["91.5%", "6.4%", "2.0%"]);
  });

  it("parses the three improvements", () => {
    const rows = (metrics.improvements as any[]).map((i, n) => ({
      id: `imp-${n + 1}`, fix: i.fix, fromEvaluationId: i.from, measure: i.measure, before: i.before, after: i.after, status: i.status,
      statusLabel: i.status === "verified" ? "Verified" : "Measuring", tone: i.status === "verified" ? "positive" : "mixed",
    }));
    const parsed = c.ImprovementsMetrics.parse({ month: "2026-11", improvements: rows, footnote: "A gain counts in ROI only after its 30-day measurement window shows the change." });
    expect(parsed.improvements.map((i) => i.fromEvaluationId)).toEqual(["EV-88140", "EV-88067", "EV-88213"]);
    expect(parsed.improvements[2].after).toBe("Day 12 of 30");
  });
});

describe("Events", () => {
  it("parses the new event members", () => {
    const events: unknown[] = [
      { type: "survey.held", surveyId: "S-2044", ticketId: "DEMO-103655", reason: "Held. The case is open." },
      { type: "survey.mailbox_read", read: 1, insights: 1, evaluations: 0 },
      { type: "insight.created", surveyId: "S-2041", score: 5, sentiment: "Positive", evaluationId: null },
      { type: "evaluation.approved", evaluationId: "EV-88213", approver: "chiew", auditId: "aud-4" },
    ];
    for (const e of events) expect(c.Event.safeParse(e).success).toBe(true);
    expect(c.Event.safeParse({ type: "insight.created", surveyId: "S-1", score: 9, sentiment: "Positive", evaluationId: null }).success).toBe(false);
  });

  it("still parses the existing events unchanged", () => {
    const events: unknown[] = [
      { type: "survey.sent", surveyId: "S-2041", ticketId: "DEMO-104233" },
      { type: "survey.replied", surveyId: "S-2041", score: 5 },
      { type: "evaluation.created", evaluationId: "EV-88213", route: "reference_model" },
      { type: "review.completed", reviewId: "rev-1", outcome: "overridden" },
      { type: "chat.closed", chatId: "c1", reason: "resolved" },
      { type: "airis.verified", chatId: "c1", passed: 3, of: 3 },
    ];
    for (const e of events) expect(c.Event.safeParse(e).success).toBe(true);
    expect(c.Event.safeParse({ type: "survey.replied", surveyId: "S-1" }).success).toBe(false);
    expect(c.Event.safeParse({ type: "nope" }).success).toBe(false);
  });
});

describe("Existing schemas are unchanged in behaviour", () => {
  it("keeps the enums and requests", () => {
    expect(c.EvaluationRoute.options).toEqual(["distilled_only", "reference_model", "human_reviewer"]);
    expect(c.Risk.options).toEqual(["low", "high"]);
    expect(c.CaseAction.options).toEqual(["new", "reopen", "follow_up"]);
    expect(c.DemoSignIn.parse({ mode: "simulator" }).mode).toBe("simulator");
    expect(c.ReviewOutcome.safeParse({ outcome: "upheld" }).success).toBe(true);
    expect(c.ReviewOutcome.safeParse({ outcome: "maybe" }).success).toBe(false);
    expect(c.RevealField.safeParse({ field: "nric" }).success).toBe(true);
    expect(c.SendMessage.safeParse({ text: "" }).success).toBe(false);
    expect(c.CloseChat.shape.reason.options).toEqual(["resolved", "pending_technician", "pending_delivery", "abuse_policy", "no_response"]);
    expect(c.API_VERSION).toBe("v1");
  });

  it("keeps the responses", () => {
    expect(c.RevealResponse.safeParse({ field: "nric", value: "870412-18-5203", ttlSeconds: 3, auditId: "a" }).success).toBe(true);
    expect(c.RevealResponse.safeParse({ field: "nric", value: "x", ttlSeconds: 5, auditId: "a" }).success).toBe(false);
    expect(c.CloseChatResponse.safeParse({ chatId: "c", caseAction: "new", ticketId: "T", linkedTicket: null, incidentId: null, survey: { status: "sent", surveyId: "S-1", reason: null }, assignedChatIds: [] }).success).toBe(true);
    expect(c.AiCall.safeParse({ provider: "mock", model: "m", confidence: 0.9, tokensIn: 1, tokensOut: 1, costRm: 0, route: "distilled_only" }).success).toBe(true);
    expect(c.DisplaySettings.parse({ blinkEnabled: true })).toEqual({ blinkEnabled: true, apiActivityVisible: false, turnArrowsAnimated: true, nextStepCheck: true });
    expect(c.DisplaySettingsUpdate.parse({ turnArrowsAnimated: false })).toEqual({ turnArrowsAnimated: false });
  });
});

describe("Articulator AI contracts (docs/articulator.md section 3)", () => {
  it("defaults the new fields, so older shapes still parse", () => {
    const msg = c.ChatMessage.parse({ id: "m", sender: "agent", text: "t", tag: null, sentAt: "x" });
    expect(msg).toMatchObject({ readerVerdict: null, articulatorHint: null });
    expect(c.CheckDraftResponse.parse({ chatId: "C", text: "t", check: { result: "passed" } }).articulator).toBeNull();
    expect(c.SendMessage.parse({ text: "t" }).articulated).toBeUndefined();
  });

  it("accepts the five send styles and refuses another", () => {
    for (const style of ["simpler", "warmer", "shorter", "bm", "explain"]) expect(c.SendMessage.safeParse({ text: "t", articulated: { style } }).success).toBe(true);
    expect(c.SendMessage.safeParse({ text: "t", articulated: { style: "formal" } }).success).toBe(false);
    expect(c.ArticulatorKeep.safeParse({ draftHash: "" }).success).toBe(false);
  });

  it("takes the confused turn and refuses an unknown action", () => {
    expect(c.SimulatorArticulatorTurn.parse({ action: "confused", text: "huh" })).toEqual({ action: "confused", text: "huh" });
    expect(c.SimulatorArticulatorTurn.safeParse({ action: "confused" }).success).toBe(false);
    expect(c.SimulatorArticulatorTurn.parse({ action: "none" })).toEqual({ action: "none" });
  });

  it("holds the reader card shape", () => {
    const ok = { name: "Mei Ling", words: { level: "everyday", label: "Everyday", advice: "No tech terms", lowered: null }, length: { label: "Short", advice: "One step at a time" }, mood: null, language: "English", fromMessages: 3, understood: { yes: 0, of: 0 } };
    expect(c.ReaderProfile.safeParse(ok).success).toBe(true);
    expect(c.ReaderProfile.safeParse({ ...ok, words: { ...ok.words, level: "expert" } }).success).toBe(false);
  });
});

describe("channel accounts and the common inbound message", () => {
  const wa = { id: "wa-main", type: "whatsapp", label: "Main Number", enabled: true, queue: "care", provider: "ada", address: "60100000001" };
  it("accepts a valid WhatsApp, email and web form account", () => {
    expect(c.ChannelAccount.safeParse(wa).success).toBe(true);
    expect(c.ChannelAccount.safeParse({ id: "mail-care", type: "email", label: "Care Mailbox", enabled: true, queue: "care", address: "care@example.test", mailbox: { imapHost: "imap.example.test", imapPort: 993, smtpHost: "smtp.example.test", smtpPort: 587 } }).success).toBe(true);
    expect(c.ChannelAccount.safeParse({ id: "form-claims", type: "web_form", label: "Claims Form", enabled: true, queue: "claims", fields: [{ key: "policy_no", label: "Policy Number", required: true, kind: "text" }], replyChannels: ["whatsapp", "email"] }).success).toBe(true);
  });
  it("refuses an account missing what its type needs", () => {
    expect(c.ChannelAccount.safeParse({ ...wa, provider: undefined }).success).toBe(false);
    expect(c.ChannelAccount.safeParse({ ...wa, type: "email", provider: undefined, address: "care@example.test" }).success).toBe(false);
    expect(c.ChannelAccount.safeParse({ id: "form-x", type: "web_form", label: "X", enabled: true, queue: "care" }).success).toBe(false);
    const form = { id: "form-y", type: "web_form", label: "Y", enabled: true, queue: "care", fields: [{ key: "q", label: "Question", required: true, kind: "text" }] };
    expect(c.ChannelAccount.safeParse(form).success).toBe(false);
    expect(c.ChannelAccount.safeParse({ ...form, replyChannels: [] }).success).toBe(false);
  });
  it("makes a web form customer choose how to be reached back", () => {
    const base = { accountId: "form-claims", answers: { policy_no: "P1" }, replyChannel: "whatsapp", replyAddress: "+60 10-000 0123", notifyVia: [{ channel: "whatsapp", address: "+60 10-000 0123" }], consentToContact: true };
    expect(c.WebFormSubmission.safeParse(base).success).toBe(true);
    expect(c.WebFormSubmission.safeParse({ ...base, replyChannel: "email", replyAddress: "a@example.test" }).success).toBe(true);
    expect(c.WebFormSubmission.safeParse({ ...base, replyChannel: undefined }).success).toBe(false);
    expect(c.WebFormSubmission.safeParse({ ...base, replyChannel: "Not A Channel" }).success).toBe(false);
    // A connector added later (LINE, KakaoTalk) works without a contract change; the API checks it is registered and offered.
    expect(c.WebFormSubmission.safeParse({ ...base, replyChannel: "line", replyAddress: "u1234abcd" }).success).toBe(true);
    expect(c.WebFormSubmission.safeParse({ ...base, replyChannel: "kakaotalk", replyAddress: "x" }).success).toBe(false);
    expect(c.ChannelAccount.safeParse({ id: "form-z", type: "web_form", label: "Z", enabled: true, queue: "care", fields: [{ key: "q", label: "Question", required: true, kind: "text" }], replyChannels: ["whatsapp", "line", "kakaotalk"] }).success).toBe(true);
    expect(c.WebFormSubmission.safeParse({ ...base, replyChannel: "email" }).success).toBe(false);
    expect(c.WebFormSubmission.safeParse({ ...base, replyAddress: "not a number" }).success).toBe(false);
    expect(c.WebFormSubmission.safeParse({ ...base, consentToContact: false }).success).toBe(false);
  });
  it("asks how the customer wants to be notified, separately from the reply channel", () => {
    const base = { accountId: "form-claims", answers: {}, replyChannel: "whatsapp", replyAddress: "+60 10-000 0123", consentToContact: true };
    const ok = { ...base, notifyVia: [{ channel: "email", address: "a@example.test" }, { channel: "line", address: "u1234abcd" }] };
    expect(c.WebFormSubmission.safeParse(ok).success).toBe(true);
    expect(c.WebFormSubmission.safeParse({ ...base }).success).toBe(false);
    expect(c.WebFormSubmission.safeParse({ ...base, notifyVia: [] }).success).toBe(false);
    expect(c.WebFormSubmission.safeParse({ ...base, notifyVia: [{ channel: "sms", address: "+60 10-000 0123" }, { channel: "whatsapp", address: "+60 10-000 0123" }] }).success).toBe(true);
    expect(c.WebFormSubmission.safeParse({ ...base, notifyVia: [{ channel: "voice_call", address: "+60 10-000 0123" }] }).success).toBe(false);
    expect(c.WebFormSubmission.safeParse({ ...base, notifyVia: [{ channel: "email", address: "nope" }] }).success).toBe(false);
    expect(c.WebFormSubmission.safeParse({ ...base, notifyVia: Array(5).fill({ channel: "sms", address: "+60 10-000 0123" }) }).success).toBe(false);
    expect(c.ChannelAccount.safeParse({ id: "form-n", type: "web_form", label: "N", enabled: true, queue: "care", fields: [{ key: "q", label: "Question", required: true, kind: "text" }], replyChannels: ["whatsapp"], notifyChannels: ["email", "sms"] }).success).toBe(true);
  });
  it("has no place for a secret on an account", () => {
    const parsed = c.ChannelAccount.parse({ ...wa, token: "should-not-survive" });
    expect(parsed).not.toHaveProperty("token");
  });
  it("accepts an inbound message from a sender the system has never seen", () => {
    const m = c.InboundMessage.parse({ accountId: "wa-main", channel: "whatsapp", externalId: "wamid.1", receivedAt: "2026-12-11T01:00:00.000Z", sender: { address: "60100000999" }, text: "Hello" });
    expect(m.sender.name).toBeUndefined();
  });
});

describe("verification match rules", () => {
  const base = { caseSensitive: false, symbols: "ignore", spaces: "ignore", accents: "ignore" };
  it("accepts a full match and a first or last match with a count", () => {
    expect(c.VerificationMatch.safeParse({ ...base, mode: "full" }).success).toBe(true);
    expect(c.VerificationMatch.safeParse({ ...base, mode: "last", count: 4 }).success).toBe(true);
    expect(c.VerificationMatch.safeParse({ ...base, mode: "first", count: 6, caseSensitive: true, symbols: "require" }).success).toBe(true);
  });
  it("needs a count for first and last, and none for full", () => {
    expect(c.VerificationMatch.safeParse({ ...base, mode: "last" }).success).toBe(false);
    expect(c.VerificationMatch.safeParse({ ...base, mode: "first", count: 0 }).success).toBe(false);
    expect(c.VerificationMatch.safeParse({ ...base, mode: "full", count: 4 }).success).toBe(false);
  });
  it("lists the places a reference value can come from", () => {
    expect(c.VerificationSource.options).toEqual(["api", "rpa", "agent"]);
  });
});

describe("attachment processing policy", () => {
  const base = { tasks: ["malware_scan", "extract_fields"], piiAlwaysLocal: true, maxBytes: 10_000_000, allowedMimes: ["application/pdf", "image/jpeg"] };
  it("accepts local only, local first with a fallback, and external only", () => {
    expect(c.AttachmentPolicy.safeParse({ ...base, route: "local_only", localEndpointRef: "farm-ollama" }).success).toBe(true);
    expect(c.AttachmentPolicy.safeParse({ ...base, route: "local_first", localEndpointRef: "farm-ollama", fallbackToExternal: true, externalProviderRef: "anthropic" }).success).toBe(true);
    expect(c.AttachmentPolicy.safeParse({ ...base, route: "external_only", externalProviderRef: "anthropic" }).success).toBe(true);
  });
  it("refuses a route that is missing what it needs", () => {
    expect(c.AttachmentPolicy.safeParse({ ...base, route: "local_only" }).success).toBe(false);
    expect(c.AttachmentPolicy.safeParse({ ...base, route: "external_only" }).success).toBe(false);
    expect(c.AttachmentPolicy.safeParse({ ...base, route: "local_first", localEndpointRef: "farm-ollama", fallbackToExternal: true }).success).toBe(false);
  });
  it("keeps a local-only route local", () => {
    expect(c.AttachmentPolicy.safeParse({ ...base, route: "local_only", localEndpointRef: "farm-ollama", externalProviderRef: "anthropic" }).success).toBe(false);
  });
  it("records which route handled an attachment", () => {
    expect(c.AttachmentResult.safeParse({ attachmentId: "a1", task: "extract_fields", routeUsed: "local", status: "done", output: { name: "A" }, confidence: 0.9, piiFound: true }).success).toBe(true);
    expect(c.AttachmentResult.safeParse({ attachmentId: "a1", task: "extract_fields", routeUsed: "cloud", status: "done", output: {}, confidence: null, piiFound: false }).success).toBe(false);
  });
});

describe("data warden node", () => {
  const nric = { id: "nric", label: "NRIC", builtIn: "nric", token: "NRIC" };
  const cfg = { rules: [{ when: { contentKind: ["image", "file"] }, send: "local" }], defaultRoute: "external", masking: { mandatory: true, patterns: [nric] }, onUnmaskable: "force_local" };
  it("accepts a warden that sends files local and masks text", () => {
    expect(c.DataWardenConfig.safeParse(cfg).success).toBe(true);
    expect(c.DataWardenConfig.safeParse({ ...cfg, masking: { mandatory: true, patterns: [nric, { id: "policy", label: "Policy No", regex: "POL-\\d{6}", token: "POLICY" }], guidancePrompt: "Also mask any claim reference." } }).success).toBe(true);
  });
  it("needs something to mask when masking is mandatory", () => {
    expect(c.DataWardenConfig.safeParse({ ...cfg, masking: { mandatory: true, patterns: [] } }).success).toBe(false);
    expect(c.DataWardenConfig.safeParse({ ...cfg, masking: { mandatory: false, patterns: [] } }).success).toBe(true);
  });
  it("makes the client confirm before unmasked content may go external", () => {
    expect(c.DataWardenConfig.safeParse({ ...cfg, onUnmaskable: "warn_and_allow" }).success).toBe(false);
    expect(c.DataWardenConfig.safeParse({ ...cfg, onUnmaskable: "warn_and_allow", acknowledgeRisk: true }).success).toBe(true);
  });
  it("refuses a bad pattern, and a pattern that is both built in and custom", () => {
    expect(c.MaskingPattern.safeParse({ id: "x1", label: "X", regex: "([", token: "X1" }).success).toBe(false);
    expect(c.MaskingPattern.safeParse({ id: "x1", label: "X", builtIn: "email", regex: "a+", token: "X1" }).success).toBe(false);
    expect(c.MaskingPattern.safeParse({ id: "x1", label: "X", token: "X1" }).success).toBe(false);
  });
  it("records a decision with a warning and no masked values", () => {
    const d = { route: "external", contentKind: "image", masked: false, maskedCounts: {}, warnings: [{ code: "unmaskable_to_external", message: "An image cannot be masked and is going to an external provider." }], reason: "Client allows it" };
    expect(c.DataWardenDecision.safeParse(d).success).toBe(true);
    expect(c.DataWardenDecision.safeParse({ ...d, warnings: [{ code: "other", message: "x" }] }).success).toBe(false);
  });
});
