import { describe, expect, it } from "vitest";
import { EMOTIONS, StruggleAssessment } from "@dairis/contracts";
import { loadScenarios } from "@dairis/scenarios";
import { causeOf, clockDuration, evaluateStruggle, levelOf, noStruggle, risingFrustration, toAssessment, type StruggleFacts } from "./struggle.js";
import { questionsIn } from "./snapshot.js";

/** Struggle detection (docs/agent-activity.md section 5). Pure: facts in, level, cause and signals out. */
const cfg = loadScenarios().agentActivity.struggle;
const calm: StruggleFacts = {
  returnsWithoutReply: 0,
  inactiveFocusSec: 0,
  composeSec: 0,
  blockedDrafts: 0,
  waitLevel: null,
  agentWaitSec: 0,
  mood: "Neutral",
  inquiries: 1,
  reopened: false,
  customerMessages: 2,
  internalWaitSec: null,
  recentSwitches: 0,
  slotsFullAllWaiting: false,
  verificationOpen: false,
  heldReply: false,
  focusSec: 0,
  focusNorm: { basis: "baseline", referenceSec: 600, comparables: 0, category: "general" },
  unansweredQuestions: 0,
  oldestQuestionSec: 0,
  qualityFlags: 0,
  articulations: 0,
  moods: [],
};
const run = (f: Partial<StruggleFacts>) => evaluateStruggle({ ...calm, ...f }, cfg);
const codes = (f: Partial<StruggleFacts>) => run(f).signals.map((s) => s.code);

/** Facts that fire each signal (the agent waits on is "ok" unless the signal needs more). */
const FIRE: Record<string, Partial<StruggleFacts>> = {
  returns_without_reply: { returnsWithoutReply: 3, waitLevel: "ok" },
  long_inactive_focus: { inactiveFocusSec: 120, waitLevel: "ok" },
  long_compose: { composeSec: 180 },
  blocked_drafts: { blockedDrafts: 2 },
  critical_wait: { waitLevel: "critical", agentWaitSec: 300 },
  negative_mood: { mood: "Angry" },
  complex_case: { inquiries: 2 },
  internal_dependency: { internalWaitSec: 300 },
  juggling: { recentSwitches: 8 },
  // Rule version 2 (docs/behavioral-intelligence.md 5.8).
  excessive_focus: { focusSec: 601 },
  unresolved_questions: { unansweredQuestions: 2 },
  knowledge_gap: { qualityFlags: 2 },
  rising_frustration: { moods: ["Neutral", "Frustrated"] },
};

describe("struggle signals", () => {
  it("fires each signal at its threshold, and not below it", () => {
    for (const [code, f] of Object.entries(FIRE)) expect(codes(f)).toEqual([code]);
    expect(codes({ returnsWithoutReply: 2, inactiveFocusSec: 119, waitLevel: "overdue", composeSec: 179, blockedDrafts: 1, mood: "Concerned", inquiries: 1, customerMessages: 11, internalWaitSec: 299, recentSwitches: 7 })).toEqual([]);
    expect(codes({ focusSec: 600, unansweredQuestions: 1, oldestQuestionSec: 179, qualityFlags: 1, articulations: 1, moods: ["Neutral", "Concerned"] })).toEqual([]);
  });

  it("counts long inactive focus only while the customer waits on the agent", () => {
    expect(codes({ inactiveFocusSec: 600, waitLevel: null })).toEqual([]);
  });

  it("writes the evidence with the figure, never a placeholder", () => {
    const r = run({ returnsWithoutReply: 4, inactiveFocusSec: 130, waitLevel: "critical", agentWaitSec: 310, mood: "Frustrated", reopened: true, customerMessages: 12, slotsFullAllWaiting: true, recentSwitches: 9 });
    const by = Object.fromEntries(r.signals.map((s) => [s.code, s]));
    expect(by.returns_without_reply.evidence).toBe("Opened 4 times since the customer's last message, no reply sent yet.");
    expect(by.long_inactive_focus.evidence).toBe("On screen for 2:10 with no activity while the customer waits.");
    expect(by.critical_wait.evidence).toBe("The customer has waited 5:10 for a reply.");
    expect(by.negative_mood.evidence).toBe("The customer seems frustrated.");
    expect(by.complex_case.evidence).toBe("The case was reopened. The customer has sent 12 messages.");
    expect(by.juggling.evidence).toBe("9 chat switches in the last 10 minutes. Every slot is busy and every customer has waited 2 minutes or more for a reply.");
    expect(by.long_inactive_focus).toMatchObject({ kind: "time", label: "Long Inactive Focus" });
    for (const s of r.signals) expect(s.evidence).not.toMatch(/\{/);
  });

  it("reads the negative moods from the 9-mood scale", () => {
    for (const mood of cfg.negativeMoods) expect(EMOTIONS).toContain(mood);
    expect(codes({ mood: "Disappointed" })).toEqual(["negative_mood"]);
    expect(codes({ mood: null })).toEqual([]);
  });
});

describe("struggle level", () => {
  it("focus alone stays none, however long", () => {
    expect(run({ returnsWithoutReply: 9, inactiveFocusSec: 3600, composeSec: 3600, waitLevel: "ok" })).toEqual(expect.objectContaining({ level: "none", likelyCause: null }));
    expect(run({ returnsWithoutReply: 9, inactiveFocusSec: 3600, composeSec: 3600, waitLevel: "ok" }).signals).toHaveLength(3);
  });

  it("a hard conversation alone stays none", () => {
    const r = run({ waitLevel: "critical", agentWaitSec: 900, mood: "Angry", inquiries: 3, reopened: true, customerMessages: 20, internalWaitSec: 900 });
    expect(r.signals.map((s) => s.kind)).toEqual(["conversation", "conversation", "conversation", "conversation"]);
    expect(r.level).toBe("none");
  });

  it("one signal alone stays none", () => {
    for (const f of Object.values(FIRE)) expect(run(f).level).toBe("none");
  });

  it("watch: two signals agree, one of them behaviour and one of them not time", () => {
    expect(run({ ...FIRE.returns_without_reply, ...FIRE.negative_mood }).level).toBe("watch");
    expect(run({ ...FIRE.blocked_drafts, ...FIRE.long_compose }).level).toBe("watch");
    expect(run({ ...FIRE.juggling, ...FIRE.negative_mood }).level).toBe("watch");
  });

  it("help: three or more signals, or two with a critical customer wait", () => {
    expect(run({ ...FIRE.returns_without_reply, ...FIRE.long_inactive_focus, ...FIRE.negative_mood }).level).toBe("help");
    expect(run({ ...FIRE.long_inactive_focus, waitLevel: "critical", agentWaitSec: 300 }).level).toBe("help");
    expect(run({ ...FIRE.blocked_drafts, ...FIRE.critical_wait }).level).toBe("help");
  });

  it("levelOf reads only the kinds", () => {
    const s = (kind: "time" | "conversation" | "quality" | "workload", code = kind) => ({ code, kind, label: "X", evidence: "X." });
    expect(levelOf([s("time"), s("time")])).toBe("none");
    expect(levelOf([s("conversation"), s("conversation")])).toBe("none");
    expect(levelOf([s("time"), s("conversation")])).toBe("watch");
    expect(levelOf([s("quality"), s("workload")])).toBe("watch");
    expect(levelOf([s("time"), s("conversation"), s("conversation")])).toBe("help");
  });
});

describe("likely cause", () => {
  it("complexity first: several inquiries, a reopened case or a long conversation", () => {
    expect(run({ ...FIRE.blocked_drafts, inquiries: 2 }).likelyCause).toBe("complexity");
    expect(run({ ...FIRE.blocked_drafts, reopened: true }).likelyCause).toBe("complexity");
    expect(run({ ...FIRE.blocked_drafts, customerMessages: 12, ...FIRE.internal_dependency }).likelyCause).toBe("complexity");
  });

  it("process friction: internal dependency, identity checks still open or a held reply", () => {
    expect(run({ ...FIRE.long_compose, ...FIRE.internal_dependency }).likelyCause).toBe("process_friction");
    expect(run({ ...FIRE.returns_without_reply, ...FIRE.negative_mood, verificationOpen: true }).likelyCause).toBe("process_friction");
    expect(run({ ...FIRE.juggling, ...FIRE.negative_mood, heldReply: true }).likelyCause).toBe("process_friction");
  });

  it("workload: juggling", () => {
    expect(run({ ...FIRE.juggling, ...FIRE.negative_mood }).likelyCause).toBe("workload");
    expect(run({ slotsFullAllWaiting: true, ...FIRE.critical_wait }).likelyCause).toBe("workload");
  });

  it("possible skills gap only with quality signals on a case without complexity signals", () => {
    expect(run({ ...FIRE.blocked_drafts, ...FIRE.negative_mood }).likelyCause).toBe("competency_gap");
    expect(run({ ...FIRE.long_compose, ...FIRE.negative_mood }).likelyCause).toBe("competency_gap");
    expect(run({ ...FIRE.returns_without_reply, ...FIRE.negative_mood }).likelyCause).toBeNull();
    expect(causeOf([{ code: "blocked_drafts", kind: "quality", label: "", evidence: "" }, { code: "complex_case", kind: "conversation", label: "", evidence: "" }], calm)).toBe("complexity");
  });
});

describe("the assessment", () => {
  const ctx = { agentNudges: true, since: "2026-12-07T10:00:00.000Z", agentName: "Chiew", customerName: "N•••• A." };

  it("carries the copy, the caveat and the rule version", () => {
    const a = toAssessment(run({ ...FIRE.blocked_drafts, ...FIRE.negative_mood }), cfg, ctx);
    expect(StruggleAssessment.parse(a)).toEqual(a);
    expect(a).toMatchObject({ level: "watch", likelyCause: "competency_gap", likelyCauseLabel: "Possible Skills Gap", agentNudge: cfg.agentNudge.watch, since: ctx.since, ruleVersion: 2, caveat: cfg.caveat });
    expect(a.leadNote).toContain("Chiew");
    const help = toAssessment(run({ ...FIRE.blocked_drafts, ...FIRE.critical_wait }), cfg, ctx);
    expect(help).toMatchObject({ level: "help", agentNudge: cfg.agentNudge.help });
    // The masked name's own full stop ends the sentence.
    expect(help.leadNote).toBe("Chiew may need support with N•••• A. Look in, or offer to help.");
  });

  it("has no nudge when agent nudges are off, and nothing but the caveat at level none", () => {
    expect(toAssessment(run({ ...FIRE.blocked_drafts, ...FIRE.negative_mood }), cfg, { ...ctx, agentNudges: false }).agentNudge).toBeNull();
    const none = toAssessment(run(FIRE.negative_mood), cfg, ctx);
    expect(none).toMatchObject({ level: "none", likelyCause: null, likelyCauseLabel: null, agentNudge: null, leadNote: null, since: null, caveat: cfg.caveat, ruleVersion: cfg.ruleVersion });
    expect(noStruggle(cfg)).toMatchObject({ level: "none", signals: [], caveat: cfg.caveat });
  });

  it("formats durations as m:ss", () => {
    expect([clockDuration(5), clockDuration(130), clockDuration(3725)]).toEqual(["0:05", "2:10", "1:02:05"]);
  });
});

describe("rule version 2 signals (docs/behavioral-intelligence.md 5.8)", () => {
  it("is rule version 2 with the wave 1 rules kept", () => {
    expect(cfg.ruleVersion).toBe(2);
    expect(noStruggle(cfg).ruleVersion).toBe(2);
    for (const code of ["returns_without_reply", "long_inactive_focus", "long_compose", "blocked_drafts", "critical_wait", "negative_mood", "complex_case", "internal_dependency", "juggling"]) expect(codes(FIRE[code])).toEqual([code]);
  });

  it("excessive focus against the median of comparable ended chats, over focusMultiple times it", () => {
    const norm = { basis: "median" as const, referenceSec: 400, comparables: 4, category: "Broadband" };
    expect(codes({ focusSec: 600, focusNorm: norm })).toEqual([]);
    const r = run({ focusSec: 601, focusNorm: norm });
    expect(r.signals).toEqual([{ code: "excessive_focus", kind: "time", label: "Excessive Focus for This Case Type", evidence: "On screen for 10:01, over 1.5 times the usual 6:40 for Broadband chats (median of 4 ended chats)." }]);
  });

  it("excessive focus against the YAML baseline when there are too few ended chats, and the evidence says which", () => {
    expect(run({ focusSec: 601 }).signals[0].evidence).toBe("On screen for 10:01, over the general baseline of 10:00 (fewer than 3 ended chats to compare).");
    expect(codes({ focusSec: 481, focusNorm: { basis: "baseline", referenceSec: 480, comparables: 2, category: "Roaming" } })).toEqual(["excessive_focus"]);
    expect(cfg.focusBaselines).toMatchObject({ default: 600, roaming: 480, broadband: 720 });
  });

  it("unresolved customer questions: two or more, or one asked unresolvedQuestionAgeSec ago", () => {
    expect(codes({ unansweredQuestions: 1, oldestQuestionSec: 179 })).toEqual([]);
    expect(codes({ unansweredQuestions: 1, oldestQuestionSec: 180 })).toEqual(["unresolved_questions"]);
    expect(run({ unansweredQuestions: 2, oldestQuestionSec: 45 }).signals[0]).toMatchObject({ kind: "conversation", label: "Unresolved Customer Questions", evidence: "Customer questions without a reply: 2. The oldest was asked 0:45 ago." });
  });

  it("possible knowledge gap from Response Validation flags or Articulate rewrites", () => {
    expect(run({ qualityFlags: 2 }).signals[0]).toMatchObject({ code: "knowledge_gap", kind: "quality", label: "Possible Knowledge Gap", evidence: "2 accuracy or completeness flags from Response Validation in this chat." });
    expect(run({ articulations: 3 }).signals[0].evidence).toBe("Replies rewritten with Articulate 3 times in this chat.");
    expect(run({ qualityFlags: 2, articulations: 2 }).signals[0].evidence).toBe("2 accuracy or completeness flags from Response Validation in this chat. Replies rewritten with Articulate 2 times in this chat.");
  });

  it("rising frustration: the latest mood moodSteps worse than the best of the last moodReadings", () => {
    expect(run({ moods: ["Happy", "Neutral", "Angry"] }).signals[0]).toMatchObject({ code: "rising_frustration", kind: "conversation", label: "Rising Frustration", evidence: "The customer's mood went from happy to angry." });
    // Only the last 3 readings count: Neutral, Concerned, Disappointed.
    expect(risingFrustration(["Happy", "Neutral", "Concerned", "Disappointed"], 3, 2)).toEqual({ from: "Neutral", to: "Disappointed" });
    expect(risingFrustration(["Frustrated", "Neutral", "Concerned"], 3, 2)).toBeNull();
    expect(risingFrustration(["Angry", "Happy"], 3, 2)).toBeNull();
    expect(risingFrustration(["Angry"], 3, 2)).toBeNull();
  });

  it("a knowledge gap with unresolved questions is watch, a possible skills gap", () => {
    const r = run({ ...FIRE.knowledge_gap, ...FIRE.unresolved_questions });
    expect(r).toMatchObject({ level: "watch", likelyCause: "competency_gap" });
    expect(run({ ...FIRE.excessive_focus, ...FIRE.rising_frustration }).level).toBe("watch");
    expect(run({ ...FIRE.excessive_focus, ...FIRE.unresolved_questions, ...FIRE.rising_frustration }).level).toBe("help");
  });

  it("counts questions by sentence: a question mark or a question word first, never a verification answer", () => {
    const words = cfg.questionWords;
    expect(questionsIn("Why is my bill so high? And when will it be fixed?", words)).toBe(2);
    expect(questionsIn("Can you check my roaming. Thanks", words)).toBe(1);
    expect(questionsIn("I already restarted the router.", words)).toBe(0);
    expect(questionsIn("[Answer: NRIC last 4]", words)).toBe(0);
  });
});
