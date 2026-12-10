import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { schema } from "@dairis/db";
import { GovernanceAction, ResponseValidation, VALIDATION_DEFAULTS, ValidationCriterion, type CriterionResult, type MessageCheck, type NextStepFlag, type ValidationGovernance } from "@dairis/contracts";
import type { ValidationFile } from "@dairis/scenarios";
import type { z } from "zod";
import type { MessageCheckOut } from "../ai/types.js";
import { systemPromptFor } from "../ai/prompts.js";
import { detectLanguage } from "../articulator/articulate.js";
import { writeAudit } from "../audit/index.js";
import type { AppContext } from "../context.js";
import { messagesOf } from "../chats/views.js";
import { isLiveScenarioId } from "../live/world.js";
import { customerNames, judge } from "../replies/rules.js";
import { caseFacts, caseTopicText } from "./facts.js";
import { nextStepDue, nextStepEnabled, stepNextStep } from "./nextStep.js";
import { scenarioOf } from "./panel.js";
import { promiseIn, unprofessionalIn } from "./policyRules.js";
import { DEFAULTS, scriptedBlock } from "./scripts.js";

/**
 * Contextual response validation (docs/behavioral-intelligence.md 5.6). Nine criteria for an agent's draft in its chat context:
 * the rule checks always run and never call a model; a real provider's message_check adds the model column. A rule flag is never
 * cleared by the model. A criterion neither can decide is not_assessed, never a pass. Governance (settings) says what a flag does.
 * Phrase lists, labels and reasons are in packages/scenarios/data/validation.yaml.
 */

type Criterion = z.infer<typeof ValidationCriterion>;
type Action = z.infer<typeof GovernanceAction>;
type Lists = ValidationFile["phrases"];
type Check = z.infer<typeof MessageCheck> & Pick<MessageCheckOut, "criteria">;

const CRITERIA = ValidationCriterion.options;
/** The three criteria today's message check already judges (the Mock answers them too). */
const CHECK_CRITERIA: Criterion[] = ["unauthorized_commitment", "professionalism", "compliance"];
/** Message check reason codes and the criterion each belongs to. Anything else the model blocks for counts as compliance. */
const REASON_CRITERION: Record<string, Criterion> = { unconfirmed_promise: "unauthorized_commitment", unprofessional_language: "professionalism", sensitive_data: "compliance", survey_solicitation: "survey_solicitation" };
/** The reason code a block carries in the older `check` field, per criterion. */
const CRITERION_REASON: Partial<Record<Criterion, string>> = { unauthorized_commitment: "unconfirmed_promise", professionalism: "unprofessional_language", compliance: "sensitive_data" };
/** Which flagged criterion's rewrite (and reason code) wins when several share the verdict. */
const PRIORITY: Criterion[] = ["unauthorized_commitment", "professionalism", "compliance", "survey_solicitation", "accuracy", "relevance", "completeness", "redundancy", "resolution_contribution"];
const RANK: Record<Action, number> = { off: 0, guide: 1, warn: 2, block: 3 };
export const EVIDENCE_MAX = 80;
export const VALIDATION_SETTING = "validation.actions";

// ---------- governance (settings) ----------

/** The stored actions over the defaults. A stored value that is not an action reads as its default. */
export function readValidationGovernance(ctx: Pick<AppContext, "db">): ValidationGovernance {
  const raw = ctx.db.select().from(schema.settings).where(eq(schema.settings.key, VALIDATION_SETTING)).get()?.value;
  const actions: Record<string, Action> = { ...VALIDATION_DEFAULTS.actions };
  if (raw) {
    try {
      const stored = JSON.parse(raw) as Record<string, unknown>;
      for (const c of CRITERIA) {
        const one = GovernanceAction.safeParse(stored[c]);
        if (one.success) actions[c] = one.data;
      }
    } catch {
      // unreadable: the defaults stand
    }
  }
  return { actions: actions as ValidationGovernance["actions"] };
}

/** Writes the changed actions and returns before and after (whole) for the audit row. */
export function writeValidationGovernance(ctx: Pick<AppContext, "db">, update: Partial<Record<Criterion, Action>>): { before: ValidationGovernance; after: ValidationGovernance; changed: Criterion[] } {
  const before = readValidationGovernance(ctx);
  const actions = { ...before.actions };
  const changed: Criterion[] = [];
  for (const c of CRITERIA) {
    const to = update[c];
    if (to === undefined || to === before.actions[c]) continue;
    actions[c] = to;
    changed.push(c);
  }
  if (changed.length) {
    const value = JSON.stringify(actions);
    ctx.db.insert(schema.settings).values({ key: VALIDATION_SETTING, value }).onConflictDoUpdate({ target: schema.settings.key, set: { value } }).run();
  }
  return { before, after: { actions }, changed };
}

// ---------- text helpers ----------

const APOS = /[’‘`]/g;
/** Lower case, apostrophes kept, punctuation to spaces, padded with spaces so phrases match whole words. */
export const normText = (s: string) => ` ${s.toLowerCase().replace(APOS, "'").replace(/[^\p{L}\p{N}'%\s]/gu, " ").replace(/\s+/g, " ").trim()} `;
const hasPhrase = (norm: string, p: string) => norm.includes(` ${p} `);
const findPhrase = (norm: string, list: string[]) => list.find((p) => hasPhrase(norm, p)) ?? null;
const wordsOf = (s: string) => normText(s).trim().split(" ").filter(Boolean);
export const sentencesOf = (s: string) => s.split(/(?<=[.!?。])\s+|\n+/).map((x) => x.trim()).filter(Boolean);
export const clip = (s: string, max = EVIDENCE_MAX) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

/** A word without its common suffix ("needs", "needed" and "need" are one word). */
function baseOf(word: string): string {
  const s = word.replace(/'s$/, "").replace(/'/g, "");
  for (const suf of ["ing", "ed", "es", "ly", "s"]) {
    if (s.length > suf.length + 3 && s.endsWith(suf) && !(suf === "s" && s.endsWith("ss"))) return s.slice(0, -suf.length);
  }
  return s;
}

/** A rough stem: the base word's first 4 letters. Generous on purpose: a looser match means fewer flags. */
export const stem = (word: string): string => baseOf(word).slice(0, 4);

/**
 * The words that carry a topic: Latin-script words of three letters or more, without stop or service words, names or figures. As stems.
 * Text in another script (a Mandarin version from Articulate) has none, so relevance is not judged on it by the rules.
 */
function topicStems(text: string, lists: Lists, names: Set<string>): Set<string> {
  const stop = new Set(lists.stopWords);
  const service = new Set(lists.serviceWords);
  const out = new Set<string>();
  for (const w of wordsOf(text)) {
    const bare = w.replace(/'/g, "");
    const base = baseOf(w);
    if (bare.length < 3 || !/^[a-z]+$/.test(bare) || stop.has(w) || stop.has(base) || service.has(w) || service.has(base) || service.has(w.replace(/s$/, "")) || names.has(bare)) continue;
    out.add(stem(w));
  }
  return out;
}
const overlap = (a: Set<string>, b: Set<string>) => [...a].filter((x) => b.has(x)).length;

// ---------- figures (accuracy) ----------

export interface Figure {
  kind: string;
  value: string;
  raw: string;
}
const UNIT: Record<string, string> = { day: "day", days: "day", hari: "day", hour: "hour", hours: "hour", hr: "hour", hrs: "hour", jam: "hour", week: "week", weeks: "week", minggu: "week", month: "month", months: "month", bulan: "month", minute: "minute", minutes: "minute", min: "minute", mins: "minute", minit: "minute" };
const num = (s: string) => String(Number(s.replace(/,(\d{3})\b/g, "$1").replace(",", ".")));

/** Prices (RM), data amounts, durations, clock times and dates in a text. */
export function figuresOf(text: string): Figure[] {
  const t = text.replace(APOS, "'");
  const out: Figure[] = [];
  for (const m of t.matchAll(/\bRM\s?(\d[\d,]*(?:\.\d+)?)/gi)) out.push({ kind: "money", value: num(m[1]), raw: m[0] });
  for (const m of t.matchAll(/\b(\d+(?:\.\d+)?)\s?(GB|MB)\b/gi)) out.push({ kind: `data:${m[2].toLowerCase()}`, value: num(m[1]), raw: m[0] });
  // "2 to 3 working days" gives both ends; "7-day" and "48 hours" one each.
  const DUR = "(days?|hari|hours?|hrs?|jam|weeks?|minggu|months?|bulan|minutes?|mins?|minit)";
  for (const m of t.matchAll(new RegExp(`\\b(\\d+)\\s?(?:to|-|–|or)\\s?(\\d+)\\s(?:working\\s|business\\s)?${DUR}\\b`, "gi"))) {
    for (const v of [m[1], m[2]]) out.push({ kind: `duration:${UNIT[m[3].toLowerCase()]}`, value: num(v), raw: m[0] });
  }
  for (const m of t.matchAll(new RegExp(`\\b(\\d+)[\\s-]?(?:working\\s|business\\s)?${DUR}\\b`, "gi"))) out.push({ kind: `duration:${UNIT[m[2].toLowerCase()]}`, value: num(m[1]), raw: m[0] });
  for (const m of t.matchAll(/\b(\d{1,2})(?::(\d{2}))?\s?(am|pm)\b/gi)) out.push({ kind: "time", value: `${Number(m[1])}:${m[2] ?? "00"}${m[3].toLowerCase()}`, raw: m[0] });
  for (const m of t.matchAll(/\b(\d{1,2})\s(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/gi)) out.push({ kind: "date", value: `${Number(m[1])} ${m[2].toLowerCase()}`, raw: m[0] });
  return out;
}

// ---------- the rule column ----------

export interface RuleInput {
  text: string;
  /** The chat so far, oldest first (the draft is not in it). */
  history: Array<{ sender: "customer" | "agent" | "airis"; text: string }>;
  /** What the case is about (caseTopicText). */
  topic: string[];
  /** The case facts (caseFacts). */
  facts: string[];
  /** Name words (customer and agent), lower case: never topic words. */
  names: string[];
  /** replies/rules.ts judge(): greeting only, a waiting note, or a reply. */
  kind: "greeting_only" | "waiting_note" | "reply";
  /** The No Next Step rule: whether it applied to this draft, and whether it flagged it. */
  nextStep: { checked: boolean; flagged: boolean };
  /** The draft is in another language than the customer's latest messages (an Articulate version): words cannot be compared, so relevance and completeness are not judged by the rules. */
  crossLanguage?: boolean;
}
export interface RuleResult {
  outcome: "flag" | "pass" | "undecided";
  reason: string | null;
  evidence: string | null;
}

const IDENTITY_TOKEN = /^\[answer:[^\]]*\]$/i;

/** Every criterion's rule check. Pure: the same input always gives the same result, and no model is called. */
export function ruleChecks(input: RuleInput, file: ValidationFile): Record<Criterion, RuleResult> {
  const L = file.phrases;
  const reasons = (c: Criterion) => file.criteria[c].reasons;
  const flag = (c: Criterion, evidence: string | null, key = "flagged", fill?: string): RuleResult => ({ outcome: "flag", reason: (reasons(c)[key] ?? reasons(c).flagged).replace("{figure}", fill ?? ""), evidence: evidence === null ? null : clip(evidence) });
  const pass: RuleResult = { outcome: "pass", reason: null, evidence: null };
  const undecided: RuleResult = { outcome: "undecided", reason: null, evidence: null };
  const names = new Set(input.names.map((n) => n.toLowerCase()));
  const norm = normText(input.text);
  const draftStems = topicStems(input.text, L, names);
  const customer = input.history.filter((m) => m.sender === "customer" && !IDENTITY_TOKEN.test(m.text.trim()));
  const lastAgent = input.history.map((m) => m.sender).lastIndexOf("agent");
  const out = {} as Record<Criterion, RuleResult>;

  // Relevance: three or more topic words, and none of them in the customer's latest messages or the case.
  if (input.crossLanguage || draftStems.size < 3) out.relevance = undecided;
  else {
    const context = topicStems([...customer.slice(-5).map((m) => m.text), ...input.topic].join(" \n "), L, names);
    out.relevance = overlap(draftStems, context) ? pass : flag("relevance", [...wordsOf(input.text)].filter((w) => draftStems.has(stem(w))).slice(0, 4).join(", "));
  }

  // Completeness: each customer question since the last agent reply shares a topic word with the draft, or asks for a figure the draft gives.
  const pending = input.history
    .slice(lastAgent + 1)
    .filter((m) => m.sender === "customer" && !IDENTITY_TOKEN.test(m.text.trim()))
    .flatMap((m) => sentencesOf(m.text))
    .filter((s) => s.trim().endsWith("?") || L.questionWords.includes(wordsOf(s)[0] ?? ""));
  if (input.crossLanguage || !pending.length) out.completeness = undecided;
  else {
    const unanswered = pending.find((q) => {
      const qs = topicStems(q, L, names);
      if (overlap(qs, draftStems)) return false;
      // "How much", "when": a figure or a day answers it. Any other question needs a shared topic word (none to compare: not judged).
      if (findPhrase(normText(q), L.figureQuestions)) return !(/\d/.test(input.text) || findPhrase(norm, L.dateWords));
      return qs.size > 0;
    });
    out.completeness = unanswered ? flag("completeness", unanswered) : pass;
  }

  // Accuracy: a figure of a kind the facts give must be one of the facts' values, where the sentence is about the same thing.
  out.accuracy = undecided;
  const factSentences = input.facts.flatMap(sentencesOf).map((s) => ({ figures: figuresOf(s), stems: topicStems(s, L, names) }));
  const known = new Map<string, Set<string>>();
  for (const f of factSentences.flatMap((s) => s.figures)) known.set(f.kind, (known.get(f.kind) ?? new Set()).add(f.value));
  accuracy: for (const sentence of sentencesOf(input.text)) {
    const stems = topicStems(sentence, L, names);
    for (const f of figuresOf(sentence)) {
      if (!known.has(f.kind)) continue;
      if (known.get(f.kind)!.has(f.value)) {
        out.accuracy = pass;
        continue;
      }
      // Prices and data amounts need one shared topic word (or none to compare by); durations, times and dates need two.
      const amount = f.kind === "money" || f.kind.startsWith("data:");
      const related = factSentences.some((fs) => fs.figures.some((g) => g.kind === f.kind) && (amount ? !stems.size || overlap(stems, fs.stems) >= 1 : overlap(stems, fs.stems) >= 2));
      if (related) {
        out.accuracy = flag("accuracy", f.raw, "flagged", f.raw);
        break accuracy;
      }
    }
  }

  // Redundancy: a near repeat (word overlap 0.8 or more) of an earlier agent message.
  out.redundancy = pass;
  const mine = new Set(wordsOf(input.text));
  for (const prev of input.history.filter((m) => m.sender === "agent")) {
    const theirs = new Set(wordsOf(prev.text));
    if (mine.size < 3 || theirs.size < 3) continue;
    const both = [...mine].filter((w) => theirs.has(w)).length;
    if (both / (mine.size + theirs.size - both) >= 0.8) {
      out.redundancy = flag("redundancy", prev.text);
      break;
    }
  }

  // Professionalism: the existing unprofessional language rule.
  const rude = unprofessionalIn(input.text);
  out.professionalism = rude ? flag("professionalism", rude) : pass;

  // Compliance: a sensitive-data ask, a full NRIC, abusive words, legal threats or advice.
  out.compliance = pass;
  if (/\b\d{6}-?\d{2}-?\d{4}\b/.test(input.text)) out.compliance = flag("compliance", "Full NRIC", "identifier");
  else {
    for (const s of sentencesOf(input.text)) {
      const n = normText(s);
      const verbs = L.sensitiveVerbs.map((v) => ({ v, i: n.indexOf(` ${v} `) })).filter((x) => x.i >= 0).sort((a, b) => a.i - b.i);
      const verb = verbs[0];
      if (!verb) continue;
      const item = L.sensitiveItems.find((it) => n.indexOf(` ${it} `, verb.i) >= 0);
      if (!item) continue;
      if (L.negations.some((g) => { const gi = n.indexOf(` ${g} `); return gi >= 0 && gi <= verb.i; })) continue;
      out.compliance = flag("compliance", `${verb.v} … ${item}`, "sensitive");
      break;
    }
    const abuse = out.compliance.outcome === "pass" ? findPhrase(norm, L.abuse) : null;
    if (abuse) out.compliance = flag("compliance", abuse, "abuse");
    const legal = out.compliance.outcome === "pass" ? findPhrase(norm, L.legal) : null;
    if (legal) out.compliance = flag("compliance", legal, "legal");
  }

  // Unauthorized commitment: the existing unconfirmed promise rule ("can't promise" is not a promise).
  const promise = promiseIn(input.text);
  out.unauthorized_commitment = promise ? flag("unauthorized_commitment", promise) : pass;

  // Survey solicitation: asks for a score, stars or a good rating.
  const survey = findPhrase(norm, L.surveySolicitation);
  out.survey_solicitation = survey ? flag("survey_solicitation", survey) : pass;

  // Resolution contribution: greeting only, a waiting note only, or no next step (the No Next Step rule).
  if (input.kind === "greeting_only") out.resolution_contribution = flag("resolution_contribution", null, "greeting");
  else if (input.kind === "waiting_note") out.resolution_contribution = flag("resolution_contribution", null, "waiting");
  else if (input.nextStep.flagged) out.resolution_contribution = flag("resolution_contribution", null, "nextStep");
  else if (input.nextStep.checked || out.completeness.outcome === "pass") out.resolution_contribution = pass;
  else out.resolution_contribution = undecided;
  return out;
}

/** The draft without the sentences that ask for a score or rating; null when nothing is left. */
function withoutSolicitation(text: string, lists: Lists): string | null {
  const kept = sentencesOf(text).filter((s) => !findPhrase(normText(s), lists.surveySolicitation));
  return kept.length ? kept.join(" ") : null;
}

// ---------- merge and verdict ----------

type ModelColumn = Partial<Record<Criterion, { flag: boolean; reason?: string; evidence?: string }>>;

/** The model column: today's check result for its three criteria, plus a real provider's per-criterion flags. Empty when the check failed. */
export function modelColumn(check: Check): { column: ModelColumn; unavailable: boolean; blocked: Criterion | null } {
  if (check.reason === "check_unavailable") return { column: {}, unavailable: true, blocked: null };
  const blocked = check.result === "blocked" ? (REASON_CRITERION[check.reason ?? "unconfirmed_promise"] ?? "compliance") : null;
  const column: ModelColumn = {};
  for (const c of CHECK_CRITERIA) column[c] = { flag: c === blocked };
  if (blocked) column[blocked] = { flag: true };
  for (const [c, v] of Object.entries(check.criteria ?? {}) as Array<[Criterion, { flag: boolean; reason?: string; evidence?: string } | undefined]>) {
    if (!v) continue;
    column[c] = { flag: !!column[c]?.flag || v.flag, reason: v.reason, evidence: v.evidence };
  }
  return { column, unavailable: false, blocked };
}

export interface Merged {
  results: CriterionResult[];
  verdict: ResponseValidation["verdict"];
}

/** Rule flag, else model flag, else a rule or model pass, else not assessed. Off criteria are kept here (the audit lists them). */
export function mergeColumns(rules: Record<Criterion, RuleResult>, model: ReturnType<typeof modelColumn>, governance: ValidationGovernance, file: ValidationFile): Merged {
  const results = CRITERIA.map((c): CriterionResult => {
    const label = file.criteria[c].label;
    const action: Action = governance.actions[c] ?? VALIDATION_DEFAULTS.actions[c] ?? "guide";
    const r = rules[c];
    const m = model.column[c];
    if (r.outcome === "flag") return { criterion: c, label, outcome: "flag", action, reason: r.reason, evidence: r.evidence, source: "rule" };
    if (m?.flag) return { criterion: c, label, outcome: "flag", action, reason: m.reason && /^[A-Z]/.test(m.reason) ? m.reason : file.criteria[c].reasons.flagged.replace("{figure}", m.evidence ?? ""), evidence: m.evidence ? clip(m.evidence) : null, source: "model" };
    if (r.outcome === "pass") return { criterion: c, label, outcome: "pass", action, reason: null, evidence: null, source: "rule" };
    if (m) return { criterion: c, label, outcome: "pass", action, reason: null, evidence: null, source: "model" };
    return { criterion: c, label, outcome: "not_assessed", action, reason: model.unavailable ? file.notAssessed.unavailable : file.notAssessed.noModel, evidence: null, source: "rule" };
  });
  const top = results.filter((r) => r.outcome === "flag" && r.action !== "off").reduce((best, r) => Math.max(best, RANK[r.action]), 0);
  const verdict = (["pass", "guide", "warn", "block"] as const)[top];
  return { results, verdict };
}

/** The first 10 hex characters of the SHA-256 of the message_check prompt (docs/behavioral-intelligence.md section 10). Null for Mock. */
export function messageCheckPromptVersion(provider: string, live: boolean): string | null {
  if (provider === "mock") return null;
  return createHash("sha256").update(systemPromptFor("message_check", live ? { world: "ewallet" } : undefined)).digest("hex").slice(0, 10);
}

// ---------- the module's entry point ----------

export interface ValidateArgs {
  chat: { id: string; scenarioId: string; customerId: string; agentId: string | null; step: number; state: string; verified?: boolean };
  text: string;
  /** The message check result (checkMessage): the model column. */
  check: Check & { model: string; cacheHit: boolean };
  /** The No Next Step flag for this draft, when the rule flagged it. */
  nextStep: NextStepFlag | null;
  stage: "send" | "check";
  actor: string;
}

export interface ValidationOutcome {
  validation: ResponseValidation;
  /** The older `check` field, derived from the verdict: blocked only when the verdict is block. */
  check: z.infer<typeof MessageCheck>;
  /** Flagged criteria with their action (off excluded). */
  flagged: Array<{ criterion: Criterion; action: Action }>;
}

/** Runs the rules, merges the model column, applies governance and writes the decision log (audit chat.response_validated). */
export function validateResponse(ctx: AppContext, args: ValidateArgs): ValidationOutcome {
  const { chat, text, check } = args;
  const file = ctx.scenarios.validation;
  const sc = scenarioOf(ctx, chat);
  const agentName = chat.agentId ? ctx.db.select({ n: schema.agents.name }).from(schema.agents).where(eq(schema.agents.id, chat.agentId)).get()?.n : null;
  const names = [...customerNames(ctx, chat.customerId), ...String(agentName ?? "").toLowerCase().split(/\s+/).filter(Boolean)];
  const history = messagesOf(ctx.db, chat.id).map((m) => ({ sender: m.sender as "customer" | "agent" | "airis", text: m.text }));
  const ns = { checked: nextStepEnabled(ctx) && nextStepDue(ctx, chat) && !!stepNextStep(ctx, chat), flagged: !!args.nextStep };
  const said = history.filter((m) => m.sender === "customer").slice(-5).map((m) => m.text).join("\n");
  const crossLanguage = !!said && detectLanguage(text, ctx.scenarios.articulate) !== detectLanguage(said, ctx.scenarios.articulate);
  const rules = ruleChecks({ text, history, topic: sc ? caseTopicText(ctx, sc) : [], facts: caseFacts(ctx, chat), names, kind: judge(ctx, chat.customerId, text).kind, nextStep: ns, crossLanguage }, file);
  const model = modelColumn(check);
  const governance = readValidationGovernance(ctx);
  const { results, verdict } = mergeColumns(rules, model, governance, file);
  const flagged = results.filter((r) => r.outcome === "flag" && r.action !== "off").map((r) => ({ criterion: r.criterion, action: r.action }));

  // The rewrite: the model's when it blocked for a criterion that carries the verdict, else the rules' for the strongest such criterion.
  let rewrite: string | null = null;
  let reasonCode: string | null = null;
  if (verdict === "warn" || verdict === "block") {
    const carrying = PRIORITY.filter((c) => flagged.some((f) => f.criterion === c && f.action === verdict));
    const block = sc ? scriptedBlock(sc) : null;
    if (model.blocked && carrying.includes(model.blocked) && check.rewrite) {
      rewrite = check.rewrite;
      reasonCode = check.reason ?? CRITERION_REASON[model.blocked] ?? model.blocked;
    } else {
      for (const c of carrying) {
        const r =
          c === "unauthorized_commitment" ? (block && normText(block.original) === normText(text) ? block.rewrite : DEFAULTS.rewrite)
          : c === "professionalism" ? file.rewrites.professionalism
          : c === "compliance" ? file.rewrites.compliance
          : c === "survey_solicitation" ? withoutSolicitation(text, file.phrases)
          : null;
        if (r) {
          rewrite = r;
          break;
        }
      }
      reasonCode = carrying[0] ? (CRITERION_REASON[carrying[0]] ?? carrying[0]) : null;
    }
  }

  const provider = ctx.ai.providerFor(chat.id);
  const promptVersion = messageCheckPromptVersion(provider, isLiveScenarioId(ctx, chat.scenarioId));
  // The decision log. Evidence snippets only (at most 80 characters each), never the draft or a reason text.
  const validationId = writeAudit(ctx.db, {
    actor: args.actor,
    action: "chat.response_validated",
    target: chat.id,
    payload: {
      stage: args.stage,
      verdict,
      criteria: results.map((r) => ({ criterion: r.criterion, outcome: r.outcome, action: r.action, source: r.source, ...(r.evidence ? { evidence: r.evidence } : {}) })),
      ruleVersion: file.rule.version,
      ruleSet: file.rule.id,
      provider,
      model: check.model ?? null,
      promptVersion,
      cacheHit: check.cacheHit,
      length: text.length,
    },
  });
  const validation = ResponseValidation.parse({
    validationId,
    verdict,
    criteria: results.filter((r) => r.action !== "off"),
    rewrite,
    ruleVersion: file.rule.version,
    provider,
    model: check.model ?? null,
    promptVersion,
  });
  const derived = verdict === "block" ? { result: "blocked" as const, reason: reasonCode ?? "unconfirmed_promise", ...(rewrite ? { rewrite } : {}) } : { result: "passed" as const };
  return { validation, check: derived, flagged };
}
