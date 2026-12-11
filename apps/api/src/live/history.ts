import { eq, inArray } from "drizzle-orm";
import { schema } from "@dairis/db";
import { LiveHistoryCreated } from "@dairis/contracts";
import { agoMs, type LivePersona } from "@dairis/scenarios";
import { writeAudit } from "../audit/index.js";
import type { AppContext } from "../context.js";

/**
 * Live customer history (docs/live-ewallet.md, Customer History). A persona in live-ewallet.yaml can carry earlier contacts and DEMO- tickets.
 * When a customer of that persona arrives, they are written to the local database (Live world only, fictional, times before the arrival),
 * so the Customer Journey, Case Check, the Agent Brief and the close and survey rules see them like the Simulator's seeded history.
 */

/** The contact row id of the persona's Nth (from 1) history contact for one customer. The ticket id on that row maps a YAML ticket id back to the customer's own. */
const contactId = (customerId: string, n: number) => `${customerId}-h${n}`;

/**
 * Writes the persona's history for a customer who has just arrived, and audits `live.history_created`. A persona without history writes nothing.
 * A ticket id another customer already holds moves to the next free id in the Live history range, so two customers of one persona never share a ticket.
 */
export function createLiveHistory(ctx: AppContext, customerId: string, persona: LivePersona, nowMs: number): LiveHistoryCreated | null {
  const history = persona.history;
  if (!history) return null;
  const db = ctx.db;
  const at = (ago: string) => new Date(nowMs - agoMs(ago)).toISOString();
  const taken = (id: string) => !!db.select({ id: schema.tickets.id }).from(schema.tickets).where(eq(schema.tickets.id, id)).get();
  const ids: Record<string, string> = {};
  for (const t of history.tickets) {
    let n = Number(t.id.slice("DEMO-".length));
    while (taken(`DEMO-${n}`)) n++;
    const ticketId = `DEMO-${n}`;
    ids[t.id] = ticketId;
    db.insert(schema.tickets).values({ id: ticketId, customerId, status: t.status, category: t.category, assignedTo: null, openedAt: at(t.opened), closedAt: t.closed ? at(t.closed) : null }).run();
  }
  const real = (text: string) => text.replace(/DEMO-\d+/g, (id) => ids[id] ?? id);
  history.contacts.forEach((c, i) =>
    db.insert(schema.contacts).values({ id: contactId(customerId, i + 1), customerId, channel: c.channel, startedAt: at(c.ago), summary: real(c.summary), ticketId: c.ticket ? (ids[c.ticket] ?? null) : null }).run(),
  );
  const out = LiveHistoryCreated.parse({ customerId, persona: persona.id, contacts: history.contacts.length, tickets: history.tickets.map((t) => ({ yamlId: t.id, ticketId: ids[t.id], status: t.status })) });
  writeAudit(db, { actor: "simulator", action: "live.history_created", target: customerId, payload: out });
  return out;
}

/** The customer's own ids for the persona's YAML ticket ids, read back from their history contacts (so it survives a restart). Empty when there is none. */
export function liveTicketIds(ctx: Pick<AppContext, "db">, customerId: string, persona: LivePersona): Record<string, string> {
  const contacts = persona.history?.contacts ?? [];
  if (!contacts.some((c) => c.ticket)) return {};
  const rows = ctx.db.select({ id: schema.contacts.id, ticketId: schema.contacts.ticketId }).from(schema.contacts).where(inArray(schema.contacts.id, contacts.map((_, i) => contactId(customerId, i + 1)))).all();
  const byId = new Map(rows.map((r) => [r.id, r.ticketId]));
  const ids: Record<string, string> = {};
  contacts.forEach((c, i) => {
    const real = byId.get(contactId(customerId, i + 1));
    if (c.ticket && real) ids[c.ticket] = real;
  });
  return ids;
}
