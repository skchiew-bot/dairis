import { eq } from "drizzle-orm";
import { schema } from "@dairis/db";
import type { z } from "zod";
import type { AssistFeedback, AssistOffer, StruggleLevel } from "@dairis/contracts";
import { HttpError, type AppContext } from "../context.js";
import { redact, writeAudit } from "../audit/index.js";
import { patchState, stateOf } from "../airis/state.js";
import { classify, playbookFor, playbookSteps, scenarioArticle, teamOf, topGoldCase } from "../gold/brief.js";
import { articlesForChat } from "../live/enrich.js";
import { findScenario } from "../live/world.js";
import { readActivitySettings } from "./settings.js";
import type { StruggleResult } from "./struggle.js";

/**
 * Proactive assistance (docs/behavioral-intelligence.md 5.8). When the struggle level rises to help, or to watch with a possible
 * knowledge gap or unresolved customer questions, Airis offers the most relevant current Gold Case, the approved playbook and its
 * steps, and the article, without being asked. One offer per raised episode (audited airis.assist_offered; its audit id is the
 * offerId). The offer stands while the level stays raised and is cleared when it returns to none.
 */

type ChatRow = typeof schema.chats.$inferSelect;
export type AssistTrigger = "knowledge_gap" | "unresolved_questions" | "help";

const RANK: Record<StruggleLevel, number> = { none: 0, watch: 1, help: 2 };

/** Why Airis offers help, in the order of agent-activity.yaml struggle.assist.why; null when this level and these signals make no offer. */
export function assistTrigger(r: Pick<StruggleResult, "level" | "signals">): AssistTrigger | null {
  if (r.level === "none") return null;
  const has = (code: string) => r.signals.some((s) => s.code === code);
  if (has("knowledge_gap")) return "knowledge_gap";
  if (has("unresolved_questions")) return "unresolved_questions";
  return r.level === "help" ? "help" : null;
}

/** The offer's content from the Agent Brief machinery; null when Airis has nothing approved to offer (no Gold Case, playbook or article). */
export function buildAssistContent(ctx: AppContext, chat: ChatRow, trigger: AssistTrigger, now: Date): Omit<AssistOffer, "offerId"> | null {
  const why = ctx.scenarios.agentActivity.struggle.assist.why[trigger];
  if (chat.world === "ewallet") {
    // Sutera Pay has no Gold Cases or playbooks: the best-matching policy article only.
    const a = articlesForChat(ctx, chat, 1)[0];
    return a ? { goldCase: null, playbook: null, article: { id: a.id, title: a.title }, steps: [], why } : null;
  }
  const cls = classify(ctx, chat, stateOf(chat), findScenario(ctx, chat)?.handoverSummary ?? "");
  const top = topGoldCase(ctx, chat, cls, now);
  const pb = cls ? playbookFor(ctx, cls.scenarioId, teamOf(ctx, chat), now) : undefined;
  const scenarioId = cls?.scenarioId ?? (top ? (top.info.live!.content.scenarioId as string) : null);
  const art = scenarioId ? scenarioArticle(ctx, scenarioId) : null;
  const handling = top
    ? String(top.info.live!.content.recommendedHandling ?? "")
        .split("\n")
        .map((l) => (redact(l.trim()) as string).trim())
        .filter(Boolean)
    : [];
  const out: Omit<AssistOffer, "offerId"> = {
    goldCase: top ? { id: top.id, title: top.title, relevance: top.relevance } : null,
    playbook: pb?.live ? { id: pb.header.id, title: (pb.live.content as { title: string }).title, version: pb.live.version } : null,
    article: art ? { id: art.id, title: art.title } : null,
    steps: pb?.live ? playbookSteps(pb) : handling,
    why,
  };
  return out.goldCase || out.playbook || out.article ? out : null;
}

/**
 * Called with every recorded level change, under the chat's lock. Back to none: the offer is cleared. A rise that qualifies, with no
 * offer standing: Airis makes one, audits airis.assist_offered and stores it as the chat's current offer.
 */
export function updateAssist(ctx: AppContext, chat: ChatRow, from: StruggleLevel, result: StruggleResult, ruleVersion: number, now: Date): void {
  const current = stateOf(chat).assist ?? null;
  if (result.level === "none") {
    if (current) patchState(ctx.db, chat.id, { assist: null });
    return;
  }
  if (current || RANK[result.level] <= RANK[from]) return;
  const trigger = assistTrigger(result);
  const content = trigger ? buildAssistContent(ctx, chat, trigger, now) : null;
  if (!trigger || !content) return;
  const offerId = writeAudit(ctx.db, {
    actor: "airis",
    action: "airis.assist_offered",
    target: chat.id,
    payload: {
      agentId: chat.agentId,
      level: result.level,
      trigger,
      goldCaseId: content.goldCase?.id ?? null,
      goldCaseVersion: content.goldCase?.relevance.version ?? null,
      relevance: content.goldCase?.relevance.score ?? null,
      playbookId: content.playbook?.id ?? null,
      playbookVersion: content.playbook?.version ?? null,
      articleId: content.article?.id ?? null,
      steps: content.steps.length,
      ruleVersion,
    },
  });
  patchState(ctx.db, chat.id, { assist: { offerId, ...content } });
}

/** ChatDetail.assist: the current offer while the chat is open, tracking is on and the stored level is still raised; otherwise null. */
export function currentAssist(ctx: AppContext, chat: ChatRow): AssistOffer | null {
  if (!chat.agentId || chat.section === "ended" || !readActivitySettings(ctx).trackingEnabled) return null;
  const state = stateOf(chat);
  return (state.struggle?.level ?? "none") !== "none" ? (state.assist ?? null) : null;
}

/** POST /v1/chats/{id}/assist/feedback, under the chat's lock. 409 when the offerId is not the chat's current offer. Audited airis.assist_feedback. */
export function recordAssistFeedback(ctx: AppContext, chatId: string, body: z.infer<typeof AssistFeedback>, actor: string): { ok: true } {
  const chat = ctx.db.select().from(schema.chats).where(eq(schema.chats.id, chatId)).get();
  const offer = chat ? currentAssist(ctx, chat) : null;
  if (!offer || offer.offerId !== body.offerId) throw new HttpError(409, "This offer is no longer current");
  writeAudit(ctx.db, { actor, action: "airis.assist_feedback", target: chatId, payload: { offerId: body.offerId, action: body.action, goldCaseId: offer.goldCase?.id ?? null, playbookId: offer.playbook?.id ?? null } });
  return { ok: true };
}
