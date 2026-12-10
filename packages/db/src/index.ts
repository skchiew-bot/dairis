import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { resolve } from "node:path";
import * as schema from "./schema";

export * as schema from "./schema";
export { DDL } from "./ddl";

/** Repo-root data/airis.db unless DATABASE_PATH says otherwise. */
export function databasePath() {
  return resolve(process.env.DATABASE_PATH ?? new URL("../../../data/airis.db", import.meta.url).pathname);
}

/** A path, or ":memory:" with the bytes of a database from `serialize()` (tests clone one seeded copy instead of seeding again). */
export function openDb(path = databasePath(), bytes?: Buffer) {
  const sqlite = bytes ? new Database(bytes) : new Database(path);
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");
  return { sqlite, db: drizzle(sqlite, { schema }) };
}
export { seed, DEMO_TODAY, HISTORICAL_REVIEW_PREFIX, SIMULATED_USAGE_PREFIX } from "./seed";
export { simulatorStartRows, type StartRows } from "./startRows";
export { generateWaHistory, chargedCounts, WA_SEED_SERVICE_PREFIX, WA_SEED_INTERVENTION_PREFIX, WA_USAGE_PREFIX } from "./waHistory";
