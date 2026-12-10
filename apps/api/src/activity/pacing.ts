import type { InteractionChannel, PacingFigures, PendingParty, WaitSpan } from "@dairis/contracts";
import { cooldownSecFor } from "../chats/channels.js";
import { isCompanySide } from "../chats/waiting.js";

/**
 * Cooldown effectiveness (docs/behavioral-intelligence.md 5.3): did the agent use the send pause to attend to other customers?
 * Pure: chats, messages, wait spans, focus sessions and the override and exception audit rows in, one record per pause out.
 * Nothing is stored; every figure is worked out at the time asked.
 */

/**
 * The send pause for a chat: the channel's pause (none on Email), with the pacing setting liveChatPauseSec in place of the WhatsApp
 * pause on Live Chat when it is set.
 */
export const pauseSecOf = (channel: InteractionChannel, sendPauseSec: number, liveChatPauseSec: number | null) =>
  cooldownSecFor(channel, sendPauseSec, liveChatPauseSec);

export interface PacingChat {
  chatId: string;
  agentId: string | null;
  /** The chat's send pause in seconds; 0: its channel has none. */
  pauseSec: number;
  /** Oldest first. */
  messages: Array<{ sender: string; sentAt: string }>;
  /** The chat's wait timeline. */
  spans: WaitSpan[];
}

export interface PacingInput {
  chats: PacingChat[];
  /** Focus sessions: who opened which chat when. */
  sessions: Array<{ personId: string; chatId: string; startMs: number }>;
  /** From local midnight to now. */
  dayStart: number;
  nowMs: number;
}

export interface PauseRecord {
  agentId: string;
  chatId: string;
  startMs: number;
  endMs: number;
  /** The agent opened another chat during the pause. */
  redirected: boolean;
  /** The agent replied to another of their customers who was waiting on the company side. */
  servedOther: boolean;
  /** The longest wait among the agent's other customers when the pause began; null when none was waiting. */
  otherWaitAtStartSec: number | null;
  /** The same when the pause ended; 0 when none was waiting. */
  otherWaitAtEndSec: number;
}

const spanEnd = (s: WaitSpan, nowMs: number) => (s.to ? Date.parse(s.to) : nowMs);

/** How long the customer has waited on the company side (agent, internal team or external party) at t, without a break; null if not waiting. */
export function companyWaitAt(spans: WaitSpan[], t: number, nowMs: number): number | null {
  const k = spans.findIndex((s) => Date.parse(s.from) <= t && t < spanEnd(s, nowMs));
  if (k < 0 || !isCompanySide(spans[k].party as PendingParty)) return null;
  let from = Date.parse(spans[k].from);
  for (let j = k - 1; j >= 0 && isCompanySide(spans[j].party as PendingParty) && spanEnd(spans[j], nowMs) === from; j--) from = Date.parse(spans[j].from);
  return t - from;
}

/**
 * Every send pause that began today. A pause begins at each delivered agent message in a chat whose channel has a send pause; it lasts
 * the configured seconds, or until the customer replies (or the agent sends again in that chat, or now), whichever comes first.
 */
export function pausesOf(i: PacingInput): PauseRecord[] {
  const out: PauseRecord[] = [];
  for (const chat of i.chats) {
    const agentId = chat.agentId;
    if (!agentId || chat.pauseSec <= 0) continue;
    const others = i.chats.filter((c) => c.agentId === agentId && c.chatId !== chat.chatId);
    const longestOther = (t: number) => {
      const waits = others.map((c) => companyWaitAt(c.spans, t, i.nowMs)).filter((w): w is number => w !== null);
      return waits.length ? Math.round(Math.max(...waits) / 1000) : null;
    };
    chat.messages.forEach((m, k) => {
      if (m.sender !== "agent") return;
      const startMs = Date.parse(m.sentAt);
      if (startMs < i.dayStart || startMs > i.nowMs) return;
      const next = chat.messages.slice(k + 1).find((x) => (x.sender === "customer" || x.sender === "agent") && Date.parse(x.sentAt) > startMs);
      const endMs = Math.min(startMs + chat.pauseSec * 1000, next ? Date.parse(next.sentAt) : Infinity, i.nowMs);
      if (endMs <= startMs) return;
      const during = (t: number) => t >= startMs && t < endMs;
      const redirected = i.sessions.some((s) => s.personId === agentId && s.chatId !== chat.chatId && during(s.startMs));
      const servedOther = others.some((c) => c.messages.some((x) => x.sender === "agent" && during(Date.parse(x.sentAt)) && companyWaitAt(c.spans, Date.parse(x.sentAt) - 1, i.nowMs) !== null));
      out.push({ agentId, chatId: chat.chatId, startMs, endMs, redirected, servedOther, otherWaitAtStartSec: longestOther(startMs), otherWaitAtEndSec: longestOther(endMs) ?? 0 });
    });
  }
  return out.sort((a, b) => a.startMs - b.startMs);
}

/** The figures for a set of pauses (one agent's, or everyone's in scope), with the overrides and essential bypasses counted alongside. */
export function pacingFigures(pauses: PauseRecord[], overrides: number, essentialBypasses: number): PacingFigures {
  const waited = pauses.filter((p) => p.otherWaitAtStartSec !== null);
  const avg = (f: (p: PauseRecord) => number) => (waited.length ? Math.round(waited.reduce((n, p) => n + f(p), 0) / waited.length) : 0);
  const redirected = pauses.filter((p) => p.redirected).length;
  return {
    pauses: pauses.length,
    redirected,
    servedOther: pauses.filter((p) => p.servedOther).length,
    overrides,
    essentialBypasses,
    redirectRate: pauses.length ? Math.round((redirected / pauses.length) * 100) / 100 : 0,
    avgOtherWaitAtStartSec: avg((p) => p.otherWaitAtStartSec ?? 0),
    avgOtherWaitAtEndSec: avg((p) => p.otherWaitAtEndSec),
  };
}
