import { eq, inArray, sql } from "drizzle-orm";
import { schema, simulatorStartRows } from "@dairis/db";
import type { DemoSetId, Event } from "@dairis/contracts";
import type { AppContext } from "../context.js";
import { writeAudit } from "../audit/index.js";
import { worldOfEvaluation } from "../quality/evaluations.js";
import { LIVE_CUSTOMER_PREFIX } from "../live/world.js";
import { readDemoRun, writeDemoRun, type StoredRun } from "./run.js";

/** What a reset removed and put back, for the demo.reset audit row. Counts only. */
export interface ResetResult {
  cleared: Record<string, number>;
  restored: Record<string, number>;
  agentsOffline: string[];
  resetSec: number;
  run: StoredRun;
}

const evaluationNumber = (id: string) => (/^EV-89\d+$/.test(id) ? Number(id.slice(3)) : 0);

/**
 * Resets the Simulator (telco) world to the state pnpm db:reset gives it, then records the new run (docs/behavioral-intelligence.md section 8):
 * - Removes every telco chat with its messages, inquiries, interventions and incidents, and the telco focus signals.
 * - Puts tickets, contacts, surveys, evaluations, reviews and review follow-ups back to the seeded rows (rows of Live customers stay).
 * - Sets every agent's Simulator status to Offline (their Live status is untouched), audited agent.status_changed as the status route does.
 * - Keeps customers, settings, Gold Cases and Playbooks, and every Live (e-wallet) row.
 * - Never deletes from the append-only tables (audit_events, ai_usage, wa_service_messages, reply_interventions).
 * The next run's chats get fresh ids (demoChatId), so earlier runs' audit and AI rows never attach to them.
 * One transaction: a failure leaves the world as it was. Audited demo.reset, then demo.run_started. Events are published after the commit.
 */
export function resetSimulatorWorld(ctx: AppContext, actor: string, setId: DemoSetId): ResetResult {
  const started = performance.now();
  const start = simulatorStartRows();
  const db = ctx.db;
  const events: Event[] = [];
  const result = db.transaction(() => reset());

  function reset(): ResetResult {
    const cleared: Record<string, number> = {};
    const chatIds = db.select({ id: schema.chats.id }).from(schema.chats).where(eq(schema.chats.world, "telco")).all().map((c) => c.id);
    const byChat = <T extends typeof schema.messages | typeof schema.chatInquiries | typeof schema.interventions | typeof schema.incidents>(name: string, table: T) => {
      cleared[name] = chatIds.length ? db.delete(table).where(inArray(table.chatId, chatIds)).run().changes : 0;
    };
    byChat("messages", schema.messages);
    byChat("chatInquiries", schema.chatInquiries);
    byChat("interventions", schema.interventions);
    byChat("incidents", schema.incidents);
    cleared.chats = db.delete(schema.chats).where(eq(schema.chats.world, "telco")).run().changes;
    cleared.focusSignals = db.delete(schema.focusSignals).where(eq(schema.focusSignals.world, "telco")).run().changes;

    // Evaluations of the Simulator world (worked out before their surveys go), with their reviews and follow-ups.
    const evaluations = db.select({ id: schema.evaluations.id, surveyId: schema.evaluations.surveyId, chatId: schema.evaluations.chatId }).from(schema.evaluations).all();
    const telcoEvaluations = evaluations.filter((e) => worldOfEvaluation(ctx, e) === "telco").map((e) => e.id);
    const previous = readDemoRun(db);
    const evaluationFloor = Math.max(previous?.evaluationFloor ?? 0, ...evaluations.map((e) => evaluationNumber(e.id)));
    const inEvaluations = <T extends typeof schema.reviewFollowups | typeof schema.reviews>(table: T) => (telcoEvaluations.length ? db.delete(table).where(inArray(table.evaluationId, telcoEvaluations)).run().changes : 0);
    cleared.reviewFollowups = inEvaluations(schema.reviewFollowups);
    cleared.reviews = inEvaluations(schema.reviews);
    cleared.evaluations = telcoEvaluations.length ? db.delete(schema.evaluations).where(inArray(schema.evaluations.id, telcoEvaluations)).run().changes : 0;

    const telcoCustomer = (col: typeof schema.surveys.customerId | typeof schema.contacts.customerId | typeof schema.tickets.customerId) => sql`${col} NOT LIKE ${`${LIVE_CUSTOMER_PREFIX}%`}`;
    cleared.surveys = db.delete(schema.surveys).where(telcoCustomer(schema.surveys.customerId)).run().changes;
    cleared.contacts = db.delete(schema.contacts).where(telcoCustomer(schema.contacts.customerId)).run().changes;
    cleared.tickets = db.delete(schema.tickets).where(telcoCustomer(schema.tickets.customerId)).run().changes;

    const restored: Record<string, number> = {};
    const put = <T>(name: string, rows: T[], insert: (r: T) => void) => {
      for (const r of rows) insert(r);
      restored[name] = rows.length;
    };
    put("tickets", start.tickets, (r) => db.insert(schema.tickets).values(r).run());
    put("contacts", start.contacts, (r) => db.insert(schema.contacts).values(r).run());
    put("surveys", start.surveys, (r) => db.insert(schema.surveys).values(r).run());
    put("evaluations", start.evaluations, (r) => db.insert(schema.evaluations).values(r).run());
    put("reviews", start.reviews, (r) => db.insert(schema.reviews).values(r).run());
    put("reviewFollowups", start.reviewFollowups, (r) => db.insert(schema.reviewFollowups).values(r).run());

    // Every Simulator agent starts Offline, as after pnpm db:reset; the presenter goes Available to start the arrivals.
    const at = new Date().toISOString();
    const agentsOffline: string[] = [];
    for (const a of db.select().from(schema.agents).all()) {
      if (a.status !== "offline") {
        writeAudit(db, { actor, action: "agent.status_changed", target: a.id, payload: { from: a.status, to: "offline", assignedChatIds: [], reason: "demo_reset" } });
        events.push({ type: "agent.status_changed", agentId: a.id, status: "offline", at });
        agentsOffline.push(a.id);
      }
      db.update(schema.agents).set({ status: "offline", statusSince: at }).where(eq(schema.agents.id, a.id)).run();
    }

    const resetSec = Math.round((performance.now() - started) / 10) / 100;
    const run: StoredRun = { setId, startedAt: at, resetSec, run: (previous?.run ?? 0) + 1, evaluationFloor };
    writeDemoRun(db, run);
    writeAudit(db, { actor, action: "demo.reset", target: "telco", payload: { cleared, restored, agentsOffline, resetSec, run: run.run } });
    writeAudit(db, { actor, action: "demo.run_started", target: setId, payload: { setId, run: run.run, startedAt: at } });
    return { cleared, restored, agentsOffline, resetSec, run };
  }

  for (const e of events) ctx.bus.publish(e);
  ctx.bus.publish({ type: "demo.run_started", setId, startedAt: result.run.startedAt });
  return result;
}
