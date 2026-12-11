import { desc, eq } from "drizzle-orm";
import { schema } from "@dairis/db";
import type { z } from "zod";
import type { GoldSourceList as GoldSourceListSchema, World } from "@dairis/contracts";
import type { GoldPrefill } from "@dairis/contracts";
import { HttpError, type AppContext } from "../context.js";
import { dayMonth } from "../quality/format.js";
import { worldOfEvaluation } from "../quality/evaluations.js";
import { worldOfCustomerId } from "../live/world.js";
import { scenarioByPersona, scenarioByTicketCategory } from "./taxonomy.js";

type EvalRow = typeof schema.evaluations.$inferSelect;
type TicketRow = typeof schema.tickets.$inferSelect;
const NO_EVIDENCE = { qaScore: null, maxScore: null, reviewerNotes: null };

const mapTicket = (ctx: AppContext, category: string | null | undefined) => {
  const hit = category ? scenarioByTicketCategory(ctx, category) : null;
  return { categoryId: hit?.category.id ?? null, scenarioId: hit?.scenario.id ?? null };
};

const reviewOf = (ctx: AppContext, evaluationId: string) => ctx.db.select().from(schema.reviews).where(eq(schema.reviews.evaluationId, evaluationId)).get();

function ticketOfEvaluation(ctx: AppContext, row: EvalRow): string | null {
  const voice = ctx.scenarios.quality.voiceEvaluation;
  if (row.id === voice.id) return voice.ticket;
  if (row.surveyId) return ctx.db.select({ t: schema.surveys.ticketId }).from(schema.surveys).where(eq(schema.surveys.id, row.surveyId)).get()?.t ?? null;
  return null;
}
const ticketCategory = (ctx: AppContext, ticketId: string | null) => (ticketId ? ctx.db.select({ c: schema.tickets.category }).from(schema.tickets).where(eq(schema.tickets.id, ticketId)).get()?.c : undefined);

/** An evaluation has a QA result when it is the post-call voice evaluation (scored by the rubric) or a human review of it is complete. */
const hasQaResult = (ctx: AppContext, row: EvalRow) => row.id === ctx.scenarios.quality.voiceEvaluation.id || !!reviewOf(ctx, row.id);
/** The voice evaluation is the Simulator's; any other evaluation belongs to its survey's or chat's world. */
const evaluationWorld = (ctx: AppContext, row: EvalRow): World => (row.id === ctx.scenarios.quality.voiceEvaluation.id ? "telco" : worldOfEvaluation(ctx, row));

// ---------- Live (Sutera Pay): closed Live chats, plus the earlier closed Live cases in gold-cases-sutera-pay.yaml ----------

/** The Sutera Pay scenario of a Live ticket: the persona of the customer's chat. */
function liveScope(ctx: AppContext, customerId: string) {
  const chat = ctx.db.select({ scenarioId: schema.chats.scenarioId }).from(schema.chats).where(eq(schema.chats.customerId, customerId)).orderBy(desc(schema.chats.createdAt)).get();
  return personaScope(ctx, chat?.scenarioId);
}
function personaScope(ctx: AppContext, personaId: string | undefined) {
  const hit = personaId ? scenarioByPersona(ctx, personaId) : null;
  return { categoryId: hit?.category.id ?? null, scenarioId: hit?.scenario.id ?? null, label: hit ? `${hit.category.label} › ${hit.scenario.label}` : "Sutera Pay" };
}
interface LiveCase {
  id: string;
  status: TicketRow["status"];
  date: string;
  closedAt: string | null;
  scope: ReturnType<typeof personaScope>;
}
function liveCases(ctx: AppContext): LiveCase[] {
  const rows = ctx.db.select().from(schema.tickets).orderBy(desc(schema.tickets.closedAt), desc(schema.tickets.id)).all().filter((t) => worldOfCustomerId(t.customerId) === "ewallet");
  const fromChats = rows.map((t): LiveCase => ({ id: t.id, status: t.status, date: t.closedAt ?? t.openedAt, closedAt: t.closedAt, scope: liveScope(ctx, t.customerId) }));
  const earlier = ctx.scenarios.liveGold.historicalCases.map((h): LiveCase => ({ id: h.id, status: "resolved", date: h.closed, closedAt: h.closed, scope: personaScope(ctx, h.personaId) }));
  return [...fromChats, ...earlier];
}

/** GET /v1/gold-cases/sources in this world: resolved cases newest first; evaluations that have a QA result. */
export function listSources(ctx: AppContext, sourceType: "qa_interaction" | "resolved_case", world: World = "telco"): z.infer<typeof GoldSourceListSchema> {
  if (sourceType === "resolved_case") {
    if (world === "ewallet") return { sources: liveCases(ctx).filter((c) => c.status === "resolved").map((c) => ({ ref: c.id, label: `${c.id} · ${c.scope.label}`, categoryId: c.scope.categoryId, scenarioId: c.scope.scenarioId, date: c.date })) };
    const rows = ctx.db.select().from(schema.tickets).where(eq(schema.tickets.status, "resolved")).orderBy(desc(schema.tickets.closedAt), desc(schema.tickets.id)).all().filter((t) => worldOfCustomerId(t.customerId) === "telco");
    return { sources: rows.map((t) => ({ ref: t.id, label: `${t.id} · ${t.category}`, ...mapTicket(ctx, t.category), date: t.closedAt ?? t.openedAt })) };
  }
  const voice = ctx.scenarios.quality.voiceEvaluation;
  const rows = ctx.db.select().from(schema.evaluations).orderBy(desc(schema.evaluations.createdAt), desc(schema.evaluations.id)).all().filter((r) => evaluationWorld(ctx, r) === world && hasQaResult(ctx, r));
  return {
    sources: rows.map((r) => {
      const ticket = ticketOfEvaluation(ctx, r);
      const label = r.id === voice.id ? `${r.id} · Voice · Agent ${voice.agent} · QA ${voice.score}/100` : `${r.id} · ${r.channel} · ${r.finding}`;
      return { ref: r.id, label, ...mapTicket(ctx, ticketCategory(ctx, ticket)), date: r.createdAt };
    }),
  };
}

/** GET /v1/gold-cases/prefill in this world: what the form starts with. 404 unknown ref (or the other world's); 409 not resolved / no QA result. */
export function prefill(ctx: AppContext, sourceType: "qa_interaction" | "resolved_case", sourceRef: string, world: World = "telco"): GoldPrefill {
  if (sourceType === "resolved_case") {
    if (world === "ewallet") {
      const c = liveCases(ctx).find((x) => x.id === sourceRef);
      if (!c) throw new HttpError(404, `Ticket ${sourceRef} not found`);
      if (c.status !== "resolved") throw new HttpError(409, "Only a resolved case can be nominated");
      const closed = c.closedAt ? ` · Closed ${dayMonth(new Date(c.closedAt))}` : "";
      return { sourceType, sourceRef, sourceLabel: `Resolved Case ${c.id} · ${c.scope.label}${closed}`, categoryId: c.scope.categoryId, scenarioId: c.scope.scenarioId, turns: [], evidence: NO_EVIDENCE };
    }
    const t = ctx.db.select().from(schema.tickets).where(eq(schema.tickets.id, sourceRef)).get();
    if (!t || worldOfCustomerId(t.customerId) !== "telco") throw new HttpError(404, `Ticket ${sourceRef} not found`);
    if (t.status !== "resolved") throw new HttpError(409, "Only a resolved case can be nominated");
    const closed = t.closedAt ? ` · Closed ${dayMonth(new Date(t.closedAt))}` : "";
    return { sourceType, sourceRef, sourceLabel: `Resolved Case ${t.id} · ${t.category}${closed}`, ...mapTicket(ctx, t.category), turns: [], evidence: NO_EVIDENCE };
  }
  const row = ctx.db.select().from(schema.evaluations).where(eq(schema.evaluations.id, sourceRef)).get();
  if (!row || evaluationWorld(ctx, row) !== world) throw new HttpError(404, `Evaluation ${sourceRef} not found`);
  if (!hasQaResult(ctx, row)) throw new HttpError(409, "Only a reviewed interaction can be nominated");
  const voice = ctx.scenarios.quality.voiceEvaluation;
  const ticket = ticketOfEvaluation(ctx, row);
  const scope = mapTicket(ctx, ticketCategory(ctx, ticket));
  if (row.id === voice.id) {
    return {
      sourceType,
      sourceRef,
      sourceLabel: `Voice · Agent ${voice.agent} · ${voice.ticket} · QA ${voice.score}/100`,
      ...scope,
      turns: voice.transcript.map((l, i) => ({ id: `L${i}`, time: l.t, who: l.who === "Agent" ? "Agent" : "Customer", text: l.text })),
      evidence: { qaScore: voice.score, maxScore: 100, reviewerNotes: null },
    };
  }
  const review = reviewOf(ctx, row.id)!;
  return { sourceType, sourceRef, sourceLabel: `${row.channel} · ${row.agentName ? `Agent ${row.agentName} · ` : ""}${ticket ?? row.id} · QA review ${review.outcome}`, ...scope, turns: [], evidence: { qaScore: null, maxScore: null, reviewerNotes: review.reason } };
}
