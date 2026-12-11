import type { z } from "zod";
import { and, eq, notInArray, notLike, sql } from "drizzle-orm";
import { schema } from "@dairis/db";
import { CaseCheckOut } from "../ai/types.js";
import { HttpError, type AppContext } from "../context.js";
import { parseTicketDraft } from "./scripts.js";
import { stateOf } from "./state.js";
import { findScenario, isLiveScenarioId, worldOfCustomerId } from "../live/world.js";
import { caseCheckFromScenario } from "./caseCheck.js";

type Check = z.infer<typeof CaseCheckOut>;
type Draft = ReturnType<typeof parseTicketDraft>;
export type TicketStatusValue = "open" | "resolved" | "disputed";

/** The chat's Case Check: the one stored when it was assigned, else a provider call (one metered call). */
export async function caseCheckOf(ctx: AppContext, chat: { id: string; scenarioId: string; step: number; state: string }): Promise<Check> {
  const sc = findScenario(ctx, chat);
  // Live (Sutera Pay): the persona's own Case Check, the one the journey card shows, so the card's button always matches what Open Case accepts.
  if (sc && isLiveScenarioId(ctx, chat.scenarioId)) return caseCheckFromScenario(sc);
  return stateOf(chat).caseCheck ?? (await ctx.ai.run("case_check", { scenarioId: sc?.id ?? null, step: chat.step }, CaseCheckOut, { chatId: chat.id })).output;
}

/** Sets an existing ticket's status; resolved stamps closedAt. */
export function setTicketStatus(ctx: AppContext, ticketId: string, status: "open" | "resolved", now: string) {
  ctx.db.update(schema.tickets).set({ status, closedAt: status === "resolved" ? now : null }).where(eq(schema.tickets.id, ticketId)).run();
  return {};
}

export const ticketStatusOf = (ctx: AppContext, ticketId: string | null | undefined): TicketStatusValue | null =>
  ticketId ? ((ctx.db.select({ s: schema.tickets.status }).from(schema.tickets).where(eq(schema.tickets.id, ticketId)).get()?.s as TicketStatusValue | undefined) ?? null) : null;

/**
 * The one place a case action touches the tickets table. Used by Close Chat and by POST /v1/chats/{id}/case.
 * new: creates the ticket (or sets an existing one to `status`); the linked prior ticket is never changed.
 * reopen / follow_up: attach to the linked ticket; `status` "unchanged" leaves it as it is.
 */
export function applyCaseAction(ctx: AppContext, chat: { customerId: string; agentId: string | null }, check: Check, draft: Draft | null, status: "open" | "resolved" | "unchanged", now: string): { ticketId: string; linkedTicket: string | null } {
  const db = ctx.db;
  const exists = (id: string) => !!db.select().from(schema.tickets).where(eq(schema.tickets.id, id)).get();
  if (check.action === "new") {
    // The seeded earlier resolved tickets (Gold Cases) and the Live customer history tickets (DEMO-9xxxxx) are not counted, so generated ids do not depend on them.
    const count = db.select({ n: sql<number>`count(*)` }).from(schema.tickets).where(and(notInArray(schema.tickets.id, ctx.scenarios.gold.historicalTickets.map((t) => t.id)), notLike(schema.tickets.id, "DEMO-9_____"))).get()!.n;
    let next = 104300 + count;
    // A Live case has no scripted id: skip any id a ticket already holds, so a Live case never overwrites another one.
    while (!draft?.ticketId && worldOfCustomerId(chat.customerId) === "ewallet" && exists(`DEMO-${next}`)) next++;
    const ticketId = draft?.ticketId ?? `DEMO-${next}`;
    const linkedTicket = draft?.linkedTicket ?? check.linkedTicket ?? null;
    const st = status === "unchanged" ? "open" : status;
    if (exists(ticketId)) setTicketStatus(ctx, ticketId, st, now);
    else db.insert(schema.tickets).values({ id: ticketId, customerId: chat.customerId, status: st, category: draft?.category ?? "General › Enquiry", assignedTo: chat.agentId, openedAt: now, closedAt: st === "resolved" ? now : null }).run();
    return { ticketId, linkedTicket };
  }
  const ticketId = check.linkedTicket ?? draft?.ticketId ?? "";
  if (!ticketId) throw new HttpError(409, "No ticket to attach this chat to");
  // reopen puts the ticket back to open; follow-up keeps it open. Only an explicit "resolved" close resolves it.
  if (status !== "unchanged") setTicketStatus(ctx, ticketId, status, now);
  return { ticketId, linkedTicket: null };
}
