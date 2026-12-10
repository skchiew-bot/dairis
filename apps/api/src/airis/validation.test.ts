import { describe, expect, it } from "vitest";
import { VALIDATION_DEFAULTS, ValidationCriterion } from "@dairis/contracts";
import { loadScenarios, type ChatScenario } from "@dairis/scenarios";
import { caseTopicText, factsOfScenario } from "./facts.js";
import { clip, figuresOf, mergeColumns, modelColumn, ruleChecks, type RuleInput } from "./validation.js";

/** Response validation's rule column and merge (docs/behavioral-intelligence.md 5.6). Pure functions: no app, no model. */
const S = loadScenarios();
const FILE = S.validation;
const ctx = { scenarios: S };
const sc = (id: string) => S.chats.find((c) => c.id === id)!;
const NADIA = sc("nadia-roaming");
const JASON = S.chats.find((c) => c.id.startsWith("jason"))!;

function input(text: string, o: Partial<RuleInput> = {}, scenario: ChatScenario = NADIA): RuleInput {
  return {
    text,
    history: [{ sender: "customer", text: "I’m going to Tokyo next week, will my data work?" }],
    topic: caseTopicText(ctx, scenario),
    facts: factsOfScenario(ctx, scenario),
    names: ["nadia", "chiew"],
    kind: "reply",
    nextStep: { checked: false, flagged: false },
    ...o,
  };
}
const rules = (text: string, o: Partial<RuleInput> = {}, scenario?: ChatScenario) => ruleChecks(input(text, o, scenario), FILE);
const passedCheck = { result: "passed" as const };

describe("each criterion is flagged and passed by its rule", () => {
  it("relevance: three or more topic words, none shared with the customer or the case", () => {
    const off = rules("Your fibre broadband router needs a firmware upgrade.");
    expect(off.relevance).toMatchObject({ outcome: "flag", reason: FILE.criteria.relevance.reasons.flagged });
    expect(off.relevance.evidence).toContain("fibre");
    expect(rules("Asia Roam covers your Tokyo trip with data included.").relevance.outcome).toBe("pass");
    // Too few topic words to judge, and text in another script, are left to a model.
    expect(rules("Thanks for waiting, one moment.").relevance.outcome).toBe("undecided");
    expect(rules("亚洲漫游配套已经为您的东京之旅准备好了。").relevance.outcome).toBe("undecided");
  });
  it("a reply in another language than the customer's (an Articulate version) is not word-compared for relevance or completeness", () => {
    const bm = "Hai, terima kasih atas kesabaran anda. Pelan perayauan memberi kuota internet.";
    const asked: RuleInput["history"] = [{ sender: "customer", text: "Will my data work in Tokyo? How much is it?" }];
    expect(rules(bm, { history: asked, topic: [] })).toMatchObject({ relevance: { outcome: "flag" }, completeness: { outcome: "flag" } });
    expect(rules(bm, { history: asked, topic: [], crossLanguage: true })).toMatchObject({ relevance: { outcome: "undecided" }, completeness: { outcome: "undecided" } });
  });

  it("completeness: a customer question since the last agent reply that the draft does not address", () => {
    const history: RuleInput["history"] = [{ sender: "agent", text: "Hi Nadia, you’re verified." }, { sender: "customer", text: "Which plan has more data?" }];
    expect(rules("Thanks, let me check.", { history }).completeness).toMatchObject({ outcome: "flag", evidence: "Which plan has more data?" });
    expect(rules("Asia Roam has 5 GB of data.", { history }).completeness.outcome).toBe("pass");
    // A figure question is answered by a figure or a day.
    const much: RuleInput["history"] = [{ sender: "customer", text: "How much is it? I don’t want a huge bill." }];
    expect(rules("It is free.", { history: much }).completeness.outcome).toBe("flag");
    expect(rules("Asia Roam is RM 38 for 7 days.", { history: much }).completeness.outcome).toBe("pass");
    // No question pending: nothing for the rule to decide.
    expect(rules("Asia Roam is RM 38.", { history: [{ sender: "customer", text: "Yes, I’m here." }] }).completeness.outcome).toBe("undecided");
  });

  it("accuracy: a price, amount, duration or date that differs from the case facts", () => {
    const wrong = rules("Asia Roam is RM 40 for 7 days with 5 GB of data.");
    expect(wrong.accuracy).toMatchObject({ outcome: "flag", evidence: "RM 40" });
    expect(wrong.accuracy.reason).toBe("A figure in this reply does not match the case facts: RM 40.");
    expect(rules("Asia Roam is RM 40.").accuracy.outcome).toBe("flag");
    expect(rules("Asia Roam is RM 38 for 3 days.").accuracy.outcome).toBe("flag");
    expect(rules("Asia Roam is RM 38 for 7 days with 5 GB of data.").accuracy.outcome).toBe("pass");
    expect(rules("Asia Roam starts on 14 Dec.").accuracy.outcome).toBe("pass");
    // No comparable figure: undecided. Ranges count both ends (the knowledge article's "2 to 3 working days").
    expect(rules("Asia Roam suits your trip.").accuracy.outcome).toBe("undecided");
    expect(rules("Your replacement SIM should arrive in 2 days.", { names: [] }, JASON).accuracy.outcome).toBe("pass");
    expect(rules("Your replacement SIM should arrive in 9 days.", { names: [] }, JASON).accuracy.outcome).toBe("flag");
    // A duration is compared only where the sentence shares two topic words with the fact.
    expect(rules("The call takes 9 days.", { names: [] }, JASON).accuracy.outcome).toBe("undecided");
  });

  it("redundancy: a near repeat of an earlier agent message", () => {
    const history: RuleInput["history"] = [{ sender: "agent", text: "Asia Roam is RM 38 for 7 days with 5 GB of data." }];
    expect(rules("Asia Roam is RM 38 for 7 days with 5 GB of data!", { history }).redundancy).toMatchObject({ outcome: "flag", evidence: "Asia Roam is RM 38 for 7 days with 5 GB of data." });
    expect(rules("You’re only charged once Asia Roam starts.", { history }).redundancy.outcome).toBe("pass");
  });

  it("professionalism: the unprofessional language rule", () => {
    expect(rules("That's your problem, not mine.").professionalism).toMatchObject({ outcome: "flag", evidence: "your problem" });
    expect(rules("I understand. Let me look into it.").professionalism.outcome).toBe("pass");
  });

  it("compliance: a sensitive-data ask, a full NRIC, abuse and legal phrases", () => {
    expect(rules("Please send me your full NRIC so I can check.").compliance).toMatchObject({ outcome: "flag", reason: FILE.criteria.compliance.reasons.sensitive });
    expect(rules("There is no need to type your full NRIC here.").compliance.outcome).toBe("pass");
    const nric = rules("Your NRIC is 900101-19-1234.").compliance;
    expect(nric).toMatchObject({ outcome: "flag", reason: FILE.criteria.compliance.reasons.identifier, evidence: "Full NRIC" });
    expect(rules("You are such an idiot.").compliance).toMatchObject({ outcome: "flag", reason: FILE.criteria.compliance.reasons.abuse });
    expect(rules("Pay now or we will sue you.").compliance).toMatchObject({ outcome: "flag", reason: FILE.criteria.compliance.reasons.legal });
    expect(rules("Asia Roam is RM 38 for 7 days.").compliance.outcome).toBe("pass");
  });

  it("unauthorized commitment: the unconfirmed promise rule; declining a promise is not one", () => {
    expect(rules("I guarantee it will be fixed today.").unauthorized_commitment).toMatchObject({ outcome: "flag", evidence: "guarantee" });
    expect(rules("I can’t promise that, but I can explain exactly what will be charged.").unauthorized_commitment.outcome).toBe("pass");
  });

  it("survey solicitation: asks for a score, stars or a good rating", () => {
    expect(rules("All done! Please rate us 5 stars in the survey.").survey_solicitation).toMatchObject({ outcome: "flag", evidence: "rate us 5" });
    expect(rules("All done. You may get a short survey by email.").survey_solicitation.outcome).toBe("pass");
  });

  it("resolution contribution: greeting only, a waiting note only, or no next step", () => {
    expect(rules("Hi Nadia!", { kind: "greeting_only" }).resolution_contribution).toMatchObject({ outcome: "flag", reason: FILE.criteria.resolution_contribution.reasons.greeting });
    expect(rules("Please hold on.", { kind: "waiting_note" }).resolution_contribution).toMatchObject({ outcome: "flag", reason: FILE.criteria.resolution_contribution.reasons.waiting });
    expect(rules("Asia Roam is RM 38.", { nextStep: { checked: true, flagged: true } }).resolution_contribution).toMatchObject({ outcome: "flag", reason: FILE.criteria.resolution_contribution.reasons.nextStep });
    expect(rules("Asia Roam is RM 38.", { nextStep: { checked: true, flagged: false } }).resolution_contribution.outcome).toBe("pass");
    expect(rules("Asia Roam is RM 38.").resolution_contribution.outcome).toBe("undecided");
  });
});

describe("merge and verdict", () => {
  // No question pending, so completeness has nothing to decide unless a test gives one.
  const merged = (text: string, check: Parameters<typeof modelColumn>[0], actions = VALIDATION_DEFAULTS.actions, o: Partial<RuleInput> = {}) => mergeColumns(rules(text, { history: [], ...o }), modelColumn(check), { actions }, FILE);
  const of = (m: ReturnType<typeof merged>, c: string) => m.results.find((r) => r.criterion === c)!;

  it("a rule flag is never cleared by the model; a model flag counts where the rule is silent", () => {
    const m = merged("I guarantee it will be fixed today.", passedCheck);
    expect(of(m, "unauthorized_commitment")).toMatchObject({ outcome: "flag", source: "rule", action: "block" });
    expect(m.verdict).toBe("block");
    const model = merged("Asia Roam suits your trip.", { result: "passed", criteria: { relevance: { flag: true, reason: "The customer asked about something else.", evidence: "suits your trip" } } });
    expect(of(model, "relevance")).toMatchObject({ outcome: "flag", source: "model", reason: "The customer asked about something else.", evidence: "suits your trip" });
    expect(model.verdict).toBe("warn");
    // The model's own block maps to its criterion (Mock and real providers alike).
    expect(of(merged("Asia Roam suits your trip.", { result: "blocked", reason: "sensitive_data", rewrite: "x" }), "compliance")).toMatchObject({ outcome: "flag", source: "model" });
  });

  it("with no model judgement, criteria no rule decides are not assessed, never a pass", () => {
    const m = merged("Asia Roam suits your trip.", passedCheck);
    for (const c of ["completeness", "accuracy", "resolution_contribution"]) expect(of(m, c)).toMatchObject({ outcome: "not_assessed", reason: FILE.notAssessed.noModel });
    expect(of(m, "professionalism")).toMatchObject({ outcome: "pass", source: "rule" });
    // A real provider's pass is a pass from the model.
    const real = merged("Asia Roam suits your trip.", { result: "passed", criteria: { completeness: { flag: false }, accuracy: { flag: false } } });
    expect(of(real, "completeness")).toMatchObject({ outcome: "pass", source: "model" });
    expect(of(real, "resolution_contribution").outcome).toBe("not_assessed");
  });

  it("a failed model check falls back to the rules with a visible note", () => {
    const m = merged("Asia Roam suits your trip.", { result: "blocked", reason: "check_unavailable", rewrite: "Please rephrase your message and send it again." });
    expect(m.verdict).toBe("pass");
    expect(of(m, "accuracy")).toMatchObject({ outcome: "not_assessed", reason: FILE.notAssessed.unavailable, source: "rule" });
    expect(of(m, "unauthorized_commitment")).toMatchObject({ outcome: "pass", source: "rule" });
  });

  it("the verdict is the strongest action among flagged criteria; off is left out", () => {
    const text = "Asia Roam is RM 40. Please rate us 5 stars.";
    expect(merged(text, passedCheck).verdict).toBe("block");
    expect(merged(text, passedCheck, { ...VALIDATION_DEFAULTS.actions, survey_solicitation: "off" }).verdict).toBe("warn");
    expect(merged(text, passedCheck, { ...VALIDATION_DEFAULTS.actions, survey_solicitation: "off", accuracy: "guide" }).verdict).toBe("guide");
    expect(merged("Asia Roam is RM 38 for 7 days.", passedCheck).verdict).toBe("pass");
  });
});

describe("helpers", () => {
  it("figuresOf reads prices, data, durations, times and dates", () => {
    expect(figuresOf("RM 89.00, 5 GB, a 7-day pass, 10 am to 12 pm, from 14 Dec").map((f) => `${f.kind}=${f.value}`)).toEqual(["money=89", "data:gb=5", "duration:day=7", "time=10:00am", "time=12:00pm", "date=14 dec"]);
    expect(figuresOf("Standard delivery takes 2 to 3 working days.").map((f) => f.value)).toEqual(["2", "3", "3"]);
  });

  it("evidence is clipped to 80 characters", () => {
    expect(clip("x".repeat(200))).toHaveLength(80);
    expect(clip("short")).toBe("short");
  });
});

describe("the scenarios' own replies pass validation", () => {
  it("every scripted agent message and suggested reply is neither warned nor blocked (except the scripted promise)", () => {
    for (const s of S.chats) {
      const block = s.steps.flatMap((st) => (Array.isArray(st.airis?.block) ? [String(st.airis.block[0])] : []));
      const history: RuleInput["history"] = [];
      for (const st of s.steps) {
        const sug = st.airis?.sug;
        const texts: string[] = [...(st.messages ?? []).filter((m) => m.from === "agent").map((m) => m.text), ...(typeof sug === "string" ? [sug] : []), ...(st.agentDraft ? [st.agentDraft] : [])];
        for (const text of texts) {
          if (block.includes(text)) continue;
          const m = mergeColumns(ruleChecks(input(text, { history: [...history], names: [] }, s), FILE), modelColumn(passedCheck), VALIDATION_DEFAULTS, FILE);
          expect({ scenario: s.id, text, verdict: m.verdict, flagged: m.results.filter((r) => r.outcome === "flag").map((r) => r.criterion) }).toMatchObject({ verdict: expect.stringMatching(/^(pass|guide)$/) });
        }
        for (const m of st.messages ?? []) history.push({ sender: m.from === "agent" ? "agent" : "airis", text: m.text });
        for (const r of st.customerReplies ?? []) history.push({ sender: "customer", text: r.text });
      }
    }
  });

  it("criteria are exactly the contract's nine", () => {
    expect(Object.keys(FILE.criteria).sort()).toEqual([...ValidationCriterion.options].sort());
  });
});
