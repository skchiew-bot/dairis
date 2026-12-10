import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { DB_PATH, SCRATCH, dbRows } from "./helpers";

/**
 * Demo reset: `pnpm db:reset` (the first step of `pnpm demo`) returns the start state in under 10 s.
 * Runs last among the stateful specs: it replaces the database file the running API holds, so nothing may follow it
 * that needs the API.
 */
const TABLES = ["agents", "customers", "contacts", "tickets", "chats", "messages", "interventions", "incidents", "surveys", "evaluations", "reviews", "review_followups", "ai_usage", "audit_events", "settings"];
const counts = (): Record<string, number> => Object.fromEntries(TABLES.map((t) => [t, dbRows<{ n: number }>(`SELECT COUNT(*) AS n FROM ${t}`)[0].n]));

test("Demo reset: pnpm db:reset returns the start state in under 10 s", () => {
  // The suite has changed the database: chats played, surveys sent, reviews done
  const dirty = counts();
  expect(dirty.chats).toBe(4);
  expect(dirty.messages).toBeGreaterThan(20);
  expect(dirty.reviews).toBeGreaterThan(0);

  // What a clean seed looks like, from a separate file
  const ref = `${SCRATCH}/e2e-reference.db`;
  for (const f of [ref, `${ref}-wal`, `${ref}-shm`]) rmSync(f, { force: true });
  const refRun = spawnSync("pnpm", ["-s", "db:reset"], { env: { ...process.env, DATABASE_PATH: ref }, encoding: "utf8" });
  expect(refRun.status, refRun.stderr).toBe(0);

  const started = Date.now();
  const run = spawnSync("pnpm", ["-s", "db:reset"], { env: { ...process.env, DATABASE_PATH: DB_PATH }, encoding: "utf8" });
  const seconds = (Date.now() - started) / 1000;
  console.log(`pnpm db:reset took ${seconds.toFixed(2)} s: ${run.stdout.split("\n")[0]}`);
  expect(run.status, run.stderr).toBe(0);
  expect(seconds, "reset under 10 s").toBeLessThan(10);

  // The start state in the plan: 3 agents (Chiew offline with 3 slots, plus the two Gold Case reviewers), 8 chat and survey customers (the plan says 6; Priya, the fourth chat, was added in Phase 4, and Arjun, the on-demand demo email, with the channels), 8 contacts, 11 tickets (5 history tickets added for the Gold Cases), 4 historical survey replies,
  // 6 evaluations of which 3 wait for a human reviewer, and no chats
  const [agent] = dbRows<{ id: string; status: string; max_slots: number }>("SELECT id, status, max_slots FROM agents");
  expect(agent).toMatchObject({ id: "chiew", status: "offline", max_slots: 3 });
  const c = counts();
  // 11 customers: the 8 chat and survey customers plus the 3 directory accounts for Find an Account (accounts.yaml).
  expect(c).toMatchObject({ agents: 3, customers: 11, contacts: 8, tickets: 11, chats: 0, messages: 0, interventions: 0, incidents: 0, evaluations: 6, review_followups: 0 });
  expect(dbRows<{ n: number }>("SELECT COUNT(*) AS n FROM surveys WHERE status = 'replied'")[0].n).toBe(4);
  expect(dbRows<{ n: number }>("SELECT COUNT(*) AS n FROM evaluations e WHERE route = 'human_reviewer' AND NOT EXISTS (SELECT 1 FROM reviews r WHERE r.evaluation_id = e.id)")[0].n).toBe(3);
  expect(dbRows("SELECT 1 FROM evaluations WHERE approved_by IS NOT NULL")).toHaveLength(0);
  expect(dbRows("SELECT 1 FROM audit_events WHERE action IN ('chat.field_revealed','evaluation.recommendation_approved','review.upheld','review.overridden')")).toHaveLength(0);

  // And it equals a fresh seed, table by table
  const fresh = Object.fromEntries(TABLES.map((t) => [t, (dbRows<{ n: number }>(`SELECT COUNT(*) AS n FROM ${t}`)[0].n)]));
  expect(c).toEqual(fresh);
  const refRows = spawnSync(process.execPath, ["-e", `
    const D = require("module").createRequire(process.cwd() + "/packages/db/package.json")("better-sqlite3");
    const db = new D(process.argv[1], { readonly: true });
    const t = ${JSON.stringify(TABLES)};
    console.log(JSON.stringify(Object.fromEntries(t.map((x) => [x, db.prepare("SELECT COUNT(*) AS n FROM " + x).get().n]))));
  `, ref], { encoding: "utf8" });
  expect(JSON.parse(refRows.stdout)).toEqual(c);
});
