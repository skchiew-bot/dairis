import { and, asc, eq, gte, inArray, sql } from "drizzle-orm";
import { schema } from "@dairis/db";
import type { InteractionEffort, PacingSettings, PendingParty, StruggleAssessment, WaitSpan } from "@dairis/contracts";
import type { AppContext } from "../context.js";
import { stateOf } from "../airis/state.js";
import { readChatTiming } from "../chats/timing.js";
import { readPacingSettings } from "../chats/pacingSettings.js";
import { sendPausedUntil } from "../chats/sendPause.js";
import { computeWait, isCustomerFacing, reminderTagPattern, waitLevelOf, type Wait } from "../chats/waiting.js";
import { classify } from "../gold/brief.js";
import { categories } from "../gold/taxonomy.js";
import { findScenario } from "../live/world.js";
import { clip, deriveFocusSessions, deriveTabStates, focusSpan, totalMs, union, type ActionPoint, type DerivedSession, type RawSignal, type ResponsePoint, type TabState } from "./derive.js";
import { effortBreakdown, waitSpans, type WaitingSetRow } from "./effort.js";
import { evaluateStruggle, noStruggle, toAssessment, type FocusNorm, type StruggleFacts, type StruggleResult } from "./struggle.js";
import { readActivitySettings } from "./settings.js";

/**
 * Everything Agent Activity reads for one world at one moment, loaded once: chats, messages, the audit rows on those chats, the focus
 * signals and the sessions derived from them. Nothing derived is stored; every figure is worked out from here.
 */

export type ChatRow = typeof schema.chats.$inferSelect;
type MessageRow = typeof schema.messages.$inferSelect;
type AuditRow = typeof schema.auditEvents.$inferSelect;
type AgentRow = typeof schema.agents.$inferSelect;
export type World = "telco" | "ewallet";

/**
 * Confirmed API actions: the audit rows a person's own work on a chat writes (the actor is that person, the target the chat).
 * Send (every outcome of pressing Send, and the hold actions), draft check, verify, articulate, inquiry and the waiting switch.
 */
export const CONFIRMED_ACTIONS = [
  "chat.message_sent",
  "chat.message_held",
  "chat.message_blocked",
  "chat.message_debounced",
  "chat.next_step_flagged",
  "chat.next_step_overridden",
  "chat.greeting_warned",
  "chat.greeting_blocked",
  "chat.hold_sent",
  "chat.hold_cancelled",
  "chat.draft_checked",
  "chat.action.verify_identity",
  "chat.action.request_authorisation",
  "articulator.articulated",
  "articulator.version_kept",
  "articulator.version_used",
  "chat.account_search",
  "chat.inquiry_added",
  "chat.inquiry_selected",
  "chat.waiting_set",
] as const;
const CONFIRMED = new Set<string>(CONFIRMED_ACTIONS);
/** Drafts stopped by Message Check or No Next Step. */
export const BLOCKED_DRAFT_ACTIONS = new Set(["chat.message_blocked", "chat.next_step_flagged"]);
const CLOSE_ACTIONS = new Set(["chat.closed", "chat.closed_no_response"]);

/** "Today" is since local midnight of the server's own clock (the API process's time zone), so the day turns over where the API runs. */
export function startOfToday(now: Date): number {
  const d = new Date(now.getTime());
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

const payloadOf = (raw: string | null): Record<string, unknown> => {
  try {
    return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

export interface Snapshot {
  ctx: AppContext;
  world: World;
  now: Date;
  nowMs: number;
  dayStart: number;
  cfg: AppContext["scenarios"]["agentActivity"];
  trackingEnabled: boolean;
  agentNudges: boolean;
  sendPauseSec: number;
  agentWaitAlertMin: number;
  pacing: PacingSettings;
  tag: RegExp;
  people: Map<string, AgentRow>;
  chats: ChatRow[];
  chatById: Map<string, ChatRow>;
  names: Map<string, string>;
  messages: Map<string, MessageRow[]>;
  audits: Map<string, AuditRow[]>;
  closes: Map<string, string>;
  assignedAt: Map<string, string | null>;
  inquiries: Map<string, number>;
  sessions: DerivedSession[];
  tabs: TabState[];
  waits: Map<string, Wait>;
  /** Worked out on first use: each chat's wait spans, and its Gold Case category (null: none). */
  spanCache: Map<string, WaitSpan[]>;
  categoryCache: Map<string, string | null>;
}

const group = <T>(rows: T[], key: (r: T) => string | null) => {
  const m = new Map<string, T[]>();
  for (const r of rows) {
    const k = key(r);
    if (k === null) continue;
    let list = m.get(k);
    if (!list) m.set(k, (list = []));
    list.push(r);
  }
  return m;
};

/** Loads one world at `now`. Signals are read from local midnight (or the oldest open chat, if older). */
export function buildSnapshot(ctx: AppContext, world: World, now: Date): Snapshot {
  const db = ctx.db;
  const cfg = ctx.scenarios.agentActivity;
  const settings = readActivitySettings(ctx);
  const timing = readChatTiming(ctx);
  const tag = reminderTagPattern(ctx.scenarios.reminders.tag);
  const nowMs = now.getTime();
  const dayStart = startOfToday(now);

  const chats = db.select().from(schema.chats).where(eq(schema.chats.world, world)).orderBy(asc(schema.chats.createdAt), sql`rowid`).all();
  const ids = chats.map((c) => c.id);
  const people = new Map(db.select().from(schema.agents).all().map((a) => [a.id, a]));
  const names = new Map(db.select({ id: schema.customers.id, name: schema.customers.nameMasked }).from(schema.customers).all().map((c) => [c.id, c.name]));
  const messages = group(ids.length ? db.select().from(schema.messages).where(inArray(schema.messages.chatId, ids)).orderBy(asc(schema.messages.sentAt), sql`rowid`).all() : [], (m) => m.chatId);
  const auditRows = ids.length ? db.select().from(schema.auditEvents).where(inArray(schema.auditEvents.target, ids)).orderBy(asc(schema.auditEvents.at), sql`rowid`).all() : [];
  const audits = group(auditRows, (a) => a.target);
  const inquiries = new Map(
    (ids.length ? db.select({ chatId: schema.chatInquiries.chatId, n: sql<number>`count(*)` }).from(schema.chatInquiries).where(inArray(schema.chatInquiries.chatId, ids)).groupBy(schema.chatInquiries.chatId).all() : []).map((r) => [r.chatId, r.n]),
  );

  // Close times: the close audit row, else (an ended chat with no row) its last message or its creation.
  const closes = new Map<string, string>();
  for (const c of chats) {
    if (c.section !== "ended") continue;
    const row = [...(audits.get(c.id) ?? [])].reverse().find((a) => CLOSE_ACTIONS.has(a.action));
    closes.set(c.id, row?.at ?? messages.get(c.id)?.at(-1)?.sentAt ?? c.createdAt);
  }

  // Assignment times: the earliest record that names the chat as assigned (the webhook that assigned it, Airis's step 0, an agent going
  // Available, or a close that freed a slot). A chat with an agent but no record (inserted directly) counts as assigned at creation.
  const assignedFrom = new Map<string, string>();
  const note = (chatId: string, at: string) => {
    const cur = assignedFrom.get(chatId);
    if (!cur || at < cur) assignedFrom.set(chatId, at);
  };
  const statusRows = db.select().from(schema.auditEvents).where(eq(schema.auditEvents.action, "agent.status_changed")).all();
  for (const a of [...auditRows, ...statusRows]) {
    const p = payloadOf(a.payload);
    if (a.action === "webhook.message_received" && typeof p.assignedTo === "string" && a.target) note(a.target, a.at);
    else if (a.action === "airis.step_run" && p.trigger === "chat_assigned" && a.target) note(a.target, a.at);
    if (Array.isArray(p.assignedChatIds) && (a.action === "agent.status_changed" || CLOSE_ACTIONS.has(a.action))) for (const id of p.assignedChatIds) if (typeof id === "string") note(id, a.at);
  }
  const assignedAt = new Map<string, string | null>(chats.map((c) => [c.id, assignedFrom.get(c.id) ?? (c.agentId ? c.createdAt : null)]));

  const openCreated = chats.filter((c) => c.section !== "ended").map((c) => Date.parse(c.createdAt)).filter(Number.isFinite);
  const fromIso = new Date(Math.min(dayStart, ...openCreated)).toISOString();
  const signals: RawSignal[] = db
    .select()
    .from(schema.focusSignals)
    .where(and(eq(schema.focusSignals.world, world), gte(schema.focusSignals.at, fromIso)))
    .orderBy(asc(schema.focusSignals.at), sql`rowid`)
    .all()
    .map((s) => ({ personId: s.personId, tabId: s.tabId, surface: s.surface, kind: s.kind, chatId: s.chatId, at: s.at }));
  const actions: ActionPoint[] = auditRows.filter((a) => CONFIRMED.has(a.action) && a.target && people.has(a.actor)).map((a) => ({ personId: a.actor, chatId: a.target!, at: a.at }));
  const responses: ResponsePoint[] = [
    ...[...messages.values()].flat().filter((m) => m.sender === "agent").map((m) => ({ chatId: m.chatId, at: m.sentAt })),
    ...auditRows.filter((a) => a.action === "chat.message_held" && a.target).map((a) => ({ chatId: a.target!, at: a.at })),
  ];
  const deriveInput = {
    signals,
    actions,
    responses,
    closes: Object.fromEntries(closes),
    now,
    activeWindowSec: cfg.tracking.activeWindowSec,
    staleAfterSec: cfg.tracking.staleAfterSec,
    people: Object.fromEntries([...people.values()].map((p) => [p.id, { name: p.name, role: p.role }])),
    channels: Object.fromEntries(chats.map((c) => [c.id, c.channel])),
  };
  const waits = new Map(chats.map((c) => [c.id, computeWait(c, messages.get(c.id) ?? [], tag, stateOf(c).waitSet)]));
  return {
    ctx,
    world,
    now,
    nowMs,
    dayStart,
    cfg,
    trackingEnabled: settings.trackingEnabled,
    agentNudges: settings.agentNudges,
    sendPauseSec: timing.sendPauseSec,
    agentWaitAlertMin: timing.agentWaitAlertMin,
    pacing: readPacingSettings(ctx),
    tag,
    people,
    chats,
    chatById: new Map(chats.map((c) => [c.id, c])),
    names,
    messages,
    audits,
    closes,
    assignedAt,
    inquiries,
    sessions: deriveFocusSessions(deriveInput),
    tabs: deriveTabStates(deriveInput),
    waits,
    spanCache: new Map(),
    categoryCache: new Map(),
  };
}

export const isOpenChat = (c: Pick<ChatRow, "agentId" | "section">) => !!c.agentId && c.section !== "ended";
export const customerNameOf = (snap: Snapshot, chatId: string) => {
  const c = snap.chatById.get(chatId);
  return c ? (snap.names.get(c.customerId) ?? c.customerId) : chatId;
};
export const personNameOf = (snap: Snapshot, id: string | null) => (id ? (snap.people.get(id)?.name ?? id) : "");

const PARTIES = new Set<unknown>(["agent", "customer", "internal", "external"]);

/**
 * The chat's switch changes: chat.waiting_set rows (set by hand) and chat.pending_party_detected rows (Airis read the party from the
 * agent's reply; the switch starts at that reply's time, docs/behavioral-intelligence.md 5.4).
 */
export function waitingSetsOf(snap: Snapshot, chat: ChatRow): WaitingSetRow[] {
  const msgs = snap.messages.get(chat.id) ?? [];
  return (snap.audits.get(chat.id) ?? []).flatMap((a): WaitingSetRow[] => {
    const p = payloadOf(a.payload);
    if (a.action === "chat.waiting_set") return [{ at: a.at, on: PARTIES.has(p.waitingOn) ? (p.waitingOn as PendingParty) : "agent", cleared: p.cleared === true }];
    if (a.action === "chat.pending_party_detected" && (p.party === "internal" || p.party === "external")) return [{ at: msgs.find((m) => m.id === p.messageId)?.sentAt ?? a.at, on: p.party, cleared: false }];
    return [];
  });
}

/** The chat's wait timeline (worked out once per snapshot). */
export function waitSpansOf(snap: Snapshot, chat: ChatRow): WaitSpan[] {
  let spans = snap.spanCache.get(chat.id);
  if (!spans) {
    const msgs = snap.messages.get(chat.id) ?? [];
    spans = waitSpans({
      firstCustomerAt: msgs.find((m) => m.sender === "customer")?.sentAt ?? null,
      createdAt: chat.createdAt,
      assignedAt: snap.assignedAt.get(chat.id) ?? null,
      endedAt: chat.section === "ended" ? (snap.closes.get(chat.id) ?? null) : null,
      messages: msgs,
      waitingSets: waitingSetsOf(snap, chat),
      reminderTag: snap.tag,
      now: snap.now,
    });
    snap.spanCache.set(chat.id, spans);
  }
  return spans;
}

/** The chat's Gold Case category id, as the Agent Brief classifies it (worked out once per snapshot). Null: none, and every e-wallet chat. */
export function categoryOf(snap: Snapshot, chat: ChatRow): string | null {
  if (snap.categoryCache.has(chat.id)) return snap.categoryCache.get(chat.id)!;
  let id: string | null = null;
  if (chat.world === "telco") {
    const said = (snap.messages.get(chat.id) ?? []).filter((m) => m.sender === "customer").map((m) => m.text);
    id = classify(snap.ctx, chat, stateOf(chat), findScenario(snap.ctx, chat)?.handoverSummary ?? "", said)?.categoryId ?? null;
  }
  snap.categoryCache.set(chat.id, id);
  return id;
}

/** The chat's assigned agent's focus on it, every tab counted once. */
const assignedFocusMs = (snap: Snapshot, chat: ChatRow) => (chat.agentId ? totalMs(snap.sessions.filter((s) => s.chatId === chat.id && s.personId === chat.agentId).map(focusSpan)) : 0);

/**
 * Excessive focus (rule version 2): the median focus of the ended chats of the same category with focus to compare, when there are
 * at least focusComparables of them; otherwise the category's baseline from agent-activity.yaml (or the default).
 */
export function focusNormOf(snap: Snapshot, chat: ChatRow): FocusNorm {
  const s = snap.cfg.struggle;
  const cat = categoryOf(snap, chat);
  const category = cat ? (categories(snap.ctx).find((c) => c.id === cat)?.label ?? cat) : s.focusDefaultLabel;
  const focus = snap.chats
    .filter((c) => c.id !== chat.id && c.section === "ended" && categoryOf(snap, c) === cat)
    .map((c) => assignedFocusMs(snap, c))
    .filter((ms) => ms > 0)
    .sort((a, b) => a - b);
  if (focus.length >= s.thresholds.focusComparables) {
    const mid = focus.length >> 1;
    const median = focus.length % 2 ? focus[mid] : (focus[mid - 1] + focus[mid]) / 2;
    return { basis: "median", referenceSec: Math.round(median / 1000), comparables: focus.length, category };
  }
  return { basis: "baseline", referenceSec: s.focusBaselines[cat ?? "default"] ?? s.focusBaselines.default, comparables: focus.length, category };
}

/** A verification answer the simulator sends ("[Answer: NRIC last 4]"): never a question. */
const ANSWER_TOKEN = /^\s*\[Answer:/;

/** Questions in one customer message: each sentence that holds a question mark or starts with a question word from agent-activity.yaml. */
export function questionsIn(text: string, questionWords: readonly string[]): number {
  if (ANSWER_TOKEN.test(text)) return 0;
  const words = new Set(questionWords);
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.includes("?") || words.has((s.match(/^[A-Za-z']+/)?.[0] ?? "").toLowerCase())).length;
}

/** Customer questions since the agent's last reply, and the age of the oldest. */
function unansweredOf(snap: Snapshot, msgs: MessageRow[]): { count: number; oldestSec: number } {
  let lastAgent = msgs.length - 1;
  while (lastAgent >= 0 && msgs[lastAgent].sender !== "agent") lastAgent--;
  const asked = msgs
    .slice(lastAgent + 1)
    .filter((m) => m.sender === "customer" && Date.parse(m.sentAt) <= snap.nowMs)
    .map((m) => ({ at: Date.parse(m.sentAt), n: questionsIn(m.text, snap.cfg.struggle.questionWords) }))
    .filter((q) => q.n > 0);
  return { count: asked.reduce((n, q) => n + q.n, 0), oldestSec: asked.length ? Math.max(0, Math.round((snap.nowMs - asked[0].at) / 1000)) : 0 };
}

/** Accuracy and completeness flags in the chat's chat.response_validated rows. */
function qualityFlagsOf(audits: AuditRow[]): number {
  let n = 0;
  for (const a of audits) {
    if (a.action !== "chat.response_validated") continue;
    const criteria = payloadOf(a.payload).criteria;
    if (!Array.isArray(criteria)) continue;
    for (const c of criteria as Array<Record<string, unknown>>) if ((c?.criterion === "accuracy" || c?.criterion === "completeness") && c?.outcome === "flag") n++;
  }
  return n;
}

/** The chat's facts for the struggle rules, measured at the snapshot's time. Only for an open chat. */
export function struggleFacts(snap: Snapshot, chat: ChatRow): StruggleFacts {
  const agent = chat.agentId!;
  const msgs = snap.messages.get(chat.id) ?? [];
  const state = stateOf(chat);
  const wait = snap.waits.get(chat.id)!;
  const mine = snap.sessions.filter((s) => s.personId === agent);
  const onChat = mine.filter((s) => s.chatId === chat.id);
  const lastCustomer = [...msgs].reverse().find((m) => m.sender === "customer" && isCustomerFacing(m));
  const lastCustomerMs = lastCustomer ? Date.parse(lastCustomer.sentAt) : null;
  const lastAgent = [...msgs].reverse().find((m) => m.sender === "agent");
  const lastAgentMs = lastAgent ? Date.parse(lastAgent.sentAt) : null;
  const repliedSince = lastCustomerMs !== null && lastAgentMs !== null && lastAgentMs >= lastCustomerMs;
  const onAgent = wait.waitingOn === "agent" && wait.waitingSince ? Date.parse(wait.waitingSince) : null;
  // Inactive focus during the current wait on the agent: focus minus active handling, both as unions over the agent's tabs.
  let inactiveMs = 0;
  if (onAgent !== null) {
    const focus = totalMs(clip(onChat.map(focusSpan), onAgent, snap.nowMs));
    const active = totalMs(clip(onChat.flatMap((s) => s.activeSpans), onAgent, snap.nowMs));
    inactiveMs = Math.max(0, focus - active);
  }
  const composeMs = totalMs(clip(union(onChat.flatMap((s) => s.composeSpans)), lastAgentMs ?? -Infinity, snap.nowMs));
  const windowMs = snap.cfg.struggle.thresholds.switchWindowSec * 1000;
  const agentRow = snap.people.get(agent);
  const slots = snap.chats.filter((c) => c.agentId === agent && c.section !== "ended");
  const max = agentRow?.maxSlots ?? 0;
  const audits = snap.audits.get(chat.id) ?? [];
  const focusSec = Math.round(totalMs(onChat.map(focusSpan)) / 1000);
  const s = snap.cfg.struggle;
  // The comparison is only worked out when there is focus to compare.
  const focusNorm: FocusNorm = focusSec > 0 ? focusNormOf(snap, chat) : { basis: "baseline", referenceSec: s.focusBaselines.default, comparables: 0, category: s.focusDefaultLabel };
  const questions = unansweredOf(snap, msgs);
  return {
    returnsWithoutReply: lastCustomerMs !== null && !repliedSince ? onChat.filter((s) => s.startMs >= lastCustomerMs && !s.responded).length : 0,
    inactiveFocusSec: Math.round(inactiveMs / 1000),
    composeSec: Math.round(composeMs / 1000),
    blockedDrafts: (snap.audits.get(chat.id) ?? []).filter((a) => BLOCKED_DRAFT_ACTIONS.has(a.action)).length,
    waitLevel: onAgent !== null ? waitLevelOf(wait.waitingSince!, snap.now, { agentWaitAlertMin: snap.agentWaitAlertMin }) : null,
    agentWaitSec: onAgent !== null ? Math.max(0, Math.round((snap.nowMs - onAgent) / 1000)) : 0,
    mood: chat.emotion ?? null,
    inquiries: 1 + (snap.inquiries.get(chat.id) ?? 0),
    reopened: state.caseCheck?.action === "reopen" || state.openedCase?.action === "reopen" || chat.caseAction === "reopen",
    customerMessages: msgs.filter((m) => m.sender === "customer").length,
    internalWaitSec: wait.waitingOn === "internal" && wait.setAt ? Math.max(0, Math.round((snap.nowMs - Date.parse(wait.setAt)) / 1000)) : null,
    recentSwitches: mine.filter((x) => x.endReason === "switched" && x.endMs > snap.nowMs - windowMs && x.endMs <= snap.nowMs).length,
    // Sustained overload, not the moment the slots fill: every customer in the slots has waited on the agent at least slotsFullWaitSec.
    slotsFullAllWaiting: max > 0 && slots.length >= max && slots.every((c) => {
      const w = snap.waits.get(c.id);
      return w?.waitingOn === "agent" && !!w.waitingSince && snap.nowMs - Date.parse(w.waitingSince) >= snap.cfg.struggle.thresholds.slotsFullWaitSec * 1000;
    }),
    verificationOpen: state.verifyRequested && !chat.verified,
    heldReply: !!state.hold,
    focusSec,
    focusNorm,
    unansweredQuestions: questions.count,
    oldestQuestionSec: questions.oldestSec,
    qualityFlags: qualityFlagsOf(audits),
    articulations: audits.filter((a) => a.action === "articulator.articulated").length,
    moods: (state.moods ?? []).map((m) => m.mood),
  };
}

/** The rule engine's result for an open chat, or null when the chat is not open or tracking is off. */
export function struggleResultOf(snap: Snapshot, chat: ChatRow): StruggleResult | null {
  if (!snap.trackingEnabled || !isOpenChat(chat)) return null;
  return evaluateStruggle(struggleFacts(snap, chat), snap.cfg.struggle);
}

/** The assessment with its copy. Since: the stored level change while the level still matches, else now. */
export function assessmentOf(snap: Snapshot, chat: ChatRow, result: StruggleResult | null = struggleResultOf(snap, chat)): StruggleAssessment {
  if (!result) return noStruggle(snap.cfg.struggle);
  const stored = stateOf(chat).struggle;
  const since = result.level === "none" ? null : stored && stored.level === result.level ? stored.since : snap.now.toISOString();
  return toAssessment(result, snap.cfg.struggle, { agentNudges: snap.agentNudges, since, agentName: personNameOf(snap, chat.agentId), customerName: customerNameOf(snap, chat.id) });
}

export interface InteractionView {
  interaction: InteractionEffort;
  sessions: DerivedSession[];
  waits: WaitSpan[];
  /** Struggle result for sorting (null when not open or tracking is off). */
  result: StruggleResult | null;
}

/** One interaction's figures: status, pending party, waits, effort, sessions and the struggle assessment. */
export function interactionOf(snap: Snapshot, chat: ChatRow): InteractionView {
  const msgs = snap.messages.get(chat.id) ?? [];
  const wait = snap.waits.get(chat.id)!;
  const status = chat.section === "ended" ? "ended" : chat.agentId ? "open" : "queued";
  const pendingParty: PendingParty | null = status !== "open" ? null : wait.waitingOn;
  const firstCustomerAt = msgs.find((m) => m.sender === "customer")?.sentAt ?? null;
  const endedAt = status === "ended" ? (snap.closes.get(chat.id) ?? null) : null;
  const waits = waitSpansOf(snap, chat);
  const sessions = snap.sessions.filter((s) => s.chatId === chat.id);
  const effort = effortBreakdown({ sessions, waits, assignedAgentId: chat.agentId, roleOf: (id) => snap.people.get(id)?.role ?? "", startAt: firstCustomerAt ?? chat.createdAt, endedAt, now: snap.now });
  const focusedNow = new Map<string, { personId: string; personName: string; since: string }>();
  for (const s of sessions) if (s.endReason === "open" && !focusedNow.has(s.personId)) focusedNow.set(s.personId, { personId: s.personId, personName: s.personName, since: s.startedAt });
  const result = struggleResultOf(snap, chat);
  return {
    interaction: {
      chatId: chat.id,
      customerName: customerNameOf(snap, chat.id),
      channel: chat.channel,
      agentId: chat.agentId,
      agentName: chat.agentId ? personNameOf(snap, chat.agentId) : null,
      status,
      pendingParty,
      createdAt: chat.createdAt,
      endedAt,
      closeReason: chat.closeReason ?? null,
      effort,
      sessions: sessions.length,
      sessionsWithoutResponse: sessions.filter((s) => !s.responded).length,
      responses: msgs.filter((m) => m.sender === "agent").length,
      focusedNow: [...focusedNow.values()],
      sendPausedUntil: status === "open" ? sendPausedUntil(msgs, snap.sendPauseSec, snap.now) : null,
      struggle: assessmentOf(snap, chat, result),
    },
    sessions,
    waits,
    result,
  };
}
