import { asc, eq, sql } from "drizzle-orm";
import { schema } from "@dairis/db";
import { AgentBrief, AssistGoldCase, PlaybookRun, type ChecklistItemState, type GoldReference, type KnowledgeArticleRef, type World } from "@dairis/contracts";
import { redact, writeAudit } from "../audit/index.js";
import { HttpError, type AppContext } from "../context.js";
import { parseHandover } from "../airis/scripts.js";
import { stateOf, type ChatState } from "../airis/state.js";
import { nameOf } from "./people.js";
import { goldInfo, sourceLabelOf } from "./lookup.js";
import { allPlaybooks, type PbInfo } from "./playbooks.js";
import { categories, labels, scenarioByIntent, scenarioByPersona } from "./taxonomy.js";
import { articleRefIn, teamIn, worldTag } from "./scope.js";
import { articlesForChat } from "../live/enrich.js";
import { livePersonaOf } from "../live/world.js";

type ChatRow = typeof schema.chats.$inferSelect;
type Signal = { kind: "identity_verified" | "case_opened" | "agent_confirms" } | { kind: "customer_said" | "agent_said"; any: string[] };
interface RawItem {
  id: string;
  text: string;
  kind: "check" | "step" | "decision";
  section: "verify" | "step";
  detail: string | null;
  doneLabel: string | null;
  articleId: string | null;
  branches: Array<{ when: string; then: string }>;
  signal: Signal;
  stp: boolean;
}
interface Content {
  categoryId: string;
  scenarioId: string;
  title: string;
  goldCaseIds: string[];
  appliesWhen: string;
  verify: Array<{ id: string; text: string; signal: Signal; detail?: string | null; doneLabel?: string | null; articleId?: string | null }>;
  steps: Array<{ id: string; text: string; kind: "step" | "decision"; branches: Array<{ when: string; then: string }>; signal: Signal; stpCandidate: boolean; detail?: string | null; doneLabel?: string | null; articleId?: string | null }>;
  escalateWhen: string;
  closeWhen: string;
  notice?: string | null;
  teamScope: string[];
}
export interface Classification {
  categoryId: string;
  scenarioId: string;
  label: string;
  basis: string | null;
}

const EVIDENCE_CHARS = 80;

/** Curly quotes and dashes become plain ones, case is folded, so "I’m" matches "i'm". */
const fold = (s: string) => s.replace(/[‘’‛]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, "-").replace(/\s+/g, " ").toLowerCase();
const cut = (s: string) => (s.length > EVIDENCE_CHARS ? `${s.slice(0, EVIDENCE_CHARS - 1)}…` : s);

export const playbookKey = (playbookId: string, version: number) => `${playbookId}:v${version}`;

/** A knowledge article reference in one world (the Simulator's articles by default; Live reads the Sutera Pay knowledge base). */
export const articleRef = (ctx: AppContext, id: string | null | undefined, world: World = "telco"): KnowledgeArticleRef | null => articleRefIn(ctx, world, id);

/** The assigned agent's team in the chat's world: a Live chat is served by the Live team (Sutera Pay Care). */
const teamOf = (ctx: AppContext, chat: ChatRow) => {
  const t = chat.agentId ? ctx.db.select({ t: schema.agents.team }).from(schema.agents).where(eq(schema.agents.id, chat.agentId)).get()?.t : undefined;
  return t === undefined ? undefined : teamIn(ctx, chat.world, t);
};

function messagesOf(ctx: AppContext, chatId: string) {
  return ctx.db.select({ sender: schema.messages.sender, text: schema.messages.text }).from(schema.messages).where(eq(schema.messages.chatId, chatId)).orderBy(asc(schema.messages.sentAt), asc(sql`rowid`)).all();
}

/**
 * Deterministic classification. The newest customer message holding any scenario cue decides; the scenario with the most cue hits in it wins,
 * ties go to the handover intent's category, then taxonomy order. With no cue anywhere, the handover intent's scenario; with neither, null.
 */
export function classify(ctx: AppContext, chat: ChatRow, state: ChatState, handoverText: string, customerMessages?: string[]): Classification | null {
  const intent = state.handover?.intent || parseHandover(handoverText).intent;
  const byIntent = intent ? scenarioByIntent(ctx, intent) : null;
  const all = categories(ctx).flatMap((c) => c.scenarios.map((s) => ({ c, s })));
  const msgs = customerMessages ?? messagesOf(ctx, chat.id).filter((m) => m.sender === "customer").map((m) => m.text);
  for (const text of [...msgs].reverse()) {
    const f = fold(text);
    const scored = all.map((x) => ({ ...x, hits: x.s.cues.filter((q) => f.includes(fold(q))).length })).filter((x) => x.hits > 0);
    if (!scored.length) continue;
    const top = Math.max(...scored.map((x) => x.hits));
    const tied = scored.filter((x) => x.hits === top);
    const win = tied.find((x) => x.c.id === byIntent?.category.id) ?? tied[0];
    return { categoryId: win.c.id, scenarioId: win.s.id, label: win.s.classification, basis: `Customer said: "${cut(text.trim())}"` };
  }
  return byIntent ? { categoryId: byIntent.category.id, scenarioId: byIntent.scenario.id, label: byIntent.scenario.classification, basis: null } : null;
}

/**
 * Live (Sutera Pay): a chat is classified by its persona, which sits in one Sutera Pay scenario (gold-cases-sutera-pay.yaml). Always strong,
 * with no quoted basis. Kept apart from classify(), so nothing else that reads the Simulator classification changes.
 */
export function classifyLive(ctx: AppContext, chat: ChatRow): Classification | null {
  const hit = scenarioByPersona(ctx, chat.scenarioId);
  return hit ? { categoryId: hit.category.id, scenarioId: hit.scenario.id, label: hit.scenario.classification, basis: null } : null;
}
const classifyIn = (ctx: AppContext, chat: ChatRow, state: ChatState, handoverText: string) => (chat.world === "ewallet" ? classifyLive(ctx, chat) : classify(ctx, chat, state, handoverText));

/** The playbook for a scenario: newest approved, not suspended, with the team in scope, in the chat's world. */
export function playbookFor(ctx: AppContext, scenarioId: string, team: string | undefined, world: World = "telco"): PbInfo | undefined {
  if (!team) return undefined;
  return allPlaybooks(ctx, world)
    .filter((p) => p.live && !p.suspendedReason && (p.live.content as Content).scenarioId === scenarioId && (p.live.content as Content).teamScope.includes(team))
    .sort((a, b) => (b.live!.decidedAt ?? "").localeCompare(a.live!.decidedAt ?? "") || b.header.id.localeCompare(a.header.id))[0];
}

/** A live, in-scope playbook by id, or undefined (not approved, suspended, other team, or the chat has no agent). */
export function openablePlaybook(ctx: AppContext, id: string, team: string | undefined, world: World = "telco"): PbInfo | undefined {
  const p = allPlaybooks(ctx, world).find((x) => x.header.id === id);
  if (!p?.live || p.suspendedReason || !team || !(p.live.content as Content).teamScope.includes(team)) return undefined;
  return p;
}

const firstHit = (messages: string[], words: string[]) => {
  const needles = words.map(fold).filter(Boolean);
  return messages.find((m) => needles.some((n) => fold(m).includes(n)));
};

const rawItems = (c: Content): RawItem[] => [
  ...c.verify.map((v): RawItem => ({ id: v.id, text: v.text, kind: "check", section: "verify", detail: v.detail ?? null, doneLabel: v.doneLabel ?? null, articleId: v.articleId ?? null, branches: [], signal: v.signal, stp: false })),
  ...c.steps.map((s): RawItem => ({ id: s.id, text: s.text, kind: s.kind, section: "step", detail: s.detail ?? null, doneLabel: s.doneLabel ?? null, articleId: s.articleId ?? null, branches: s.branches.map((b) => ({ when: b.when, then: b.then })), signal: s.signal, stp: s.stpCandidate })),
];

/** Signals Daisy can read from one chat. Only quoted evidence of 80 characters is ever returned, never stored. */
function signalsOf(ctx: AppContext, chat: ChatRow, state: ChatState, key: string) {
  const msgs = messagesOf(ctx, chat.id);
  return {
    verified: chat.verified,
    caseTicket: state.openedCase?.ticketId ?? (chat.section === "ended" ? (state.close?.ticketId ?? null) : null),
    customer: msgs.filter((m) => m.sender === "customer").map((m) => m.text),
    agent: msgs.filter((m) => m.sender === "agent").map((m) => m.text),
    confirmed: state.playbook[key] ?? {},
  };
}

/** Only system data or the agent completes an item. customer_said gives a suggestion and nothing more. */
function runItems(ctx: AppContext, c: Content, s: ReturnType<typeof signalsOf>, world: World): ChecklistItemState[] {
  const raw = rawItems(c);
  const states = raw.map((r) => {
    const confirmed = s.confirmed[r.id];
    const sig = r.signal;
    let done: { doneBy: "system" | "agent"; evidence: string | null } | null = null;
    let suggestion: string | null = null;
    if (sig.kind === "identity_verified") done = s.verified ? { doneBy: "system", evidence: "Identity verified · 3 of 3 checks" } : null;
    else if (sig.kind === "case_opened") done = s.caseTicket ? { doneBy: "system", evidence: `Case ${s.caseTicket} opened` } : null;
    else if (sig.kind === "agent_said") {
      const hit = firstHit(s.agent, sig.any);
      done = hit ? { doneBy: "system", evidence: `In your sent reply: "${cut(hit.trim())}"` } : null;
    } else {
      if (sig.kind === "customer_said") {
        const hit = firstHit(s.customer, sig.any);
        suggestion = hit ? `Customer said: "${cut(hit.trim())}"` : null;
      }
      if (confirmed) done = { doneBy: "agent", evidence: suggestion };
    }
    // A decision is always the agent's, whatever signal the playbook carries.
    if (r.kind === "decision" && (sig.kind === "identity_verified" || sig.kind === "case_opened" || sig.kind === "agent_said")) done = confirmed ? { doneBy: "agent", evidence: null } : null;
    return { done, suggestion, confirmed };
  });
  const nextIdx = states.findIndex((x) => !x.done);
  return raw.map((r, i): ChecklistItemState => {
    const st = states[i];
    const sig = r.signal.kind;
    const needs = r.kind === "decision" || sig === "agent_confirms" || sig === "customer_said";
    return {
      id: r.id,
      number: i + 1,
      section: r.section,
      text: r.text,
      kind: r.kind,
      detail: r.detail,
      article: articleRef(ctx, r.articleId, world),
      branches: r.branches,
      status: st.done ? "done" : i === nextIdx ? (needs ? "confirm" : "next") : "pending",
      doneBy: st.done?.doneBy ?? null,
      evidence: st.done?.evidence ?? null,
      suggestion: st.done ? null : st.suggestion,
      chosenBranch: r.kind === "decision" && st.confirmed ? st.confirmed.branch : null,
      needsAgentConfirmation: needs,
      checkSource: sig === "identity_verified" || sig === "case_opened" || sig === "agent_said" ? "system" : sig === "customer_said" ? "conversation" : "agent",
      stpCandidate: r.stp,
    };
  });
}

const approvedInScope = (ctx: AppContext, id: string, team: string | undefined, world: World) => {
  const g = goldInfo(ctx, id, world);
  return g?.live && team && (g.live.content.teamScope as string[]).includes(team) ? g : null;
};

const reference = (g: NonNullable<ReturnType<typeof goldInfo>>): GoldReference => ({
  goldCaseId: g.header.id,
  version: g.live!.version,
  title: g.live!.content.title,
  sourceType: g.header.sourceType!,
  sourceLabel: sourceLabelOf(g.header.sourceType, g.header.sourceRef),
  realCase: g.header.sourceType !== "authored_example",
});

/**
 * What has actually happened in this chat, short and in sentence case: identity check, the case opened, and the replies the agent has sent.
 * Read from chat state and the delivered messages, never from a scenario. extra holds items already listed (the playbook's own done labels).
 */
export function happenedSoFar(ctx: AppContext, chat: ChatRow, state: ChatState, extra: string[] = []): string[] {
  const out = [...extra];
  const has = (label: string) => out.some((x) => x.toLowerCase() === label.toLowerCase());
  const add = (label: string) => { if (!has(label)) out.push(label); };
  if (chat.verified) add("Identity verified");
  const c = state.openedCase;
  if (c && !out.some((x) => x.includes(c.ticketId))) add(c.action === "reopen" ? `Case ${c.ticketId} reopened` : c.action === "follow_up" ? `Attached to case ${c.ticketId}` : `Case ${c.ticketId} opened`);
  const replies = messagesOf(ctx, chat.id).filter((m) => m.sender === "agent").length;
  if (replies) out.push(replies === 1 ? "Reply sent" : `${replies} replies sent`);
  return out;
}

/**
 * AirisPanel.brief for every panel: Now / So Far / Next, the recommended article and at most one playbook.
 * airis is the panel's own next step (task title, else next agent action), used when no playbook applies.
 */
export function buildBrief(ctx: AppContext, chat: ChatRow, state: ChatState, opts: { handoverText: string; briefTopics?: Record<string, string>; airisNext: string | null }): AgentBrief {
  const world = chat.world;
  const live = world === "ewallet";
  const cls = classifyIn(ctx, chat, state, opts.handoverText);
  const team = teamOf(ctx, chat);
  const scenario = cls ? categories(ctx, world).flatMap((c) => c.scenarios).find((s) => s.id === cls.scenarioId) : undefined;
  const pb = cls ? playbookFor(ctx, cls.scenarioId, team, world) : undefined;
  let playbook: AgentBrief["playbook"] = null;
  let playbookDone: string[] = [];
  let next: AgentBrief["next"] = opts.airisNext ? { text: opts.airisNext, source: "airis" } : null;
  let key: string | null = null;
  if (pb?.live && cls) {
    const c = pb.live.content as Content;
    key = playbookKey(pb.header.id, pb.live.version);
    const items = runItems(ctx, c, signalsOf(ctx, chat, state, key), world);
    const raw = rawItems(c);
    playbookDone = items.flatMap((it, i) => (it.status === "done" ? [raw[i].doneLabel ?? raw[i].text] : []));
    const current = items.find((i) => i.status !== "done");
    if (current) next = { text: current.text, source: "playbook" };
    playbook = {
      playbookId: pb.header.id,
      version: pb.live.version,
      title: c.title,
      goldCaseCount: c.goldCaseIds.filter((id) => approvedInScope(ctx, id, team, world)).length,
      progress: { done: items.filter((i) => i.status === "done").length, of: items.length },
    };
  }
  // Live (Sutera Pay): Now is the persona's topic, and the article is the best-matching Sutera Pay policy article; the playbook is Sutera Pay's own.
  const persona = live ? livePersonaOf(ctx, chat.scenarioId) : undefined;
  const liveArticle = live ? articlesForChat(ctx, chat, 1)[0] : undefined;
  return AgentBrief.parse({
    now: live ? (persona?.label ?? "Understanding the conversation") : (cls && opts.briefTopics?.[cls.scenarioId]) || cls?.label || "Understanding the conversation",
    soFar: happenedSoFar(ctx, chat, state, playbookDone),
    next,
    classification: cls ? { categoryId: cls.categoryId, scenarioId: cls.scenarioId, label: cls.label, strength: "strong", basis: cls.basis } : null,
    article: live ? (liveArticle ? { id: liveArticle.id, title: liveArticle.title, version: 1, approvedAt: ctx.scenarios.kb.approvedAt } : null) : articleRef(ctx, scenario?.articleId),
    playbook,
    recommendationKey: playbook ? key : null,
  });
}

/** GET /v1/chats/{id}/playbooks/{playbookId}. */
export function playbookRun(ctx: AppContext, chat: ChatRow, playbookId: string, handoverText: string): PlaybookRun {
  const world = chat.world;
  const team = teamOf(ctx, chat);
  const pb = openablePlaybook(ctx, playbookId, team, world);
  if (!pb?.live) throw new HttpError(404, "This playbook is not available");
  const state = stateOf(chat);
  const c = pb.live.content as Content;
  const items = runItems(ctx, c, signalsOf(ctx, chat, state, playbookKey(pb.header.id, pb.live.version)), world);
  const cls = classifyIn(ctx, chat, state, handoverText);
  const applies = cls?.scenarioId === c.scenarioId;
  const lab = labels(ctx, c.categoryId, c.scenarioId, world);
  return PlaybookRun.parse({
    chatId: chat.id,
    playbookId: pb.header.id,
    version: pb.live.version,
    title: c.title,
    ...lab,
    appliesWhen: c.appliesWhen,
    applies,
    appliesNote: applies ? null : `This playbook may no longer apply. Airis now reads the conversation as: ${cls?.label ?? "not yet clear"}.`,
    notice: c.notice ?? null,
    items,
    current: items.find((i) => i.status !== "done") ?? null,
    progress: { done: items.filter((i) => i.status === "done").length, of: items.length },
    escalateWhen: c.escalateWhen,
    closeWhen: c.closeWhen,
    references: c.goldCaseIds.flatMap((id) => {
      const g = approvedInScope(ctx, id, team, world);
      return g ? [reference(g)] : [];
    }),
    automationAuthorised: false,
  });
}

/** GET /v1/chats/{id}/gold-cases/{goldCaseId}: approved, in team scope, redacted again on the way out. Audited gold_case.viewed. */
export function assistGoldCase(ctx: AppContext, chat: ChatRow, goldCaseId: string, handoverText: string): AssistGoldCase {
  const world = chat.world;
  const team = teamOf(ctx, chat);
  const g = approvedInScope(ctx, goldCaseId, team, world);
  if (!g) throw new HttpError(404, "This Gold Case is not available");
  const c = g.live!.content;
  const state = stateOf(chat);
  const cls = classifyIn(ctx, chat, state, handoverText);
  const pb = cls ? playbookFor(ctx, cls.scenarioId, team, world) : undefined;
  const scenarioArticle = (id: string) => categories(ctx, world).flatMap((x) => x.scenarios).find((s) => s.id === id)?.articleId;
  const article = articleRef(ctx, (pb?.live ? scenarioArticle((pb.live.content as Content).scenarioId) : null) ?? scenarioArticle(c.scenarioId), world);
  const lab = labels(ctx, c.categoryId, c.scenarioId, world);
  const rd = (s: string) => redact(s) as string;
  writeAudit(ctx.db, { actor: chat.agentId ?? "unassigned", action: "gold_case.viewed", target: goldCaseId, payload: { chatId: chat.id, goldCaseId, version: g.live!.version, ...worldTag(world) } });
  return AssistGoldCase.parse({
    ...reference(g),
    ...lab,
    appliesWhen: rd(c.appliesWhen),
    recommendedHandling: rd(c.recommendedHandling),
    exampleContent: c.exampleContent ? rd(c.exampleContent) : null,
    highlightedTurns: ((g.live!.extra.highlightedTurns ?? []) as Array<{ id: string; time: string; who: string; text: string }>).map((t) => ({ ...t, text: rd(t.text) })),
    approvedBy: g.live!.decidedBy ? nameOf(ctx, g.live!.decidedBy) : "",
    approvedAt: g.live!.decidedAt ?? "",
    policyNote: article ? `Use the current approved article for policy and pricing: ${article.title}.` : "Use the current approved article for policy and pricing.",
    article,
  });
}
