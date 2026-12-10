import { eq } from "drizzle-orm";
import { schema } from "@dairis/db";
import { InteractionChannel, type GoldCaseRelevance } from "@dairis/contracts";
import type { AppContext } from "../context.js";
import { goldInfo, type GoldInfo } from "./lookup.js";
import { headers } from "./store.js";
import { categories } from "./taxonomy.js";

/**
 * Gold Case relevance and outdated protection (docs/behavioral-intelligence.md 5.9). Each approved version must be reviewed by its
 * approval date plus reviewAfterDays (gold-cases.yaml). A case past that date, withdrawn, or only held in superseded versions is not
 * current, and Airis never recommends it. Relevance says how well a current case fits a chat, from the classification, the
 * customer's words, the category and the channel, with the weights in gold-cases.yaml.
 */

const DAY_MS = 86_400_000;

/** The ISO date a version must be reviewed by: its approval date plus reviewAfterDays. Null when it was never approved. */
export function reviewByOf(ctx: AppContext, decidedAt: string | null | undefined): string | null {
  const t = decidedAt ? Date.parse(decidedAt) : NaN;
  return Number.isFinite(t) ? new Date(t + ctx.scenarios.gold.reviewAfterDays * DAY_MS).toISOString().slice(0, 10) : null;
}

/** Past the review date: the day after reviewBy has begun (UTC). The review date itself still counts as current. */
export const isPastReview = (reviewBy: string | null, now: Date) => reviewBy !== null && now.toISOString().slice(0, 10) > reviewBy;

/** Approved with a live version that is not past its review date. */
export const isCurrentGold = (ctx: AppContext, g: GoldInfo, now: Date) => !!g.live && !isPastReview(reviewByOf(ctx, g.live.decidedAt), now);

/** Curly quotes folded, case folded, spaces collapsed, so "I’m" matches "i'm". */
const fold = (s: string) => s.replace(/[‘’‛]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, " ").toLowerCase();

/** The channel of the interaction a case came from: the resolved case's contact, or the QA reviewed interaction. Null for authored examples. */
function sourceChannelOf(ctx: AppContext, g: GoldInfo): InteractionChannel | null {
  const ref = g.header.sourceRef;
  if (!ref) return null;
  const raw =
    g.header.sourceType === "resolved_case"
      ? ctx.db.select({ c: schema.contacts.channel }).from(schema.contacts).where(eq(schema.contacts.ticketId, ref)).get()?.c
      : g.header.sourceType === "qa_interaction"
        ? ctx.db.select({ c: schema.evaluations.channel }).from(schema.evaluations).where(eq(schema.evaluations.id, ref)).get()?.c
        : undefined;
  const k = InteractionChannel.safeParse((raw ?? "").toLowerCase().replace(/[\s-]+/g, "_"));
  return k.success ? k.data : null;
}

export interface RelevanceInput {
  /** The chat's classification (the Agent Brief's), or null. */
  classification: { categoryId: string; scenarioId: string } | null;
  /** The customer's messages, oldest first. */
  customerMessages: string[];
  channel: InteractionChannel;
}

/** How well this case fits the chat: score 0 to 1 (two decimals), the reasons in sentence case, whether it is current, and its review date. */
export function goldRelevance(ctx: AppContext, g: GoldInfo, input: RelevanceInput, now: Date): GoldCaseRelevance {
  const w = ctx.scenarios.gold.relevance.weights;
  const v = g.live ?? g.shown;
  const c = v.content as { categoryId: string; scenarioId: string };
  const cat = categories(ctx).find((x) => x.id === c.categoryId);
  const sc = cat?.scenarios.find((s) => s.id === c.scenarioId);
  const reasons: string[] = [];
  let score = 0;
  if (input.classification?.scenarioId === c.scenarioId) {
    score += w.scenario;
    reasons.push(`Matches the classified scenario: ${sc?.classification ?? c.scenarioId}`);
  }
  const said = fold(input.customerMessages.join("\n"));
  const hits = (sc?.cues ?? []).filter((q) => said.includes(fold(q)));
  if (hits.length) {
    score += hits.length >= 2 ? w.cues : w.cues / 2;
    reasons.push(`Customer said: ${hits.slice(0, 2).map((h) => `"${h}"`).join(" and ")}`);
  }
  if (input.classification?.categoryId === c.categoryId) {
    score += w.category;
    reasons.push(`Same category: ${cat?.label ?? c.categoryId}`);
  }
  const channel = sourceChannelOf(ctx, g);
  if (channel && channel === input.channel) {
    score += w.channel;
    reasons.push(`Same channel: ${ctx.scenarios.agentActivity.monitoring.report.labels.channel[channel]}`);
  }
  return { score: Math.round(Math.min(1, score) * 100) / 100, reasons, current: isCurrentGold(ctx, g, now), reviewBy: reviewByOf(ctx, g.live?.decidedAt), version: v.version };
}

export interface RankedGold {
  g: GoldInfo;
  relevance: GoldCaseRelevance;
}

/**
 * The current Gold Cases in the team's scope that fit the chat at all (score above 0), best first: score, then the newest approval,
 * then the id. Cases that are not current are never listed.
 */
export function rankGold(ctx: AppContext, team: string | undefined, input: RelevanceInput, now: Date): RankedGold[] {
  if (!team) return [];
  return headers(ctx, "gold_case")
    .map((h) => goldInfo(ctx, h.id)!)
    .filter((g) => g.live && (g.live.content.teamScope as string[]).includes(team) && isCurrentGold(ctx, g, now))
    .map((g) => ({ g, relevance: goldRelevance(ctx, g, input, now) }))
    .filter((r) => r.relevance.score > 0)
    .sort((a, b) => b.relevance.score - a.relevance.score || (b.g.live!.decidedAt ?? "").localeCompare(a.g.live!.decidedAt ?? "") || a.g.header.id.localeCompare(b.g.header.id));
}
