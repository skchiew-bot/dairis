import { z } from "zod";
import { SimNric, SimPhone } from "./simIdentity.js";
import { StepNextStep, nextStepMissing } from "./nextStep.js";
import type { ChatScenario } from "./index.js";

/**
 * Live mode (docs/live-ewallet.md): Sutera Pay, a fictional Malaysian e-wallet. The files are live-ewallet.yaml (brand, names, personas)
 * and kb-sutera-pay.yaml (the fictional knowledge base). Everything here is pure: the API supplies the random numbers and the clock.
 */

const EMOTIONS = ["Angry", "Frustrated", "Disappointed", "Concerned", "Neutral", "Reassured", "Satisfied", "Pleased", "Happy"] as const;
export const PERSONA_TYPES = ["abusive", "inquiry", "waiver"] as const;

/**
 * Customer history (docs/live-ewallet.md, Customer History): the earlier contacts and DEMO- tickets a Live customer of this persona already has.
 * Fictional. Times are relative (how long before the customer arrives). Ticket ids sit in the Live history range DEMO-9xxxxx, which no other
 * ticket uses; when a second customer of the same persona arrives, the API gives that customer the next free id in the range.
 */
export const LIVE_HISTORY_TICKET = /^DEMO-9\d{5}$/;
/** How long before the customer arrives: minutes, hours or days, such as "10m", "6h" or "122d". */
export const Ago = z.string().regex(/^\d+(\.\d+)?[mhd]$/, 'use minutes, hours or days, such as "10m", "6h" or "122d"');
const UNIT_MS = { m: 60_000, h: 3_600_000, d: 86_400_000 } as const;
export const agoMs = (ago: string): number => Number(ago.slice(0, -1)) * UNIT_MS[ago.slice(-1) as keyof typeof UNIT_MS];
export const LiveHistoryTicket = z.object({
  id: z.string().regex(LIVE_HISTORY_TICKET),
  status: z.enum(["open", "resolved", "disputed"]),
  category: z.string().min(1),
  /** How the Agent Brief lists an open ticket. */
  title: z.string().min(1),
  opened: Ago,
  /** Required for a resolved or disputed ticket, absent for an open one. */
  closed: Ago.optional(),
});
export const LiveHistoryContact = z.object({
  ago: Ago,
  channel: z.string().min(1),
  summary: z.string().min(1),
  /** The id of one of this persona's history tickets. */
  ticket: z.string().optional(),
});
export const LiveHistory = z.object({
  /** The Customer Journey headline. */
  headline: z.string().min(1),
  contacts: z.array(LiveHistoryContact).min(1),
  tickets: z.array(LiveHistoryTicket).default([]),
});
export type LiveHistory = z.infer<typeof LiveHistory>;

/** The case action a Case Check verdict names: the same rule the API reads ("Reopened Case" is reopen, "Follow-Up" is follow_up, anything else new). */
export const caseActionOfVerdict = (verdict: string): "new" | "reopen" | "follow_up" => (/reopen/i.test(verdict) ? "reopen" : /follow/i.test(verdict) ? "follow_up" : "new");

export const LivePersona = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  type: z.enum(PERSONA_TYPES),
  weight: z.number().positive(),
  emotion: z.enum(EMOTIONS).default("Neutral"),
  tier: z.enum(["Basic", "Verified"]),
  goal: z.string().min(1),
  temperament: z.string().min(1),
  facts: z.array(z.string().min(1)).min(1),
  kbArticles: z.array(z.string().min(1)).min(1),
  caseCheck: z.object({ verdict: z.string(), tone: z.string(), explanation: z.string() }),
  /** No Next Step in Live (docs/next-step-audit-trail.md): the same shape as a Simulator step's nextStep, from this persona's facts and KB articles only. */
  nextStep: StepNextStep,
  /** More Chat Actions in Live: Agent Types a Technical Reply (Demo). Jargon-heavy but true to this persona's facts and articles, so the Articulator AI flags it. */
  technicalDraft: z.string().min(1),
  handoverSummary: z.string().min(1),
  lastConversation: z.string().min(1),
  openers: z.array(z.string().min(1)).length(3),
  mockLines: z.array(z.string().min(1)).min(6),
  /** The customer's answer to the Caira survey on the Mock provider, and the fallback when the model cannot answer: score 1 to 5 and the words after it. */
  surveyReply: z.object({ score: z.number().int().min(1).max(5), text: z.string().min(10) }),
  /** Earlier contacts and tickets, created in the local database when a customer of this persona arrives. Absent: no earlier contact (New Case). */
  history: LiveHistory.optional(),
});
export type LivePersona = z.infer<typeof LivePersona>;

export const LiveFile = z.object({
  brand: z.object({ name: z.string(), team: z.string(), agentSignature: z.string(), wallet: z.string(), verifyQuestion: z.string().min(10), closeLabels: z.object({ resolved: z.string().min(1), notResolved: z.string().min(1), abusePolicy: z.string().min(1) }),
    /** Caira's survey in Live: its own sender address (so each world's mailbox only holds its own replies), the email (Subject line, blank line, body; {first} and {case} are filled in) and the held reason. */
    survey: z.object({ from: z.string().email(), ask: z.string().min(20), heldReason: z.string().min(10), sent: z.string().min(10) }),
    /** WhatsApp Cost in Live: the fictional business number (000 block) and the copy shown with the measured figures. */
    whatsapp: z.object({ id: z.string().min(1), name: z.string().min(1), number: z.string().regex(/-000\d? \d{4}$/, "simulated business numbers use the 000 block"), source: z.string().min(10), noBaseline: z.string().min(10), empty: z.string().min(10), noInvoice: z.string().min(10), noInvoiceLabel: z.string().min(3) }),
  }),
  names: z.array(z.object({ group: z.string(), given: z.array(z.string().min(1)).min(1), family: z.array(z.string().length(1)).min(1) })).min(1),
  personas: z.array(LivePersona).min(1),
  /** When the agent goes quiet the Live customer chases (apps/api/src/live/chase.ts). Mock lines carry the mood they move the chat to. */
  chase: z.object({
    firstAfterSeconds: z.number().int().min(10).max(3600),
    everySeconds: z.number().int().min(10).max(3600),
    max: z.number().int().min(1).max(5),
    mockLines: z.array(z.object({ text: z.string().min(1), emotion: z.enum(["Angry", "Frustrated", "Disappointed", "Concerned", "Neutral"]) })).min(1),
    queueLine: z.object({ text: z.string().min(1), emotion: z.enum(["Angry", "Frustrated", "Disappointed", "Concerned", "Neutral"]) }),
  }),
});
export type LiveFile = z.infer<typeof LiveFile>;

export const KbArticle = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  summary: z.string().min(1),
  keywords: z.array(z.string().min(1)).min(1),
  body: z.array(z.string().min(1)).min(1),
  agentAnswer: z.string().min(1),
});
export type KbArticle = z.infer<typeof KbArticle>;
export const KbFile = z.object({ caption: z.string().min(1), owner: z.string().min(1), approvedAt: z.preprocess((v) => (v instanceof Date ? v.toISOString().slice(0, 10) : v), z.string()), articles: z.array(KbArticle).min(1) });
export type KbFile = z.infer<typeof KbFile>;

/** One line per problem: personas must cite real articles, persona ids must be unique, and the weights must give about 25, 40 and 35 percent. */
export function liveIssues(live: LiveFile, kb: KbFile): string[] {
  const issues: string[] = [];
  const known = new Set(kb.articles.map((a) => a.id));
  if (known.size !== kb.articles.length) issues.push("kb-sutera-pay.yaml: article ids must be unique");
  if (new Set(live.personas.map((p) => p.id)).size !== live.personas.length) issues.push("live-ewallet.yaml: persona ids must be unique");
  for (const p of live.personas) for (const id of p.kbArticles) if (!known.has(id)) issues.push(`live-ewallet.yaml: persona ${p.id} cites unknown article ${id}`);
  for (const p of live.personas) {
    const ns = p.nextStep;
    if (nextStepMissing(ns.verified.insert, ns)) issues.push(`live-ewallet.yaml: persona ${p.id} nextStep.verified.insert does not satisfy its own mustMention`);
    if (!nextStepMissing(ns.demoDraft, ns)) issues.push(`live-ewallet.yaml: persona ${p.id} nextStep.demoDraft must miss the next step`);
    if (/\b(guarantee[ds]?|promise[ds]?|100\s?%)/i.test(ns.verified.insert)) issues.push(`live-ewallet.yaml: persona ${p.id} nextStep.verified.insert makes a promise the message check would block`);
    if (nextStepMissing(p.technicalDraft, ns)) issues.push(`live-ewallet.yaml: persona ${p.id} technicalDraft must cover the next step, so only the Articulator AI flags it`);
    if (/\b(guarantee[ds]?|promise[ds]?|100\s?%)/i.test(p.technicalDraft)) issues.push(`live-ewallet.yaml: persona ${p.id} technicalDraft makes a promise the message check would block`);
    const cited = /KB-SP-\d+/.exec(ns.verified.source)?.[0];
    if (!cited || !p.kbArticles.includes(cited)) issues.push(`live-ewallet.yaml: persona ${p.id} nextStep.verified.source must cite one of its own articles (${p.kbArticles.join(", ")})`);
  }
  if (!/^Subject:.*\{case\}/m.test(live.brand.survey.ask)) issues.push("live-ewallet.yaml: brand.survey.ask must start with a Subject line that holds {case}");
  for (const p of live.personas) if (/^\s*\d/.test(p.surveyReply.text)) issues.push(`live-ewallet.yaml: persona ${p.id} surveyReply.text must not start with the score (it is added)`);
  issues.push(...historyIssues(live));
  const total = live.personas.reduce((a, p) => a + p.weight, 0);
  for (const [type, want] of [["abusive", 25], ["inquiry", 40], ["waiver", 35]] as const) {
    const share = (live.personas.filter((p) => p.type === type).reduce((a, p) => a + p.weight, 0) / total) * 100;
    if (Math.abs(share - want) > 5) issues.push(`live-ewallet.yaml: ${type} personas are ${share.toFixed(0)} percent of the weight, expected about ${want}`);
  }
  return issues;
}

/**
 * Customer history checks: ticket ids unique across every persona, contacts cite this persona's own tickets, every ticket comes from a contact,
 * closed dates fit the status, and the verdict matches the history: a reopen names a closed (resolved or disputed) ticket, a follow-up an open one,
 * and a persona without history can only be a New Case. Any ticket id the explanation names must be one of the persona's own.
 */
function historyIssues(live: LiveFile): string[] {
  const issues: string[] = [];
  const all = live.personas.flatMap((p) => p.history?.tickets.map((t) => t.id) ?? []);
  for (const id of new Set(all)) if (all.filter((x) => x === id).length > 1) issues.push(`live-ewallet.yaml: history ticket ${id} is used more than once`);
  for (const p of live.personas) {
    const at = `live-ewallet.yaml: persona ${p.id}`;
    const tickets = new Map((p.history?.tickets ?? []).map((t) => [t.id, t]));
    for (const c of p.history?.contacts ?? []) if (c.ticket && !tickets.has(c.ticket)) issues.push(`${at} history contact cites unknown ticket ${c.ticket}`);
    for (const t of tickets.values()) {
      if (!p.history!.contacts.some((c) => c.ticket === t.id)) issues.push(`${at} history ticket ${t.id} is not cited by any contact`);
      if (t.status === "open" && t.closed !== undefined) issues.push(`${at} history ticket ${t.id} is open, so it has no closed time`);
      if (t.status !== "open" && (t.closed === undefined || agoMs(t.closed) > agoMs(t.opened))) issues.push(`${at} history ticket ${t.id} is ${t.status}, so it needs a closed time no earlier than its opened time`);
    }
    const action = caseActionOfVerdict(p.caseCheck.verdict);
    const named = p.caseCheck.explanation.match(/DEMO-\d+/g) ?? [];
    for (const id of named) if (!tickets.has(id)) issues.push(`${at} caseCheck names ${id}, which is not one of its history tickets`);
    const verdictLine = p.caseCheck.explanation.split("\n").map((l) => l.trim()).find((l) => /^Verdict:/i.test(l)) ?? "";
    const linked = tickets.get(verdictLine.match(/DEMO-\d{6}/)?.[0] ?? "");
    if (action === "reopen" && (!linked || linked.status === "open")) issues.push(`${at} caseCheck is a reopen, so its Verdict line must name a closed (resolved or disputed) history ticket`);
    if (action === "follow_up" && (!linked || linked.status !== "open")) issues.push(`${at} caseCheck is a follow-up, so its Verdict line must name an open history ticket`);
  }
  return issues;
}

// ---------- identities ----------

export interface LiveIdentity {
  fullName: string;
  maskedName: string;
  initials: string;
  nricFull: string;
  nricMasked: string;
  phoneFull: string;
  phoneMasked: string;
  email: string;
  replyPace: "fast" | "normal" | "slow";
}

const pick = <T,>(list: readonly T[], rand: () => number): T => list[Math.min(list.length - 1, Math.floor(rand() * list.length))];
const int = (rand: () => number, lo: number, hi: number) => lo + Math.min(hi - lo, Math.floor(rand() * (hi - lo + 1)));
const pad = (n: number, len: number) => String(n).padStart(len, "0");
const PHONE_PREFIX = [1, 2, 3, 6, 7, 8, 9];
const PLACE_OF_BIRTH = [18, 19, 20] as const;

/** Values already in use, so a new customer never repeats a name, phone number or NRIC. Phones and NRICs are compared by digits. */
export interface Taken {
  names: Set<string>;
  phones: Set<string>;
  nrics: Set<string>;
}
const digitsOf = (s: string) => s.replace(/\D/g, "");

/** A fictional Malaysian customer. NRIC place of birth is 18, 19 or 20 and the phone number is in the 000 block. */
export function generateIdentity(live: Pick<LiveFile, "names">, rand: () => number, taken: Taken = { names: new Set(), phones: new Set(), nrics: new Set() }): LiveIdentity {
  let fullName = "";
  let group = live.names[0];
  let given = "";
  let family = "";
  for (let i = 0; i < 100; i++) {
    group = pick(live.names, rand);
    given = pick(group.given, rand);
    family = pick(group.family, rand);
    fullName = `${given} ${family}.`;
    if (!taken.names.has(fullName)) break;
  }
  const first = given.split(" ")[0];
  let nricFull = "";
  for (let i = 0; i < 100; i++) {
    const yy = int(rand, 62, 104) % 100;
    nricFull = `${pad(yy, 2)}${pad(int(rand, 1, 12), 2)}${pad(int(rand, 1, 28), 2)}-${pick(PLACE_OF_BIRTH, rand)}-${pad(int(rand, 0, 9999), 4)}`;
    if (!taken.nrics.has(digitsOf(nricFull))) break;
  }
  const prefix = pick(PHONE_PREFIX, rand);
  let phoneFull = "";
  let last4 = "";
  for (let i = 0; i < 200; i++) {
    last4 = pad(int(rand, 0, 9999), 4);
    phoneFull = `+60 1${prefix}-000 ${last4}`;
    if (!taken.phones.has(digitsOf(phoneFull))) break;
  }
  const slug = `${given}.${family}`.toLowerCase().replace(/[^a-z.]+/g, "");
  return {
    fullName,
    maskedName: `${first[0]}${"•".repeat(Math.max(1, first.length - 1))} ${family}.`,
    initials: `${first[0]}${family}`,
    nricFull,
    nricMasked: `${nricFull.slice(0, 9)}-••••`,
    phoneFull,
    phoneMasked: `+60 1${prefix}-••• ${last4}`,
    email: `${slug}.${last4}@example.com`,
    replyPace: pick(["fast", "normal", "normal", "slow"] as const, rand),
  };
}

/** Problems with one generated identity: the checks the Simulator scenarios pass too. Empty means valid. */
export function identityIssues(i: LiveIdentity): string[] {
  const issues: string[] = [];
  if (!SimNric.safeParse(i.nricFull).success) issues.push(`NRIC ${i.nricMasked} does not use place of birth code 18, 19 or 20`);
  if (!SimPhone.safeParse(i.phoneFull).success) issues.push(`phone ${i.phoneMasked} is not in the 000 block`);
  if (!/^\+60 1\d-000 \d{4}$/.test(i.phoneFull)) issues.push(`phone ${i.phoneMasked} is not +60 1X-000 ####`);
  if (!/^\d{6}-\d{2}-\d{4}$/.test(i.nricFull)) issues.push(`NRIC ${i.nricMasked} is not YYMMDD-PB-####`);
  if (!i.nricMasked.endsWith("-••••") || i.nricMasked.slice(0, 9) !== i.nricFull.slice(0, 9)) issues.push("masked NRIC does not match");
  if (!i.phoneMasked.endsWith(i.phoneFull.slice(-4)) || !i.phoneMasked.includes("•••")) issues.push("masked phone does not match");
  if (!/@example\.com$/.test(i.email)) issues.push("email must end with @example.com");
  const month = Number(i.nricFull.slice(2, 4));
  const day = Number(i.nricFull.slice(4, 6));
  if (month < 1 || month > 12 || day < 1 || day > 31) issues.push("NRIC birth date is not a date");
  return issues;
}

/** One persona by weight. rand returns a number from 0 up to (not including) 1. */
export function pickPersona(live: Pick<LiveFile, "personas">, rand: () => number): LivePersona {
  const total = live.personas.reduce((a, p) => a + p.weight, 0);
  let r = rand() * total;
  for (const p of live.personas) {
    r -= p.weight;
    if (r < 0) return p;
  }
  return live.personas[live.personas.length - 1];
}

export const accountLabel = (live: Pick<LiveFile, "brand">, p: Pick<LivePersona, "tier">) => `${live.brand.wallet} · ${p.tier} Tier`;

const TOKENS = ["[Answer: date of birth]", "[Answer: NRIC last 4]", "[Answer: phone number]"];

/**
 * The scripted-chat shape the step engine reads, built for one Live customer. There is one step with the customer's opener, and the three
 * identity answers sit as tokens in a second step so Airis can verify them like in Simulator mode. The first step offers the agent
 * Verify Identity, and the second posts the brand's verifyQuestion from live-ewallet.yaml. Both carry `sug` so the Suggested Reply
 * (the top article's answer) keeps coming after verification. No script reads it for any other chat text.
 */
export function liveScenario(live: Pick<LiveFile, "brand">, p: LivePersona, i: LiveIdentity, ticketIds: Record<string, string> = {}): ChatScenario {
  // A customer's history tickets can carry other ids than the YAML (the next free one, for a second customer of the same persona).
  const real = (text: string) => text.replace(/DEMO-\d+/g, (id) => ticketIds[id] ?? id);
  const openTickets = (p.history?.tickets ?? []).filter((t) => t.status === "open").map((t) => ({ id: real(t.id), title: t.title }));
  return {
    id: p.id,
    world: "ewallet",
    chatId: "",
    customer: {
      fullName: i.fullName,
      maskedName: i.maskedName,
      initials: i.initials,
      phoneMasked: i.phoneMasked,
      phoneFull: i.phoneFull,
      nricMasked: i.nricMasked,
      nricFull: i.nricFull,
      account: { Account: live.brand.wallet, Tier: p.tier },
      accountNo: "",
      email: i.email,
      replyPace: i.replyPace,
    },
    inquiryTopic: p.label,
    needsVerify: true,
    arrivesAt: "",
    closeLabel: live.brand.closeLabels.resolved,
    handoverSummary: p.handoverSummary,
    handoverContext: { openTickets, lastConversation: real(p.lastConversation) },
    queue: live.brand.team,
    journey: { headline: p.history?.headline ?? "No earlier contacts", contacts: [{ date: "Today", channel: "WhatsApp", summary: p.label }] },
    caseCheck: { ...p.caseCheck, explanation: real(p.caseCheck.explanation) },
    surveyOnClose: { status: "Sent by Email", tone: "ok", explanation: live.brand.survey.sent },
    steps: [
      { step: 0, trigger: "chat_assigned", nextAgentAction: "Verify Identity", customerReplies: [{ from: "customer", text: p.openers[0] }], airis: { emotion: p.emotion, sug: "" }, api: "", nextStep: p.nextStep },
      { step: 1, trigger: "agent_action", nextAgentAction: "Use Suggested Reply", messages: [{ from: "airis" as const, text: live.brand.verifyQuestion, tag: "Airis to Customer · Verify Identity" }], customerReplies: TOKENS.map((text) => ({ from: "customer_token" as const, text })), airis: { emotion: p.emotion, sug: "" }, api: "", nextStep: p.nextStep },
    ],
  };
}

// ---------- knowledge base matching ----------

const fold = (s: string) => s.replace(/[‘’‛]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, " ").toLowerCase();

/**
 * The articles that fit what the customer just said, best first. A keyword counts once per article when it appears in the text (rules only, no model).
 * The persona's own articles break ties, in their listed order, and stand in when nothing matches, so the first article is always the persona's.
 */
export function matchArticles(kb: Pick<KbFile, "articles">, customerMessages: string[], preferred: string[], n = 2): KbArticle[] {
  const text = fold(customerMessages.join(" \n "));
  const scored = kb.articles.map((a, index) => {
    const hits = a.keywords.filter((k) => text.includes(fold(k))).length;
    const pref = preferred.indexOf(a.id);
    return { a, hits, pref: pref < 0 ? 99 : pref, index };
  });
  const best = Math.max(0, ...scored.map((s) => s.hits));
  return scored
    .sort((x, y) => (best > 0 ? y.hits - x.hits : 0) || x.pref - y.pref || x.index - y.index)
    .slice(0, n)
    .map((s) => s.a);
}
