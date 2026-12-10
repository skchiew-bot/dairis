import type { OptimizationAdvice } from "@dairis/contracts";
import type { AppContext } from "../context.js";
import { channelRules } from "../chats/channels.js";
import { messagesOf } from "../chats/views.js";
import { isCustomerFacing } from "../chats/waiting.js";
import { isLiveScenarioId } from "../live/world.js";
import { figuresOf, normText } from "../airis/validation.js";
import { readWhatsAppRates } from "./rates.js";
import { judge } from "./rules.js";

/**
 * Message optimization, recommend mode (docs/behavioral-intelligence.md 5.7). Nothing is held: before a reply goes out, Airis says when it
 * would cost the customer an extra message (greeting only, a waiting note only, a short fragment, or a quick follow-up to the agent's own
 * unanswered message) and offers one complete reply where it can. Rules only, no model call. Copy and limits are in validation.yaml.
 */

export type AdviceKind = OptimizationAdvice["kind"];
export type AdviceDraft = Omit<OptimizationAdvice, "adviceId">;

interface Chat {
  id: string;
  scenarioId: string;
  customerId: string;
  channel: Parameters<typeof channelRules>[0];
}

/** Figures, dates, conditions and commitments in the original: a recommendation must keep every one of them. */
export function preservedItems(ctx: Pick<AppContext, "scenarios">, original: string): string[] {
  const L = ctx.scenarios.validation.phrases;
  const norm = normText(original);
  const figures = figuresOf(original).map((f) => f.raw);
  const covered = normText(figures.join(" "));
  const numbers = [...original.matchAll(/\d[\d.,:]*\d|\d/g)].map((m) => m[0]).filter((n) => !covered.includes(` ${n} `));
  const phrases = [...L.dateWords, ...L.conditionWords, ...L.commitmentPhrases].filter((p) => norm.includes(` ${p} `));
  return [...new Set([...figures, ...numbers, ...phrases])];
}

const keeps = (recommendation: string, item: string) => normText(recommendation).includes(normText(item));

/** The advice kind for a draft, or null when it can go out as it is. A draft carrying an exception (a link, payment details) is never advised. */
export function adviceKind(ctx: AppContext, chat: Chat, text: string, now: Date): { kind: AdviceKind; secondsAgo?: number } | null {
  const o = ctx.scenarios.validation.optimization;
  const L = ctx.scenarios.validation.phrases;
  const j = judge(ctx, chat.customerId, text);
  if (j.exception) return null;
  if (j.kind === "greeting_only") return { kind: "greeting_only" };
  if (j.kind === "waiting_note") return { kind: "waiting_note" };
  const trimmed = text.trim();
  const words = normText(trimmed).trim().split(" ").filter(Boolean);
  const finished = /[.!?。]$/.test(trimmed) && !/(\.\.\.|…)$/.test(trimmed);
  if (words.length <= o.fragmentMaxWords && !finished && !/\d/.test(trimmed) && !L.answerWords.includes(words[0] ?? "")) return { kind: "fragment" };
  // A quick follow-up: the last message the customer can see is the agent's own, unanswered, sent moments ago.
  const last = messagesOf(ctx.db, chat.id).filter((m) => isCustomerFacing({ sender: m.sender as "customer" | "agent" | "airis", tag: m.tag ?? null, sentAt: m.sentAt })).at(-1);
  if (last?.sender === "agent") {
    const ago = now.getTime() - Date.parse(last.sentAt);
    if (ago >= 0 && ago <= o.followUpSec * 1000) return { kind: "follow_up", secondsAgo: Math.max(1, Math.round(ago / 1000)) };
  }
  return null;
}

/**
 * The advice for a draft, or null. The recommendation is one complete reply built from the agent's own words and Airis' suggested reply
 * for this chat (greeting only: the greeting then the suggestion; a waiting note: the suggestion). A recommendation that would drop any
 * figure, date, condition or commitment of the original is never offered: the advice is then Keep Writing.
 */
export function adviseDraft(ctx: AppContext, chat: Chat, text: string, suggestion: string | null, now: Date): AdviceDraft | null {
  const found = adviceKind(ctx, chat, text, now);
  if (!found) return null;
  const { kind } = found;
  const o = ctx.scenarios.validation.optimization;
  const copy = o.advice[kind];
  const suggested = suggestion?.trim() || null;
  let recommendation: string | null = suggested && kind === "greeting_only" ? `${text.trim()} ${suggested}` : suggested && kind === "waiting_note" ? suggested : null;
  const items = preservedItems(ctx, text);
  const dropped = !!recommendation && items.some((i) => !keeps(recommendation!, i));
  if (dropped) recommendation = null;
  const preserved = items.map((i) => ({ text: i, kept: !!recommendation && keeps(recommendation, i) }));
  const own = new Set(normText(text).trim().split(" "));
  const substantive = !!recommendation && normText(recommendation).trim().split(" ").some((w) => !own.has(w));
  const whatsapp = !!channelRules(chat.channel).messagingCost && !isLiveScenarioId(ctx, chat.scenarioId);
  return {
    kind,
    title: copy.title,
    text: dropped ? o.keepWriting : copy.text.replace("{seconds}", String(found.secondsAgo ?? o.followUpSec)),
    original: text,
    recommendation,
    substantive,
    preserved,
    estimatedSavingRm: whatsapp ? readWhatsAppRates(ctx).ratePerMessageRm : 0,
  };
}
