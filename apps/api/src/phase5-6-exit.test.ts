import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { AirisPanel, ChatActionResponse, CloseChatResponse, EvaluationDetail, MailboxReadResponse, ReviewQueue, ReviewResponse, SendMessageResponse, SpendMetrics, SurveyInsightsView, SurveyItem } from "@dairis/contracts";
import { schema } from "@dairis/db";
import { customerEmail, sendMail } from "@dairis/mail";
import { SIMULATOR_KEY_HEADER } from "./auth/simulatorKey.js";
import { createSimulator } from "../../simulator/src/simulator.js";
import { startFakeMailpit, type FakeMailpit } from "../../../tests/support/fake-mailpit.js";
import { makeTestApp, TEST_SIMULATOR_KEY } from "./testing.js";
import type { App } from "./app.js";

/**
 * PHASE 5 AND 6 EXIT CHECKS, end to end on a real port: the API, the chat simulator, and a fake Mailpit (SMTP plus REST).
 * The test plays the agent and the QA reviewer only. Customers, and Nadia's survey reply, are the simulator.
 */
const FROM = "caira-survey@kirana.demo";
let mailpit: FakeMailpit;
let app: App;
let base: string;
let sim: ReturnType<typeof createSimulator>;

beforeAll(async () => {
  mailpit = await startFakeMailpit();
  app = await makeTestApp({ AIRIS_AUTO_DELAY_MS: 40, SMTP_HOST: "127.0.0.1", SMTP_PORT: mailpit.smtpPort, MAILPIT_API: mailpit.apiUrl, SURVEY_FROM: FROM });
  await app.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
  sim = createSimulator({
    apiUrl: base,
    key: () => TEST_SIMULATOR_KEY,
    timings: { arrivalMs: 120, replyMinMs: 10, replyMaxMs: 25, gapMs: 5, reconnectMs: 50, surveyReplyMs: 200 },
    mail: { smtpHost: "127.0.0.1", smtpPort: mailpit.smtpPort, mailpitApi: mailpit.apiUrl, surveyFrom: FROM },
  });
  await sim.start();
});
afterAll(async () => {
  sim.stop();
  await app.close();
  await mailpit.stop();
});

/** The presenter (Chiew, signed in) and the simulator share the demo laptop: each call carries Chiew's session and the simulator's key. */
const call = (path: string, init?: RequestInit) => fetch(base + path, { ...init, headers: { "content-type": "application/json", authorization: `Bearer ${app.ctx.sessions.create("chiew", "simulator").token}`, [SIMULATOR_KEY_HEADER]: TEST_SIMULATOR_KEY } });
const postJson = (path: string, body: unknown) => call(path, { method: "POST", body: JSON.stringify(body) });
const getJson = async (path: string) => (await call(path)).json();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const panelOf = async (id: string) => {
  const r = await call(`/v1/chats/${id}/airis`);
  return r.ok ? AirisPanel.parse(await r.json()) : null;
};

/** What the web app does for the agent: read the panel, then call the API that matches the Next Agent Action. */
async function agentTurn(id: string) {
  const p = await panelOf(id);
  if (!p || p.closed) return "done";
  if (!p.nextAgentAction) return "wait";
  switch (p.nextAgentAction) {
    case "Verify Identity":
      ChatActionResponse.parse(await (await postJson(`/v1/chats/${id}/actions`, { type: "verify_identity" })).json());
      break;
    case "Use Suggested Reply":
      SendMessageResponse.parse(await (await postJson(`/v1/chats/${id}/messages`, { text: p.suggestedReply })).json());
      break;
    case "Send":
      SendMessageResponse.parse(await (await postJson(`/v1/chats/${id}/messages`, { text: p.agentDraft })).json());
      break;
    case "Use Rewrite":
      SendMessageResponse.parse(await (await postJson(`/v1/chats/${id}/messages`, { text: p.agentDraft, useRewrite: true })).json());
      break;
    case "Close Chat":
      CloseChatResponse.parse(await (await postJson(`/v1/chats/${id}/close`, { reason: p.suggestedCloseReason })).json());
      break;
    default:
      throw new Error(`Unknown action ${p.nextAgentAction}`);
  }
  return "acted";
}

async function drive(id: string) {
  const deadline = Date.now() + 15000;
  for (;;) {
    if (Date.now() > deadline) throw new Error(`${id} did not finish: ${JSON.stringify(await panelOf(id))}`);
    const r = await agentTurn(id).catch((e) => (String(e).includes("409") ? "wait" : Promise.reject(e)));
    if (r === "done") return;
    await sleep(r === "acted" ? 5 : 15);
  }
}

const audit = (action: string) => app.ctx.db.select().from(schema.auditEvents).where(eq(schema.auditEvents.action, action)).all();
const surveysView = async () => SurveyInsightsView.parse(await getJson("/v1/surveys"));
const readMailbox = async () => MailboxReadResponse.parse(await (await postJson("/v1/surveys/mailbox/read", {})).json());

describe("Phase 5 exit check: surveys through Mailpit, replies read back, evaluation with its route", () => {
  it("Nadia's survey email is in Mailpit and the simulator's reply is read back as an insight; Mei Ling and Jason are held; a low score starts an evaluation", async () => {
    expect((await postJson("/v1/auth/demo", { mode: "simulator" })).status).toBe(200);
    expect((await postJson("/v1/agents/chiew/status", { status: "available" })).status).toBe(200);
    const started = Date.now();
    while ((await getJson("/v1/chats")).chats.length < 4 && Date.now() - started < 5000) await sleep(20);

    await Promise.all(["C-1001", "C-1002", "C-1003"].map(drive));
    await app.ctx.engine.settled();

    // Nadia was resolved: the survey email is visible in Mailpit, addressed to her synthetic address, from the survey address
    const email = await mailpit.waitFor((m) => m.Subject === "How did we do? (Case DEMO-104233)");
    expect(email.From.Address).toBe(FROM);
    expect(email.To[0].Address).toBe(customerEmail("Nadia A."));
    expect(email.To[0].Address).toBe("nadia.a@customers.kirana.demo");
    expect(email.Text).toContain("Hi Nadia, your case is now closed.");

    // Mei Ling (reopened, technician booked) and Jason (abuse close) are held, with no email
    let view = await surveysView();
    const byId = Object.fromEntries(view.items.map((i) => [i.id, i]));
    expect(byId["S-2041"]).toMatchObject({ status: "sent", statusLabel: "Sent · Awaiting Reply", reply: null });
    expect(byId["S-2044"]).toMatchObject({ status: "held", statusLabel: "Held · Case Open", email: null, customerName: "Mei Ling T." });
    expect(byId["S-2044"].heldReason).toContain("technician confirms the fix");
    expect(byId["S-2045"]).toMatchObject({ status: "held", email: null, customerName: "Jason L." });
    expect(mailpit.messages.filter((m) => /DEMO-103655|DEMO-103402/.test(m.Subject))).toEqual([]);
    expect(view.tiles.map((t) => t.value)).toEqual(["5 sent · 2 held", "4 of 5", "3 of 4 replies", "1 to model · 1 to human"]);

    // the simulator answers by email after its short delay; the reply waits unread in the mailbox
    const replyMail = await mailpit.waitFor((m) => m.To.some((t) => t.Address === FROM));
    expect(replyMail).toMatchObject({ Subject: "Re: How did we do? (Case DEMO-104233)", From: { Address: "nadia.a@customers.kirana.demo" }, Text: "5. Quick and clear. I liked that the price was explained before I agreed." });
    view = await surveysView();
    expect(view.mailbox.unread).toBe(1);
    expect(view.tiles[1].note).toBe("One reply waiting in the mailbox");

    // Read Mailbox: the reply is matched by case id, an insight is created, no evaluation (score 5)
    const read = await readMailbox();
    expect(read.mailbox).toEqual({ unreadBefore: 1, unreadAfter: 0 });
    expect(read.replies).toHaveLength(1);
    expect(read.replies[0]).toMatchObject({ surveyId: "S-2041", ticketId: "DEMO-104233", customerName: "Nadia A.", score: 5 });
    expect(read.insights[0]).toMatchObject({ score: 5, sentiment: "Positive", themes: ["Clear pricing", "Fast resolution"], effort: { level: "low", text: "Low: one contact, one channel" }, tone: "positive" });
    expect(read.evaluationsStarted).toEqual([]);
    const nadia = SurveyItem.parse(await getJson("/v1/surveys/S-2041"));
    expect(nadia).toMatchObject({ status: "replied", statusLabel: "Replied · Score 5", evaluationTriggered: false, action: "No recovery needed. Saved as a good-practice example for coaching." });
    expect(nadia.caseLink).toMatchObject({ ticketId: "DEMO-104233", chatId: "C-1001", ticketStatus: "resolved" });
    expect((await readMailbox()).replies).toEqual([]);

    // The technician confirms the fix: Mei Ling's held survey is sent, her reply scores 1 and starts an evaluation
    app.ctx.db.update(schema.tickets).set({ status: "resolved" }).where(eq(schema.tickets.id, "DEMO-103655")).run();
    const sent = await postJson("/v1/surveys", { ticketId: "DEMO-103655" });
    expect(sent.status).toBe(201);
    expect(await sent.json()).toMatchObject({ surveyId: "S-2044", status: "sent" });
    await mailpit.waitFor((m) => m.Subject === "How did we do? (Case DEMO-103655)");
    await sendMail({ host: "127.0.0.1", port: mailpit.smtpPort }, { from: customerEmail("Mei Ling T."), to: FROM, subject: "Re: How did we do? (Case DEMO-103655)", text: "1. It is NOT fixed. Still dropping every night and nobody answered my email." });
    const low = await readMailbox();
    expect(low.replies[0]).toMatchObject({ surveyId: "S-2044", score: 1 });
    expect(low.evaluationsStarted).toHaveLength(1);
    const ev = EvaluationDetail.parse(await getJson(`/v1/evaluations/${low.evaluationsStarted[0].evaluationId}`));
    expect(ev).toMatchObject({ surveyId: "S-2044", ticketId: "DEMO-103655", route: "reference_model", routeLabel: "Escalated to Reference Model" });
    expect(ev.stages.map((s) => s.outcome)).toEqual(["below_threshold", "accepted", "not_reached"]);
    expect(ev.evidenceLines.length).toBeGreaterThan(0);
    expect(ev.rubricVersion).toBe("QA-Digital v3.2");
    expect(ev.modelVersions).toEqual(["airis-distilled v1.4", "airis-reference v2.1"]);
    const after = await surveysView();
    expect(after.items.find((i) => i.id === "S-2044")?.evaluation?.id).toBe(ev.id);
    expect(after.items.find((i) => i.id === "S-2045")?.status).toBe("held");

    // every changing step left an audit row
    for (const action of ["survey.sent", "survey.held", "survey.reply_read", "insight.created", "survey.mailbox_read", "evaluation.created"]) expect(audit(action).length, action).toBeGreaterThan(0);
    expect(audit("survey.held")).toHaveLength(2);
    // the survey email, reply, and nothing personal in the audit payloads
    expect(JSON.stringify(app.ctx.db.select().from(schema.auditEvents).all())).not.toMatch(/\d{6}-\d{2}-\d{4}/);
  }, 40000);
});

describe("Phase 6 exit check: evidence and approval, calibration, spend, voice evaluation", () => {
  it("Farid's evaluation shows evidence, versions and the human reviewer route; Mei Ling's goodwill credit is blocked until approved", async () => {
    const farid = EvaluationDetail.parse(await getJson("/v1/evaluations/EV-88140"));
    expect(farid).toMatchObject({ route: "human_reviewer", rubricVersion: "QA-Digital v3.2", modelVersion: "airis-distilled v1.4, then airis-reference v2.1", customerName: "Farid H." });
    expect(farid.evidenceLines.length).toBe(3);

    const goodwill = EvaluationDetail.parse(await getJson("/v1/evaluations/EV-88213"));
    expect(goodwill.approval).toMatchObject({ blocked: true, status: "pending" });
    const { token } = (await (await postJson("/v1/auth/demo", { mode: "simulator" })).json()) as { token: string };
    const res = await fetch(`${base}/v1/evaluations/EV-88213/recommendation/approve`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: "{}" });
    expect(res.status).toBe(200);
    const done = await res.json();
    expect(done).toMatchObject({ approver: "chiew", approval: { blocked: false, label: "Approved by Chiew · Logged" } });
    const row = audit("evaluation.recommendation_approved").find((a) => a.target === "EV-88213")!;
    expect(row.actor).toBe("chiew");
    expect(JSON.parse(row.payload!).approvedAt).toBe(done.approvedAt);
  });

  it("overriding EV-88302 changes the calibration counts and adds an audit row; upholding EV-88317 creates a coaching item", async () => {
    const before = ReviewQueue.parse(await getJson("/v1/reviews?status=pending"));
    expect(before.reviews.map((r) => r.id)).toEqual(["EV-88302", "EV-88317", "EV-88329"]);
    const auditBefore = app.ctx.db.select().from(schema.auditEvents).all().length;

    const over = ReviewResponse.parse(await (await postJson("/v1/reviews/EV-88302", { outcome: "overridden", reason: before.reviews[0].suggestedOverride.reason })).json());
    expect(over.calibration.overrides).toBe(before.calibration.overrides + 1);
    expect(over.calibration.reviewedCases).toBe(before.calibration.reviewedCases + 1);
    expect(over.calibration.rubricChangesProposed).toBe(before.calibration.rubricChangesProposed + 1);
    expect(over.followUp?.kind).toBe("rubric_proposal");
    expect(app.ctx.db.select().from(schema.auditEvents).all().length).toBeGreaterThan(auditBefore);
    expect(audit("review.overridden").find((a) => a.target === "EV-88302")).toBeTruthy();

    const up = ReviewResponse.parse(await (await postJson("/v1/reviews/EV-88317", { outcome: "upheld" })).json());
    expect(up.followUp).toMatchObject({ kind: "coaching_item", agentName: "Daniel" });
    expect(up.calibration.coachingItems).toBe(before.calibration.coachingItems + 1);
    expect(up.pendingCount).toBe(1);
    expect(ReviewQueue.parse(await getJson("/v1/reviews")).calibration).toMatchObject({ overrides: 145, coachingItems: 39, reviewedCases: 1642 });
  });

  it("changing QA cost per person changes cost per evaluation from the ai_usage totals; a live mock call raises spend", async () => {
    const at = async (q: number) => SpendMetrics.parse(await getJson(`/v1/metrics/spend?qaCostPerPersonRm=${q}`));
    const a = await at(4500);
    const b = await at(12000);
    expect(b.withAiris.costPerEvaluationRm).toBeGreaterThan(a.withAiris.costPerEvaluationRm);
    expect(a.totalAiCostRm).toBeCloseTo(b.totalAiCostRm, 6);
    // the chats and the evaluation above already made live calls: AI cost is the 14,990 baseline plus those
    expect(a.totalAiCostRm).toBeGreaterThan(14990);
    expect(a.aiUsage.rows).toBeGreaterThan(0);
    const total = app.ctx.sqlite!.prepare("SELECT SUM(cost_rm) AS c FROM ai_usage WHERE id NOT LIKE 'use-EV-%' AND id NOT LIKE 'use-wa-%'").get() as { c: number };
    expect(a.totalAiCostRm).toBeCloseTo(total.c, 4);
    const before = a.totalAiCostRm;
    await app.ctx.ai.run("emotion", { scenarioId: "jason-sim-abuse", step: 1 }, (await import("./ai/types.js")).EmotionOut, { chatId: "C-1003" });
    expect((await at(4500)).totalAiCostRm).toBeGreaterThan(before);
  });

  it("the voice evaluation EV-88067 scores 83 of 100 and every criterion's evidence resolves to transcript lines", async () => {
    const e = EvaluationDetail.parse(await getJson("/v1/evaluations/EV-88067"));
    expect(e.voice).toMatchObject({ score: 83, maxScore: 100 });
    const ids = new Set(e.voice!.transcript.map((l) => l.id));
    expect(e.voice!.criteria.every((c) => c.evidenceLines.length > 0 && c.evidenceLines.every((l) => ids.has(l)))).toBe(true);
  });
});
