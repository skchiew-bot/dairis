import { eq } from "drizzle-orm";
import { schema } from "@dairis/db";
import type { ArticulateOptions, ArticulatorHint, ArticulatorStyle, AssistOffer, HeldReply, MessageCheck, PendingParty, ReaderVerdict } from "@dairis/contracts";
import type { z } from "zod";
import type { CaseCheckOut, HandoverOut } from "../ai/types.js";
import type { Db } from "../context.js";

/** Step-engine bookkeeping for one chat, stored as JSON in chats.state. Only the engine writes it. Tokens, never real answers. */
/** Articulator AI (docs/articulator.md section 3). Hashes, ids and short rule outputs only; the draft text itself is never stored. */
export interface ArticulatorState {
  /** The versions the draft check offered, last 10, by text hash. A send is recognised against them. */
  offered: Array<{ hash: string; style: ArticulatorStyle | "articulate"; options?: ArticulateOptions }>;
  /** Hashes of drafts already flagged (audit once per draft). */
  flagged: string[];
  /** Hashes of drafts the agent kept as written. */
  kept: string[];
  /** Hashes of sent texts that were an offered version or an explain text: the tag survives a hold. */
  adjusted: string[];
  /** Agent message id to verdict. */
  verdicts: Record<string, ReaderVerdict>;
  /** Customer message id to hint. */
  hints: Record<string, ArticulatorHint>;
  /** Each lowering of the reader's level. */
  lowered: Array<{ at: string; from: string; to: string; quote: string }>;
  /** The simulated customer has been confused once in this chat. */
  confused: boolean;
  /** An agent message left the simulated customer confused and the customer has not said so yet. */
  pendingConfusion: { messageId: string } | null;
  /** The real provider's versions by "analysisVersion:hash" (like checkCache). */
  cache: Record<string, Array<{ style: ArticulatorStyle; text: string }>>;
  /** Articulate (docs/articulate-button.md section 4): the real provider's rewrites by "draftHash:language:tone:level", last 20. */
  custom: Record<string, string>;
}
export const emptyArticulator = (): ArticulatorState => ({ offered: [], flagged: [], kept: [], adjusted: [], verdicts: {}, hints: {}, lowered: [], confused: false, pendingConfusion: null, cache: {}, custom: {} });

export interface ChatState {
  /** Customer replies received for the current step. */
  replies: number;
  verifyRequested: boolean;
  verifyPassed: number;
  /** Abuse warnings sent so far (0, 1 or 2). */
  warnings: number;
  /** An abuse-policy action is scheduled and has not run yet. */
  policyPending: boolean;
  supervisorAlerted: boolean;
  suggestion: string | null;
  handover: HandoverOut | null;
  caseCheck: CaseCheckOut | null;
  lastBlock: { original: string; reason: string; rewrite: string } | null;
  /** Workbench Option 1: the case opened through POST /v1/chats/{id}/case. Closing reuses it. */
  openedCase: { ticketId: string; action: "new" | "reopen" | "follow_up"; linkedTicket: string | null } | null;
  /** Gold Cases: playbook items the agent confirmed, by "PB-022:v1" then item id. Never customer text. */
  playbook: Record<string, Record<string, { branch: number | null; at: string }>>;
  /**
   * Chat reminders (docs/inbox-reminders-moods.md section 3). `since` is the silence start the count belongs to: when the customer
   * or the agent writes, the silence start moves and the count reads as 0. closesAt is set once the final reminder is sent.
   */
  reminders: { since: string; sent: number; closesAt: string | null } | null;
  /** Demo control (Simulator mode): the simulator sends no customer replies while this is true. */
  quiet: boolean;
  /** Reply consolidation (docs/reply-consolidation.md): the agent's held reply, its bookkeeping, the rolling analysis and the caches. */
  hold: HeldReply | null;
  /** Per held part, the classification when it was added (for the topic-change exception), and greetings folded into the held answer. */
  holdMeta: { topics: Array<string | null>; greetings: string[] } | null;
  /** A greeting-only reply that was warned or blocked and is not yet sent; the answer that follows folds it (messages avoided). */
  pendingGreeting: string | null;
  /** LM1/LM2: version is the number of customer messages the summary covers. */
  analysis: { version: number; summary: string; intent: string; language: string } | null;
  /** LM4: message_check results by "version:hash". */
  checkCache: Record<string, z.infer<typeof MessageCheck>>;
  /** LM5: the last accepted send, for the debounce. */
  lastSend: { text: string; sendAnyway: boolean; at: string; check: z.infer<typeof MessageCheck> } | null;
  /** Multiple inquiries (docs/multi-inquiry.md): the selected inquiry (1 is the chat's own account), and the order identity checks were requested in. */
  activeInquiry: number;
  verifyOrder: number[];
  /** Articulator AI. Always whole: use patchArticulator to change it. */
  articulator: ArticulatorState;
  /**
   * Waiting switch (docs/waiting-switch.md, docs/behavioral-intelligence.md 5.4): ends at the next customer or agent message.
   * by is the agent's id when set by hand, or "airis" when Airis read it from the agent's reply. note (internal and external only)
   * names who is being waited on.
   */
  waitSet: { on: PendingParty; at: string; by: string; note?: string | null } | null;
  close: { ticketId: string | null; linkedTicket: string | null; incidentId: string | null; surveyStatus: "sent" | "held" | "not_sent"; surveyReason: string | null } | null;
  /** Live mode: how fast this customer replies (set at arrival). */
  livePace?: "fast" | "normal" | "slow";
  /** Live mode: a sent reply has covered the next step, so No Next Step stops checking this chat (docs/next-step-audit-trail.md). A Send Anyway reply never sets it. */
  nextStepGiven?: boolean;
  /** Kept Warm (chats/keepWarm.ts): when the first queue message went out, and how many follow-ups since (at most 1). */
  keptWarm?: { firstAt: string; followUps: number };
  /** Live chasing (live/chase.ts): the unanswered customer message the chases count from ("queue" while waiting for a slot), and how many went out. */
  liveChase?: { anchor: string; sent: number };
  /** Agent Activity (docs/agent-activity.md section 5): the struggle level Airis last recorded, when it began and the likely cause. Absent reads as none. */
  struggle?: { level: "none" | "watch" | "help"; since: string; cause: string | null };
  /** Rising frustration (docs/behavioral-intelligence.md 5.8): the last mood changes the engine made, oldest first (at most MOOD_HISTORY). */
  moods?: Array<{ mood: string; at: string }>;
  /** Proactive assistance (5.8): the offer Airis made when the level rose. Cleared when the level returns to none. */
  assist?: AssistOffer | null;
  /** Burst guard (docs/behavioral-intelligence.md 5.5): the firstAt of the burst already warned about, so each burst warns once. */
  burstWarned?: string | null;
  /** Message optimization (5.7, recommend mode): the advice waiting for the agent's decision. Cleared when a reply goes out. */
  advice?: { id: string; kind: "greeting_only" | "waiting_note" | "fragment" | "follow_up"; original: string; recommendation: string | null; substantive: boolean; at: string } | null;
}

/** How many mood changes the chat state keeps. */
export const MOOD_HISTORY = 5;

export const emptyState = (): ChatState => ({ replies: 0, verifyRequested: false, verifyPassed: 0, warnings: 0, policyPending: false, supervisorAlerted: false, suggestion: null, handover: null, caseCheck: null, lastBlock: null, openedCase: null, playbook: {}, reminders: null, quiet: false, hold: null, holdMeta: null, pendingGreeting: null, analysis: null, checkCache: {}, lastSend: null, activeInquiry: 1, verifyOrder: [], articulator: emptyArticulator(), waitSet: null, close: null });

export function parseState(raw: string | null | undefined): ChatState {
  try {
    const parsed = JSON.parse(raw || "{}") as Partial<ChatState>;
    return { ...emptyState(), ...parsed, articulator: { ...emptyArticulator(), ...(parsed.articulator ?? {}) } };
  } catch {
    return emptyState();
  }
}

export const stateOf = (chat: { state: string }) => parseState(chat.state);

/** Read-modify-write in one synchronous step (better-sqlite3 is synchronous, so no other write can interleave). */
export function patchState(db: Db, chatId: string, patch: Partial<ChatState>): ChatState {
  const row = db.select({ state: schema.chats.state }).from(schema.chats).where(eq(schema.chats.id, chatId)).get();
  const next = { ...parseState(row?.state), ...patch };
  db.update(schema.chats).set({ state: JSON.stringify(next) }).where(eq(schema.chats.id, chatId)).run();
  return next;
}

/**
 * Records a mood reading when the engine changes the chat's emotion (a repeat of the last mood is not a change). Call it with the
 * mood that was just written, before or after the emotion column changes. Keeps the last MOOD_HISTORY changes.
 */
export function recordMood(db: Db, chatId: string, mood: string, at: string = new Date().toISOString()): void {
  const row = db.select({ state: schema.chats.state }).from(schema.chats).where(eq(schema.chats.id, chatId)).get();
  const moods = parseState(row?.state).moods ?? [];
  if (moods.at(-1)?.mood === mood) return;
  patchState(db, chatId, { moods: [...moods, { mood, at }].slice(-MOOD_HISTORY) });
}

/** Changes the Articulator AI part of a chat's state in one synchronous step. */
export function patchArticulator(db: Db, chatId: string, fn: (a: ArticulatorState) => Partial<ArticulatorState>): ChatState {
  const row = db.select({ state: schema.chats.state }).from(schema.chats).where(eq(schema.chats.id, chatId)).get();
  const cur = parseState(row?.state).articulator;
  return patchState(db, chatId, { articulator: { ...cur, ...fn(cur) } });
}
