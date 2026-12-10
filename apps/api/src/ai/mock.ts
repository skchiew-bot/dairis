import type { z } from "zod";
import { stageConfidences, type ChatScenario, type GoldFile, type LiveFile, type SurveyFile } from "@dairis/scenarios";
import { caseCheckFromScenario } from "../airis/caseCheck.js";
import { airisOf, DEFAULTS, parseHandover, scriptedBlock } from "../airis/scripts.js";
import { costRm } from "./prices.js";
import { mockPromptVersion } from "./prompts.js";

/** The system prompt shared by every chat task, in tokens: the stable part of a call is this plus the conversation summary. */
export const STABLE_PROMPT_TOKENS = 110;
import type { AbuseInput, AirisModel, AirisRunResult, AirisTask, EvaluateInput, MessageCheckInput, PlayCustomerInput, PlaybookDraftInput, ScenarioInput, SurveyInsightInput, SurveyReplyInput } from "./types.js";
import { mockPlaybookDraft } from "../gold/draft.js";

/** Unconfirmed-promise phrases the demo policy blocks. */
const PROMISE = /\b(guarantee[ds]?|promise[ds]?|100\s?%)|won[’']?t pay anything|will not pay anything|\bsaya (jamin|janji)\b|\bdijamin\b|保证|承诺/i;
/** Unprofessional agent language the demo policy blocks: dismissive, blaming, insulting or slangy replies. */
const UNPROFESSIONAL = /\b(your problem|not my problem|not my job|your fault|you should have known|stupid|idiots?|dumb|useless|shut up|whatever|figure it out|deal with it|so what|wtf|damn|crap|sucks|bro|dude|lol)\b|can[’']?t be bothered|none of my business/i;
const PROFESSIONAL_REWRITE = "I understand this is frustrating. Let me look into it and explain what we can do next.";
const ABUSE_MARKER = "[abusive language removed]";
const ABUSE_WORDS = /\b(idiots?|stupid|useless|morons?|shut up)\b/i;

/** Fixed prompt overhead per task, so token counts look like a real system prompt plus the input. */
const PROMPT_TOKENS: Record<AirisTask, number> = { handover_summary: 180, message_check: 320, abuse_detect: 150, emotion: 140, suggest_reply: 260, case_check: 380, survey_insight: 240, evaluate: 520, play_customer: 300, survey_reply: 280, playbook_draft: 640, context_analysis: 220, articulate: 300, articulate_custom: 260 };

const norm = (s: string) => s.replace(/[’']/g, "'").replace(/\s+/g, " ").trim().toLowerCase();

export interface MockOptions {
  scenarios: ChatScenario[];
  /** Scripted survey replies and evaluations (surveys.yaml). Without it, survey_insight and evaluate answer from the text alone. */
  surveys?: SurveyFile;
  /** Gold Cases fixtures (gold-cases.yaml): the mock answers playbook_draft from them. */
  gold?: GoldFile;
  /** Live mode personas (live-ewallet.yaml): the Mock plays an e-wallet customer from the persona's openers and mockLines. */
  live?: LiveFile;
  model?: string;
  /** Added to every confidence (the reference mock is slightly more confident). */
  confidenceBoost?: number;
}

/**
 * Mock provider: returns the scripted answer for the chat's scenario step. Pure and deterministic:
 * the same task and input give the same output, tokens, cost and latency every run. No network.
 */
export class MockAirisModel implements AirisModel {
  readonly provider = "mock" as const;
  readonly model: string;
  private boost: number;
  private scenarios: ChatScenario[];
  private surveys?: SurveyFile;
  private gold?: GoldFile;
  private live?: LiveFile;
  /** Summaries already sent (LM6): the first call with a summary writes the cache, later ones read it. */
  private seenSummaries = new Set<string>();

  constructor(opts: MockOptions) {
    this.scenarios = opts.scenarios;
    this.surveys = opts.surveys;
    this.gold = opts.gold;
    this.live = opts.live;
    this.model = opts.model ?? "mock-airis-1";
    this.boost = opts.confidenceBoost ?? 0;
  }

  private scenario(input: ScenarioInput | undefined) {
    return this.scenarios.find((s) => s.id === input?.scenarioId);
  }

  async run<T>(task: AirisTask, input: unknown, schema: z.ZodType<T>): Promise<AirisRunResult<T>> {
    const { output, confidence, exact } = this.answer(task, input);
    const parsed = schema.parse(output);
    const tokensIn = PROMPT_TOKENS[task] + Math.ceil(JSON.stringify(input ?? null).length / 4);
    const tokensOut = 12 + Math.ceil(JSON.stringify(parsed).length / 4);
    const summary = (input as { summary?: unknown } | null)?.summary;
    let tokensCached = 0;
    if (typeof summary === "string") {
      if (this.seenSummaries.has(summary)) tokensCached = Math.min(tokensIn, STABLE_PROMPT_TOKENS + Math.ceil(summary.length / 4));
      else this.seenSummaries.add(summary);
    }
    return {
      output: parsed,
      confidence: Math.min(1, Math.round((confidence + (exact ? 0 : this.boost)) * 100) / 100),
      model: this.model,
      tokensIn,
      tokensOut,
      tokensCached,
      costRm: costRm(this.model, tokensIn, tokensOut, tokensCached),
      latencyMs: 35 + Math.round((tokensIn + tokensOut) / 10),
      promptVersion: mockPromptVersion(task, input),
    };
  }

  private answer(task: AirisTask, input: unknown): { output: unknown; confidence: number; exact?: boolean } {
    const i = (input ?? {}) as ScenarioInput;
    const sc = this.scenario(i);
    switch (task) {
      case "handover_summary":
        return { output: sc ? parseHandover(sc.handoverSummary) : { path: "", summary: "", intent: "", language: "English" }, confidence: 0.97 };
      case "message_check": {
        const text = (input as MessageCheckInput).text ?? "";
        const block = sc ? scriptedBlock(sc) : null;
        // The Mock's own default rewrite says "can't promise", so it must pass its own check or Use Rewrite could never be sent.
        const blocked = (block && norm(block.original) === norm(text)) || (PROMISE.test(text) && norm(text) !== norm(DEFAULTS.rewrite));
        if (!blocked && UNPROFESSIONAL.test(text)) return { output: { result: "blocked", reason: "unprofessional_language", rewrite: PROFESSIONAL_REWRITE }, confidence: 0.95 };
        if (!blocked) return { output: { result: "passed" }, confidence: 0.98 };
        return { output: { result: "blocked", reason: "unconfirmed_promise", rewrite: block?.rewrite ?? DEFAULTS.rewrite }, confidence: 0.96 };
      }
      case "context_analysis": {
        const ca = input as { summary?: string; last?: Array<{ text: string }>; newMessage?: string };
        const fresh = (ca.newMessage ?? ca.last?.at(-1)?.text ?? "").replace(/\s+/g, " ").trim().slice(0, 110);
        const prior = (ca.summary ?? "").trim();
        // Rolling: the older part is trimmed from the front so the summary never grows past 300 characters.
        const joined = [prior, fresh && `Customer: ${fresh}`].filter(Boolean).join(" | ");
        return { output: { summary: joined.length > 300 ? joined.slice(joined.length - 300) : joined, intent: sc ? parseHandover(sc.handoverSummary).intent : "unknown", language: sc ? parseHandover(sc.handoverSummary).language : "English" }, confidence: 0.93 };
      }
      case "abuse_detect": {
        const text = (input as AbuseInput).text ?? "";
        const abusive = text.includes(ABUSE_MARKER) || ABUSE_WORDS.test(text);
        return { output: { abusive, severity: abusive ? (text.includes(ABUSE_MARKER) ? "high" : "low") : "none" }, confidence: 0.95 };
      }
      case "emotion": {
        let emotion = "Neutral";
        if (sc) for (let s = i.step; s >= 0; s--) if (typeof airisOf(sc.steps[s]).emotion === "string") { emotion = airisOf(sc.steps[s]).emotion as string; break; }
        // Live chats: the customer's latest words move the mood (insults make it Angry, thanks make it Satisfied).
        const lastCustomer = sc?.world === "ewallet" ? ((input as { lastCustomer?: string }).lastCustomer ?? "") : "";
        // A chase line (live-ewallet.yaml chase) carries the mood the wait has moved the customer to.
        const chased = sc?.world === "ewallet" && this.live?.chase ? [...this.live.chase.mockLines, this.live.chase.queueLine].find((l) => l.text === lastCustomer) : undefined;
        if (chased) emotion = chased.emotion;
        else if (ABUSE_WORDS.test(lastCustomer)) emotion = "Angry";
        else if (/\b(thanks|thank you)\b/i.test(lastCustomer)) emotion = "Satisfied";
        return { output: { emotion }, confidence: 0.92 };
      }
      case "suggest_reply": {
        // Live chats: the best-matching Sutera Pay article's reply.
        const first = (input as { articles?: Array<{ agentAnswer?: string }> }).articles?.[0]?.agentAnswer;
        if (sc?.world === "ewallet" && first) return { output: { reply: first }, confidence: 0.9 };
        const st = sc?.steps[i.step];
        return { output: { reply: String(airisOf(st).sug ?? st?.agentDraft ?? "") }, confidence: 0.9 };
      }
      case "case_check": {
        if (!sc) return { output: { action: "new", reasons: ["No earlier contacts"], confidence: 0.8, verdict: "New Case", tone: "ok" }, confidence: 0.8 };
        const c = caseCheckFromScenario(sc);
        return { output: c, confidence: c.confidence };
      }
      case "survey_insight":
        return { output: this.insight(input as SurveyInsightInput), confidence: 0.95, exact: true };
      case "evaluate":
        return this.evaluate(input as EvaluateInput);
      case "play_customer": {
        // Free-text mode on the Mock provider: the customer says the scripted line for the current step.
        const pc = input as PlayCustomerInput;
        const persona = sc?.world === "ewallet" ? this.live?.personas.find((p) => p.id === sc.id) : undefined;
        if (persona && pc.chase && this.live?.chase) {
          // The agent went quiet: the YAML chase line for this chase (the last one again past the end), or the queue line.
          const c = this.live.chase;
          return { output: { text: pc.chase.queued ? c.queueLine.text : c.mockLines[Math.min(pc.chase.number - 1, c.mockLines.length - 1)].text }, confidence: 0.9 };
        }
        if (persona) {
          // The first message is the persona's opener; then mockLines in order, and the last one again when they run out.
          if (pc.repliesSoFar <= 0) return { output: { text: persona.openers[0] }, confidence: 0.9 };
          return { output: { text: persona.mockLines[Math.min(pc.repliesSoFar - 1, persona.mockLines.length - 1)] }, confidence: 0.9 };
        }
        const lines = sc?.steps[pc.step]?.customerReplies ?? [];
        const line = lines[pc.repliesSoFar] ?? lines.at(-1);
        return { output: { text: line?.text ?? "Thanks, I will wait for your reply." }, confidence: 0.9 };
      }
      case "survey_reply": {
        // Live: the persona's own survey answer from live-ewallet.yaml (it needs no network). The score comes first, as in the email the customer writes.
        const persona = this.live?.personas.find((p) => p.id === (input as SurveyReplyInput).personaId);
        if (!persona) throw new Error("The mock provider needs a Live persona to answer a survey.");
        return { output: { score: persona.surveyReply.score, text: persona.surveyReply.text }, confidence: 0.9, exact: true };
      }
      case "playbook_draft": {
        if (!this.gold) throw new Error("The mock provider needs the Gold Cases fixtures (gold-cases.yaml) to draft a playbook.");
        const r = mockPlaybookDraft(this.gold, input as PlaybookDraftInput);
        return { output: { draft: r.draft, differences: r.differences }, confidence: r.confidence, exact: true };
      }
      default:
        throw new Error(`The ${task} task is not implemented by the mock provider.`);
    }
  }

  /** Scripted for the surveys in surveys.yaml; a reading of the score and words for any other reply. */
  private insight(i: SurveyInsightInput) {
    const split = (line: string) => ({ level: line.split(":")[0].trim().toLowerCase() as "low" | "medium" | "high", text: line });
    const sv = this.surveys?.surveys.find((v) => v.reply && (v.id === i.surveyId || norm(v.reply) === norm(i.text)));
    if (sv?.reply && sv.score && sv.sentiment && sv.themes && sv.effort) {
      return { score: sv.score, sentiment: sv.sentiment, themes: sv.themes.split(" · "), effort: split(sv.effort) };
    }
    const score = Number(i.text.trim().match(/^[1-5]/)?.[0] ?? 3);
    const sentiment = score >= 4 ? "Positive" : score === 3 ? "Mixed" : "Negative";
    const themes = [/not fixed|still|unresolved/i.test(i.text) ? "Closed but not fixed" : null, /again|repeat|three times/i.test(i.text) ? "Repeat effort across channels" : null, /call ?back|promised/i.test(i.text) ? "Broken promise" : null, /fast|quick/i.test(i.text) ? "Fast resolution" : null, /clear|explain/i.test(i.text) ? "Clear explanation" : null].filter((t): t is string => !!t);
    const effort = score >= 4 ? "Low: one contact, one channel" : score === 3 ? "Medium: two contacts, one channel" : "High: repeat contact likely";
    return { score, sentiment, themes: themes.length ? themes : ["General feedback"], effort: split(effort) };
  }

  /** Scripted confidences and findings for the surveys that have an evaluation in surveys.yaml; a reading of the text for any other. */
  private evaluate(i: EvaluateInput): { output: unknown; confidence: number; exact: boolean } {
    const isReference = this.model !== "mock-airis-1";
    const sv = this.surveys?.surveys.find((v) => v.evaluation && v.id === i.surveyId);
    if (sv?.evaluation) {
      const e = sv.evaluation;
      const confs = stageConfidences(e.conf);
      return { output: { finding: e.finding, rationale: e.why, evidence: e.evidence.split("\n"), recommendation: e.rec, risk: e.risk }, confidence: isReference ? (confs[1] ?? confs[0] ?? 0.9) : (confs[0] ?? 0.9), exact: true };
    }
    const t = i.text;
    const finding = /not fixed|still|unresolved/i.test(t) ? "Incomplete Resolution" : /again|repeat|three times/i.test(t) ? "Repeat Effort" : /call ?back|promised|promise/i.test(t) ? "Communication" : "Service Quality";
    const money = /charged|bill|refund|credit|compensat/i.test(t);
    const rec = money ? "Goodwill credit of RM 30 on the next bill, with a call to confirm the fix." : "Call the customer back within one working day to confirm the fix.";
    const sensitive = /regulator|lawyer|legal|court|ombudsman/i.test(t);
    // Simulated confidences: a clear case stays on the distilled model, a doubtful one needs the reference model, a sensitive one still needs a person.
    const [d, r] = sensitive ? [0.55, 0.7] : (i.score ?? 3) <= 2 ? [0.72, 0.87] : [0.86, 0.9];
    return {
      output: {
        finding,
        rationale: `The customer scored the case ${i.score ?? "low"} of 5. The reply points to ${finding.toLowerCase()}; the case history should be checked against it.`,
        evidence: [`Customer reply: “${t.slice(0, 200)}”`, ...(i.ticketId ? [`Ticket ${i.ticketId}: linked from the survey.`] : [])],
        recommendation: rec,
        risk: money ? "high" : "low",
      },
      confidence: isReference ? r : d,
      exact: true,
    };
  }
}
