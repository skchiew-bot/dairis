import { and, asc, desc, eq, sql } from "drizzle-orm";
import { schema } from "@dairis/db";
import { ChatDetail, ChatSummary, InteractionChannel } from "@dairis/contracts";
import type { z } from "zod";
import type { AppContext, Db } from "../context.js";
import { stateOf } from "../airis/state.js";
import { consolidationOn } from "../replies/context.js";
import { accountHintsFor, detailInquiries } from "../airis/inquiries.js";
import { demoDraftOf } from "../articulator/service.js";
import { readChatTiming } from "./timing.js";
import { sendPausedUntil } from "./sendPause.js";
import { nextStepDue, nextStepEnabled, stepNextStep } from "../airis/nextStep.js";
import { computeWait, customerReplySecOf, isCustomerFacing, reminderPlan, reminderTagPattern, waitLevelFor } from "./waiting.js";
import { readPacingSettings } from "./pacingSettings.js";
import { chatAssist, chatStruggle } from "../activity/service.js";
import { channelRules, customerBurst, sendPauseSecFor } from "./channels.js";

type Summary = z.infer<typeof ChatSummary>;
type Detail = z.infer<typeof ChatDetail>;

export const digits = (s: string) => s.replace(/\D/g, "");

/** Scenario customers are seeded as cus-<first word of scenario id>. */
export const scenarioForCustomer = (ctx: AppContext, customerId: string) => ctx.scenarios.chats.find((s) => `cus-${s.id.split("-")[0]}` === customerId);

const PLACEHOLDER = /^\[answer:\s*([^\]]+?)\s*\]$/i;
const sentenceCase = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const labelCache = new WeakMap<AppContext["scenarios"], { labels: Map<string, string>; acronyms: Set<string> }>();

/** Labels come from the scenario's own customer_token replies ("[Answer: NRIC last 4]" gives "NRIC last 4"), so acronyms keep their case. */
function labelsOf(scenarios: AppContext["scenarios"]) {
  let hit = labelCache.get(scenarios);
  if (hit) return hit;
  const labels = new Map<string, string>();
  const acronyms = new Set<string>();
  for (const sc of scenarios.chats)
    for (const step of sc.steps)
      for (const m of step.customerReplies ?? []) {
        const inner = m.from === "customer_token" ? PLACEHOLDER.exec(m.text.trim())?.[1] : undefined;
        if (!inner) continue;
        labels.set(inner.toLowerCase(), sentenceCase(inner));
        for (const w of inner.split(/\s+/)) if (/^[A-Z]{2,}$/.test(w)) acronyms.add(w.toLowerCase());
      }
  hit = { labels, acronyms };
  labelCache.set(scenarios, hit);
  return hit;
}

/** A sentence-case label for a customer message that answers an identity check, else null. Never the answer itself. */
export function verificationLabel(scenarios: AppContext["scenarios"], sender: string, text: string): string | null {
  if (sender !== "customer") return null;
  const inner = PLACEHOLDER.exec(text.trim())?.[1];
  if (!inner) return null;
  const { labels, acronyms } = labelsOf(scenarios);
  const known = labels.get(inner.toLowerCase());
  if (known) return known;
  return sentenceCase(inner.split(/\s+/).map((w) => (acronyms.has(w.toLowerCase()) ? w.toUpperCase() : w)).join(" "));
}

export function messagesOf(db: Db, chatId: string) {
  return db.select().from(schema.messages).where(eq(schema.messages.chatId, chatId)).orderBy(asc(schema.messages.sentAt), sql`rowid`).all();
}

type ChatRow = typeof schema.chats.$inferSelect;

/** What the waiting fields need beyond the chat itself: the settings, the reminder tag and the clock. */
interface ViewEnv {
  timing: ReturnType<typeof readChatTiming>;
  /** Pacing (docs/behavioral-intelligence.md 5.3 and 5.5): the Live Chat cooldown and the burst settle time. */
  pacing: ReturnType<typeof readPacingSettings>;
  reminderTag: RegExp;
  now: Date;
  channels: AppContext["scenarios"]["channels"];
}
const viewEnv = (ctx: AppContext, now: Date): ViewEnv => ({ timing: readChatTiming(ctx), pacing: readPacingSettings(ctx), reminderTag: reminderTagPattern(ctx.scenarios.reminders.tag), now, channels: ctx.scenarios.channels });

function toSummary(db: Db, chat: ChatRow, customerName: string, env: ViewEnv): Summary {
  const msgs = messagesOf(db, chat.id);
  const last = msgs.at(-1);
  let unread = 0;
  for (let i = msgs.length - 1; i >= 0 && msgs[i].sender === "customer"; i--) unread++;
  const state = stateOf(chat);
  const wait = computeWait(chat, msgs, env.reminderTag, state.waitSet);
  const reminders =
    wait.waitingOn === "customer" && wait.waitingSince && env.timing.remindersEnabled && channelRules(chat.channel).remindersAndAutoClose
      ? (({ sent, of, nextAt, closesAt }) => ({ sent, of, nextAt, closesAt }))(reminderPlan(env.timing, state.quiet, wait.waitingSince, state.reminders))
      : null;
  return ChatSummary.parse({
    id: chat.id,
    customerId: chat.customerId,
    customerName,
    channel: chat.channel,
    agentId: chat.agentId,
    section: chat.section,
    emotion: chat.emotion ?? null,
    queued: chat.agentId === null && chat.section !== "ended",
    unread,
    // An identity answer never shows as its code word in the inbox preview.
    lastMessage: last ? { sender: last.sender, text: last.sender === "customer" && PLACEHOLDER.test(last.text.trim()) ? "Answered an identity check" : last.text, sentAt: last.sentAt } : null,
    createdAt: chat.createdAt,
    waitingOn: wait.waitingOn,
    waitingSource: wait.source,
    waitingNote: wait.note,
    waitingSince: wait.waitingSince,
    lastCustomerAt: wait.lastCustomerAt,
    customerReplySec: customerReplySecOf(msgs),
    waitLevel: waitLevelFor(wait, env.now, env.timing, env.pacing),
    reminders,
    waitingSetAt: wait.setAt,
    sendPausedUntil: sendPausedUntil(msgs, sendPauseSecFor(chat.channel, env.timing.sendPauseSec, env.pacing.liveChatPauseSec), env.now),
    burst: customerBurst(chat, msgs, env.channels, { settleSec: env.pacing.burstSettleSec, now: env.now }),
  });
}

/**
 * Waiting on the agent first; then waiting on an internal or external dependency (docs/behavioral-intelligence.md 5.4: the customer
 * still waits on the company, longest first); then waiting on the customer (longest-quiet last); then the rest newest first.
 */
const group = (c: Summary) => (c.waitingOn === "agent" ? 0 : c.waitingOn === "internal" || c.waitingOn === "external" ? 1 : c.waitingOn === "customer" ? 2 : 3);

/**
 * Inside Waiting on Agent: critical, then overdue (each longest waiting first), then the ok chats with the fastest
 * repliers first and chats with no reply yet last. Ties go to the newest customer message.
 */
const LEVEL_RANK = { critical: 0, overdue: 1, ok: 2 } as const;
export function compareWaitingOnAgent(a: Summary, b: Summary): number {
  const la = LEVEL_RANK[a.waitLevel ?? "ok"];
  const lb = LEVEL_RANK[b.waitLevel ?? "ok"];
  if (la !== lb) return la - lb;
  if (la < 2) return (a.waitingSince ?? "").localeCompare(b.waitingSince ?? "");
  const ra = a.customerReplySec ?? Infinity;
  const rb = b.customerReplySec ?? Infinity;
  if (ra !== rb) return ra < rb ? -1 : 1;
  return (b.lastCustomerAt ?? "").localeCompare(a.lastCustomerAt ?? "");
}

export function sortInbox<T extends { rowid: number; summary: Summary }>(items: T[]): T[] {
  const stamp = (c: Summary) => (group(c) === 2 ? c.waitingSince : c.createdAt) ?? "";
  const within = (a: Summary, b: Summary) => {
    const g = group(a);
    if (g === 0) return compareWaitingOnAgent(a, b);
    if (g === 1) return (a.waitingSince ?? "").localeCompare(b.waitingSince ?? "");
    return stamp(b).localeCompare(stamp(a));
  };
  return items.sort((a, b) => group(a.summary) - group(b.summary) || within(a.summary, b.summary) || b.rowid - a.rowid);
}

export function listChats(ctx: AppContext, agent?: string, now: Date = new Date(), world: "telco" | "ewallet" = "telco"): Summary[] {
  const env = viewEnv(ctx, now);
  const rows = ctx.db
    .select({ chat: schema.chats, name: schema.customers.nameMasked, rowid: sql<number>`${schema.chats}.rowid` })
    .from(schema.chats)
    .innerJoin(schema.customers, eq(schema.customers.id, schema.chats.customerId))
    .where(agent ? and(eq(schema.chats.agentId, agent), eq(schema.chats.world, world)) : eq(schema.chats.world, world))
    .all();
  const items = rows.map((r) => ({ rowid: r.rowid, summary: toSummary(ctx.db, r.chat, r.name, env) }));
  return sortInbox(items).map((i) => i.summary);
}

export function getChatDetail(ctx: AppContext, id: string, now: Date = new Date()): Detail | null {
  const db = ctx.db;
  const scenarios = ctx.scenarios;
  const row = db
    .select({ chat: schema.chats, c: schema.customers })
    .from(schema.chats)
    .innerJoin(schema.customers, eq(schema.customers.id, schema.chats.customerId))
    .where(eq(schema.chats.id, id))
    .get();
  if (!row) return null;
  const msgs = messagesOf(db, id);
  const hints = accountHintsFor(ctx, row.chat, msgs);
  const art = stateOf(row.chat).articulator;
  const summary = toSummary(db, row.chat, row.c.nameMasked, viewEnv(ctx, now));
  return ChatDetail.parse({
    ...summary,
    verified: row.chat.verified,
    customer: { id: row.c.id, nameMasked: row.c.nameMasked, nricMasked: row.c.nricMasked, phoneMasked: row.c.phoneMasked, account: row.c.account },
    messages: msgs.map((m) => ({ id: m.id, sender: m.sender, text: m.text, tag: m.tag ?? null, sentAt: m.sentAt, verificationCheck: verificationLabel(scenarios, m.sender, m.text), inquiry: m.inquiry ?? null, accountHint: hints.get(m.id) ?? null, readerVerdict: m.sender === "agent" ? (art.verdicts[m.id] ?? null) : null, articulatorHint: m.sender === "customer" ? (art.hints[m.id] ?? null) : null, customerFacing: isCustomerFacing({ sender: m.sender, tag: m.tag ?? null, sentAt: m.sentAt }) })),
    ...detailInquiries(ctx, row.chat),
    customerQuiet: stateOf(row.chat).quiet,
    anotherAccountDemo: !!ctx.scenarios.chats.find((s) => s.id === row.chat.scenarioId)?.anotherAccount,
    hold: stateOf(row.chat).hold,
    consolidationOn: consolidationOn(ctx, row.chat),
    articulatorDemoDraft: demoDraftOf(ctx, row.chat),
    nextStepDemoDraft: nextStepEnabled(ctx) && nextStepDue(ctx, row.chat) ? (stepNextStep(ctx, row.chat)?.demoDraft ?? null) : null,
    struggle: chatStruggle(ctx, row.chat, now),
    assist: chatAssist(ctx, row.chat),
    sendPauseNext: summary.sendPausedUntil ? sendPauseNextOf(ctx, row.chat, now) : null,
  });
}

/**
 * While Send is paused (docs/agent-activity.md section 6): the agent's other open chat in the same world that has waited longest on the
 * agent, with the masked customer name, so the pause line can say who to turn to. Null when no other chat is waiting on the agent.
 */
export function sendPauseNextOf(ctx: AppContext, chat: ChatRow, now: Date = new Date()): Detail["sendPauseNext"] {
  if (!chat.agentId) return null;
  const next = listChats(ctx, chat.agentId, now, chat.world)
    .filter((c) => c.id !== chat.id && c.section !== "ended" && c.waitingOn === "agent" && c.waitingSince)
    .sort((a, b) => a.waitingSince!.localeCompare(b.waitingSince!))[0];
  return next ? { chatId: next.id, customerName: next.customerName, channel: InteractionChannel.parse(next.channel), waitingSince: next.waitingSince! } : null;
}

/** The customer's open chat on one channel: a Live Chat message never continues a WhatsApp chat, and an email never continues either. */
export const openChatOf = (db: Db, customerId: string, channel: InteractionChannel) =>
  db
    .select()
    .from(schema.chats)
    .where(and(eq(schema.chats.customerId, customerId), eq(schema.chats.channel, channel), sql`${schema.chats.section} != 'ended'`))
    .orderBy(desc(schema.chats.createdAt))
    .get();
