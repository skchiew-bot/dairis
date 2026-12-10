import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import * as schema from "./schema";
import { DDL } from "./ddl";
import { seed } from "./seed";

/**
 * The Simulator world's start rows, exactly as pnpm db:reset seeds them: tickets, contacts, surveys, evaluations, reviews and review
 * follow-ups. The Demo Control Center's reset (apps/api/src/demo/reset.ts) puts these back after a run. Built once per process from a
 * seeded in-memory database (without the WhatsApp cost history, which the reset never touches).
 */
export interface StartRows {
  tickets: (typeof schema.tickets.$inferSelect)[];
  contacts: (typeof schema.contacts.$inferSelect)[];
  surveys: (typeof schema.surveys.$inferSelect)[];
  evaluations: (typeof schema.evaluations.$inferSelect)[];
  reviews: (typeof schema.reviews.$inferSelect)[];
  reviewFollowups: (typeof schema.reviewFollowups.$inferSelect)[];
}

let cached: StartRows | null = null;

export function simulatorStartRows(): StartRows {
  if (cached) return cached;
  const sqlite = new Database(":memory:");
  sqlite.pragma("foreign_keys = ON");
  const db = drizzle(sqlite, { schema });
  sqlite.exec(DDL);
  sqlite.transaction(() => seed(db, { waHistory: false }))();
  const order = (t: string) => sqlite.prepare(`SELECT id FROM ${t} ORDER BY rowid`).all() as { id: string }[];
  // Keep the seeded insert order, so restored rows read back in the same order as after pnpm db:reset.
  const inOrder = <T extends { id: string }>(table: string, rows: T[]) => {
    const byId = new Map(rows.map((r) => [r.id, r]));
    return order(table).map((r) => byId.get(r.id)!);
  };
  cached = {
    tickets: inOrder("tickets", db.select().from(schema.tickets).all()),
    contacts: inOrder("contacts", db.select().from(schema.contacts).all()),
    surveys: inOrder("surveys", db.select().from(schema.surveys).all()),
    evaluations: inOrder("evaluations", db.select().from(schema.evaluations).all()),
    reviews: inOrder("reviews", db.select().from(schema.reviews).all()),
    reviewFollowups: inOrder("review_followups", db.select().from(schema.reviewFollowups).all()),
  };
  sqlite.close();
  return cached;
}
