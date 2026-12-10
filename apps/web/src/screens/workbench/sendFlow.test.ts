import { describe, expect, it } from "vitest";
import { ChatMessage, OptimizationAdvice, ResponseValidation, SendMessageResponse, VALIDATION_DEFAULTS, type ValidationCriterion } from "@dairis/contracts";
import { adviceView, alsoFlaggedLine, awaitsDecision, guardReducer, NO_GUARDS, pauseOverrideBody, secondsTo, sendExtrasFor, sendOutcome, showsOwnCard, validationView, visibleGuards, type Guards } from "./sendFlow";

const NOW = Date.parse("2026-12-10T02:00:00.000Z");
const later = (sec: number) => new Date(NOW + sec * 1000).toISOString();
const LABEL: Record<ValidationCriterion, string> = {
  relevance: "Relevance", completeness: "Completeness", accuracy: "Accuracy", redundancy: "Redundancy", professionalism: "Professionalism",
  compliance: "Compliance", unauthorized_commitment: "Unauthorized Commitment", survey_solicitation: "Survey Solicitation", resolution_contribution: "Resolution Contribution",
};

/** A contract-checked validation: every criterion passes unless `over` says otherwise. */
function validation(over: Partial<Record<ValidationCriterion, { outcome: "pass" | "flag" | "not_assessed"; action?: "off" | "guide" | "warn" | "block"; source?: "rule" | "model" }>> = {}, verdict: "pass" | "guide" | "warn" | "block" = "pass", provider = "mock") {
  return ResponseValidation.parse({
    validationId: "AUD-1", verdict, rewrite: verdict === "block" || verdict === "warn" ? "Let me check that for you and confirm by 5 pm today." : null,
    ruleVersion: 1, provider, model: null, promptVersion: null,
    criteria: (Object.keys(LABEL) as ValidationCriterion[]).map((c) => {
      const o = over[c];
      const outcome = o?.outcome ?? "pass";
      return { criterion: c, label: LABEL[c], outcome, action: o?.action ?? VALIDATION_DEFAULTS.actions[c], reason: outcome === "flag" ? `Reason for ${c}.` : null, evidence: outcome === "flag" ? `"evidence ${c}"` : null, source: o?.source ?? "rule" };
    }),
  });
}

const message = (text: string) => ChatMessage.parse({ id: "m1", sender: "agent", text, tag: null, sentAt: later(0) });
const response = (over: Record<string, unknown> = {}) => SendMessageResponse.parse({ message: null, check: { result: "passed" }, ...over });
const advice = (over: Partial<OptimizationAdvice> = {}) => OptimizationAdvice.parse({
  adviceId: "ADV-1", kind: "greeting_only", title: "Answer in the Same Message", text: "A greeting on its own costs a message and tells the customer nothing yet.",
  original: "Hi Mei Ling!", recommendation: "Hi Mei Ling! Asia Roam is RM 38 for 7 days.", substantive: true, preserved: [{ text: "Mei Ling", kept: true }], estimatedSavingRm: 0.0564, ...over,
});

describe("sorting the API's answer to a send", () => {
  it("reads the cooldown refusal with its override reasons", () => {
    const o = sendOutcome({ ok: false, status: 409, error: "Message sent.", unavailable: false, body: { code: "send_paused", message: "Message sent. Send unlocks in 24 seconds, or as soon as the customer replies.", pausedUntil: later(24), overrideReasons: [{ reason: "correction", label: "Correction" }] } });
    expect(o.kind).toBe("paused");
    if (o.kind === "paused") expect(o.refusal.overrideReasons).toEqual([{ reason: "correction", label: "Correction" }]);
    expect(showsOwnCard(o)).toBe(true);
  });
  it("keeps the plain line when overrides are off (no reasons)", () => {
    const o = sendOutcome({ ok: false, status: 409, error: "x", unavailable: false, body: { code: "send_paused", message: "Message sent.", pausedUntil: later(5) } });
    expect(o.kind === "paused" && o.refusal.overrideReasons).toEqual([]);
    expect(showsOwnCard(o)).toBe(false);
  });
  it("reads the burst guard", () => {
    const o = sendOutcome({ ok: false, status: 409, error: "x", unavailable: false, body: { code: "burst_settling", message: "The customer is still typing.", settlesAt: later(6), count: 3 } });
    expect(o.kind).toBe("burst");
    expect(showsOwnCard(o)).toBe(true);
  });
  it("treats any other failure as a failure", () => {
    expect(sendOutcome({ ok: false, status: 409, error: "This chat has ended", unavailable: false, body: { error: "This chat has ended" } }).kind).toBe("failed");
    expect(sendOutcome({ ok: false, status: 404, error: "x", unavailable: true }).kind).toBe("failed");
    expect(sendOutcome({ ok: true, status: 200, data: response() }).kind).toBe("ok");
  });
  it("trims the override note and leaves it out when empty", () => {
    expect(pauseOverrideBody("correction", "  wrong   amount ")).toEqual({ reason: "correction", note: "wrong amount" });
    expect(pauseOverrideBody("urgent_safety", "   ")).toEqual({ reason: "urgent_safety" });
    expect(pauseOverrideBody("customer_requested", "x".repeat(300)).note).toHaveLength(200);
  });
});

describe("the validation panel", () => {
  it("lists flagged criteria, hard stops first, with action, reason, evidence and source", () => {
    const v = validationView(validation({ survey_solicitation: { outcome: "flag" }, relevance: { outcome: "flag", source: "model" }, completeness: { outcome: "flag" } }, "block", "openai"));
    expect(v.flagged.map((f) => [f.label, f.actionLabel, f.source])).toEqual([
      ["Survey Solicitation", "Hard Stop", "Rule Check"],
      ["Relevance", "Warning", "Model Check"],
      ["Completeness", "Guidance", "Rule Check"],
    ]);
    expect(v.flagged[0].reason).toBe("Reason for survey_solicitation.");
    expect(v.flagged[0].evidence).toBe('"evidence survey_solicitation"');
    expect(v.caption).toBe("Checked by Airis · 9 Criteria");
  });
  it("never counts a criterion it could not assess as a pass, and says it needs a model", () => {
    const v = validationView(validation({ relevance: { outcome: "not_assessed" }, accuracy: { outcome: "not_assessed" } }));
    expect(v.notAssessed).toEqual([{ label: "Relevance", note: "Needs a model" }, { label: "Accuracy", note: "Needs a model" }]);
    expect(v.caption).toBe("Checked by Airis · 7 Criteria · Mock provider");
    expect(v.flagged).toEqual([]);
  });
  it("when the Message Blocked strip shows, the other flags fold into one line instead of a second card", () => {
    const v = validationView(validation({ unauthorized_commitment: { outcome: "flag" }, relevance: { outcome: "flag" }, completeness: { outcome: "flag" } }, "block"));
    expect(alsoFlaggedLine(v)).toBe("Also flagged by Airis: Relevance (Warning) · Completeness (Guidance)");
    expect(alsoFlaggedLine(validationView(validation({ unauthorized_commitment: { outcome: "flag" } }, "block")))).toBeNull();
  });
  it("hides a criterion the administrator switched off, even when flagged", () => {
    const v = validationView(validation({ redundancy: { outcome: "flag", action: "off" } }, "pass"));
    expect(v.flagged).toEqual([]);
    expect(v.caption).toMatch(/^Checked by Airis · 8 Criteria/);
  });
});

describe("the optimization advice card", () => {
  it("marks substantive Airis wording and shows the WhatsApp saving", () => {
    const a = adviceView(advice(), "whatsapp");
    expect(a.airisWording).toBe(true);
    expect(a.saving).toBe("One message fewer saves an estimated 5.64 sen");
    expect(a.preserved).toEqual([{ text: "Mei Ling", kept: true }]);
  });
  it("has no saving off WhatsApp and no Airis wording without a recommendation", () => {
    const a = adviceView(advice({ recommendation: null, substantive: false, estimatedSavingRm: 0 }), "live_chat");
    expect(a.saving).toBeNull();
    expect(a.airisWording).toBe(false);
    expect(adviceView(advice(), "live_chat").saving).toBeNull();
  });
});

describe("the composer guard state", () => {
  const draft = "Please rate us 5 stars!";
  it("keeps a hard stop beside its draft and drops it once the agent edits", () => {
    const s = guardReducer(NO_GUARDS, { type: "sent", outcome: { kind: "ok", data: response({ check: { result: "blocked" }, validation: validation({ survey_solicitation: { outcome: "flag" } }, "block") }) }, sentText: draft, wasPaused: false, overrideLabel: null });
    expect(visibleGuards(s, draft, NOW).validation?.v.verdict).toBe("block");
    expect(visibleGuards(s, `${draft} Thanks`, NOW).validation).toBeNull();
  });
  it("knows when a card waits on the agent's choice (the Articulator strip steps aside)", () => {
    const blocked = guardReducer(NO_GUARDS, { type: "sent", outcome: { kind: "ok", data: response({ check: { result: "blocked" }, validation: validation({ survey_solicitation: { outcome: "flag" } }, "block") }) }, sentText: draft, wasPaused: false, overrideLabel: null });
    expect(awaitsDecision(visibleGuards(blocked, draft, NOW))).toBe(true);
    expect(awaitsDecision(visibleGuards(blocked, `${draft} Thanks`, NOW))).toBe(false);
    const guided = guardReducer(NO_GUARDS, { type: "sent", outcome: { kind: "ok", data: response({ message: message("Done."), validation: validation({ resolution_contribution: { outcome: "flag" } }, "guide") }) }, sentText: "Done.", wasPaused: false, overrideLabel: null });
    expect(awaitsDecision(visibleGuards(guided, "", NOW))).toBe(false);
    const plain = guardReducer(NO_GUARDS, { type: "sent", outcome: { kind: "paused", refusal: { code: "send_paused", message: "Message sent.", pausedUntil: later(20), overrideReasons: [] } }, sentText: "x", wasPaused: true, overrideLabel: null });
    expect(awaitsDecision(visibleGuards(plain, "x", NOW))).toBe(false);
  });
  it("shows guidance and the pass line after a send went out, until the agent types again", () => {
    const s = guardReducer(NO_GUARDS, { type: "sent", outcome: { kind: "ok", data: response({ message: message("Done."), validation: validation() }) }, sentText: "Done.", wasPaused: false, overrideLabel: null });
    expect(visibleGuards(s, "", NOW).validation?.sent).toBe(true);
    expect(visibleGuards(s, "N", NOW).validation).toBeNull();
  });
  it("Keep Writing remembers the advice, and the next send carries it as combined", () => {
    let s = guardReducer(NO_GUARDS, { type: "sent", outcome: { kind: "ok", data: response({ optimization: advice() }) }, sentText: "Hi Mei Ling!", wasPaused: false, overrideLabel: null });
    expect(visibleGuards(s, "Hi Mei Ling!", NOW).advice?.a.adviceId).toBe("ADV-1");
    s = guardReducer(s, { type: "keepWriting" });
    expect(visibleGuards(s, "Hi Mei Ling!", NOW).advice).toBeNull();
    expect(sendExtrasFor(s, "Hi Mei Ling! Asia Roam is RM 38.").extras).toEqual({ advice: { adviceId: "ADV-1", choice: "combined" } });
    s = guardReducer(s, { type: "sent", outcome: { kind: "ok", data: response({ message: message("Hi Mei Ling! Asia Roam is RM 38.") }) }, sentText: "Hi Mei Ling! Asia Roam is RM 38.", wasPaused: false, overrideLabel: null });
    expect(sendExtrasFor(s, "next").extras).toEqual({});
  });
  it("keeps the cooldown refusal while the pause lasts, then lets Send work normally", () => {
    const s = guardReducer(NO_GUARDS, { type: "sent", outcome: { kind: "paused", refusal: { code: "send_paused", message: "Message sent.", pausedUntil: later(20), overrideReasons: [{ reason: "correction", label: "Correction" }] } }, sentText: "Sorry, RM 38.", wasPaused: true, overrideLabel: null });
    expect(visibleGuards(s, "Sorry, RM 38.", NOW).pause).not.toBeNull();
    expect(visibleGuards(s, "Sorry, RM 38.", NOW + 21_000).pause).toBeNull();
  });
  it("counts the burst down to settlesAt and drops the note after it", () => {
    const s = guardReducer(NO_GUARDS, { type: "sent", outcome: { kind: "burst", refusal: { code: "burst_settling", message: "Still typing.", settlesAt: later(6), count: 3 } }, sentText: "Hello", wasPaused: false, overrideLabel: null });
    expect(secondsTo(s.burst!.refusal.settlesAt, NOW)).toBe(6);
    expect(visibleGuards(s, "Hello", NOW + 2000).burst).not.toBeNull();
    expect(visibleGuards(s, "Hello", NOW + 6000).burst).toBeNull();
  });
  it("captions a message that went out during the cooldown", () => {
    const sent = { kind: "ok" as const, data: response({ message: message("Pay to account 000-111.") }) };
    const essential = guardReducer(NO_GUARDS, { type: "sent", outcome: sent, sentText: "Pay to account 000-111.", wasPaused: true, overrideLabel: null });
    expect(visibleGuards(essential, "", NOW).caption?.text).toBe("Essential message · Sent during the cooldown");
    const override = guardReducer(NO_GUARDS, { type: "sent", outcome: sent, sentText: "x", wasPaused: true, overrideLabel: "Correction" });
    expect(visibleGuards(override, "", NOW).caption?.text).toBe("Sent during the cooldown · Correction");
    expect(guardReducer(NO_GUARDS, { type: "sent", outcome: sent, sentText: "x", wasPaused: false, overrideLabel: null }).caption).toBeNull();
  });
  it("sends useRewrite only while the box holds the rewrite the agent approved", () => {
    const s: Guards = guardReducer(NO_GUARDS, { type: "approveRewrite", text: "Let me check that for you." });
    expect(sendExtrasFor(s, "Let me check that for you.").useRewrite).toBe(true);
    expect(sendExtrasFor(s, "Let me check that for you. Thanks").useRewrite).toBe(false);
  });
  it("takes the draft check's validation for that text, and clears it when a later check has none", () => {
    let s = guardReducer(NO_GUARDS, { type: "checked", text: "abc", validation: validation({ relevance: { outcome: "flag" } }, "warn") });
    expect(visibleGuards(s, "abc", NOW).validation?.v.verdict).toBe("warn");
    s = guardReducer(s, { type: "checked", text: "abc", validation: null });
    expect(s.validation).toBeNull();
  });
});
