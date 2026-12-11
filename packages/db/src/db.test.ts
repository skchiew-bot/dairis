import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getTableColumns, getTableName } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { DDL, openDb, schema } from "./index";
import { seed } from "./seed";
import { loadScenarios } from "@dairis/scenarios";
import { chargedCounts, generateWaHistory } from "./waHistory";

describe("demo database", () => {
  const { sqlite, db } = openDb(join(mkdtempSync(join(tmpdir(), "dairis-")), "test.db"));
  sqlite.exec(DDL);
  sqlite.transaction(() => seed(db))();
  const count = (t: string) => (sqlite.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n;

  it("has a DDL table for every Drizzle table", () => {
    const tables = new Set((sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map((r) => r.name));
    for (const t of Object.values(schema)) expect(tables.has(getTableName(t))).toBe(true);
  });

  it("has the same columns in the DDL as in the Drizzle schema", () => {
    for (const t of Object.values(schema)) {
      const ddl = (sqlite.prepare(`PRAGMA table_info(${getTableName(t)})`).all() as { name: string }[]).map((c) => c.name).sort();
      const drizzle = Object.values(getTableColumns(t)).map((c) => c.name).sort();
      expect({ table: getTableName(t), columns: ddl }).toEqual({ table: getTableName(t), columns: drizzle });
    }
  });

  it("seeds the simulated November month as aggregate ai_usage rows that sum to 14,990", () => {
    const row = sqlite.prepare("SELECT COUNT(*) AS n, ROUND(SUM(cost_rm), 2) AS cost, SUM(tokens_in) AS tin, SUM(transcription_min) AS min FROM ai_usage WHERE task = 'monthly_volume'").get() as { n: number; cost: number; tin: number; min: number };
    expect(row).toEqual({ n: 4, cost: 14990, tin: 398_600_000, min: 240_136 });
  });

  it("stores each earlier evaluation's decisive confidence and its stages", () => {
    const rows = sqlite.prepare("SELECT id, confidence, stages FROM evaluations WHERE id IN ('EV-88213','EV-88140','EV-88067') ORDER BY id").all() as { id: string; confidence: number; stages: string }[];
    expect(rows.map((r) => [r.id, r.confidence, JSON.parse(r.stages).map((s: { confidence: number | null }) => s.confidence)])).toEqual([["EV-88067", 0.88, [0.88, null]], ["EV-88140", 0.71, [0.58, 0.71]], ["EV-88213", 0.93, [0.64, 0.93]]]);
  });

  it("marks seeded reviews as historical", () => {
    const ids = (sqlite.prepare("SELECT id FROM reviews").all() as { id: string }[]).map((r) => r.id);
    expect(ids).toEqual(["RV-H-EV-88140"]);
  });

  it("seeds the expected start state", () => {
    expect({ agents: count("agents"), customers: count("customers"), contacts: count("contacts"), tickets: count("tickets"), surveys: count("surveys"), evaluations: count("evaluations"), chats: count("chats") }).toEqual({ agents: 3, customers: 10, contacts: 8, tickets: 11, surveys: 4, evaluations: 6, chats: 0 });
  });

  it("starts with three cases waiting for a human reviewer", () => {
    const pending = sqlite.prepare("SELECT COUNT(*) AS n FROM evaluations e WHERE route='human_reviewer' AND NOT EXISTS (SELECT 1 FROM reviews r WHERE r.evaluation_id=e.id)").get() as { n: number };
    expect(pending.n).toBe(3);
  });

  it("keeps the simulated account fields in the same form on every customer, and chat_inquiries starts empty", () => {
    const rows = sqlite.prepare("SELECT account_no, email, passport_full FROM customers WHERE account_no IS NOT NULL").all() as { account_no: string; email: string; passport_full: string | null }[];
    expect(rows).toHaveLength(7);
    for (const r of rows) {
      expect(r.account_no).toMatch(/^KM-\d{8}$/);
      expect(r.email).toMatch(/@example\.com$/);
      if (r.passport_full) expect(r.passport_full).toMatch(/^[A-Z]0000\d{4}$/);
    }
    expect(rows.some((r) => r.passport_full)).toBe(true);
    expect(count("chat_inquiries")).toBe(0);
  });

  it("stores only fictional identifiers", () => {
    const rows = sqlite.prepare("SELECT nric_full, phone_full FROM customers").all() as { nric_full: string; phone_full: string }[];
    for (const r of rows) {
      expect(r.nric_full).toMatch(/^\d{6}-(18|19|20)-\d{4}$/);
      expect(r.phone_full).toMatch(/-000 /);
    }
  });

  it("marks Mei Ling's earlier ticket as disputed and Jason's as open", () => {
    const status = (id: string) => (sqlite.prepare("SELECT status FROM tickets WHERE id=?").get(id) as { status: string }).status;
    expect(status("DEMO-103655")).toBe("disputed");
    expect(status("DEMO-103402")).toBe("open");
  });

  it("seeds the demo people with roles and permissions; reviewers take no chats", () => {
    const rows = sqlite.prepare("SELECT id, name, role, permissions, max_slots AS maxSlots, status FROM agents ORDER BY rowid").all() as { id: string; name: string; role: string; permissions: string; maxSlots: number; status: string }[];
    expect(rows.map((r) => [r.id, r.name, r.role, JSON.parse(r.permissions), r.maxSlots, r.status])).toEqual([
      ["chiew", "Chiew", "Agent", ["gold_case.submit"], 3, "offline"],
      ["aisyah", "Aisyah R.", "QA Reviewer", ["gold_case.submit", "gold_case.review"], 0, "offline"],
      ["rina", "Rina K.", "Team Lead", ["gold_case.submit", "gold_case.review"], 0, "offline"],
    ]);
  });

  const inWorld = (t: string, world: string) => (sqlite.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE world = ?`).get(world) as { n: number }).n;

  it("seeds five earlier resolved tickets, ten Gold Cases and two playbooks", () => {
    expect(inWorld("gold_cases", "telco")).toBe(10);
    expect((sqlite.prepare("SELECT COUNT(*) AS n FROM gold_case_versions v JOIN gold_cases g ON g.id = v.gold_case_id WHERE g.world = 'telco'").get() as { n: number }).n).toBe(10);
    expect(inWorld("playbooks", "telco")).toBe(2);
    expect((sqlite.prepare("SELECT COUNT(*) AS n FROM tickets WHERE id IN ('DEMO-102977','DEMO-102841','DEMO-102760','DEMO-102655','DEMO-102912') AND status='resolved'").get() as { n: number }).n).toBe(5);
  });

  it("sets each Gold Case header status by the rule in docs/gold-cases.md", () => {
    const rows = sqlite.prepare("SELECT id, status, live_version AS live FROM gold_cases WHERE world = 'telco' ORDER BY id").all() as { id: string; status: string; live: number | null }[];
    expect(rows.map((r) => `${r.id}:${r.status}:${r.live}`)).toEqual(["GC-011:approved:1", "GC-012:approved:1", "GC-013:approved:1", "GC-014:approved:1", "GC-015:approved:1", "GC-016:pending_review:null", "GC-017:returned:null", "GC-018:withdrawn:null", "GC-019:approved:1", "GC-020:pending_review:null"]);
    expect((sqlite.prepare("SELECT status, live_version AS live FROM playbooks WHERE id='PB-022'").get() as { status: string; live: number }).status).toBe("approved");
  });

  it("seeds Sutera Pay's Live Gold Cases and playbooks in the ewallet world, with no new tickets or customers", () => {
    const rows = sqlite.prepare("SELECT id, status, live_version AS live FROM gold_cases WHERE world = 'ewallet' ORDER BY id").all() as { id: string; status: string; live: number | null }[];
    expect(rows.map((r) => `${r.id}:${r.status}:${r.live}`)).toEqual(["GC-SP-001:approved:1", "GC-SP-002:approved:1", "GC-SP-003:approved:1", "GC-SP-004:pending_review:null"]);
    expect((sqlite.prepare("SELECT id FROM playbooks WHERE world = 'ewallet' ORDER BY id").all() as { id: string }[]).map((r) => r.id)).toEqual(["PB-SP-001", "PB-SP-002"]);
    expect((sqlite.prepare("SELECT COUNT(*) AS n FROM tickets WHERE id IN ('DEMO-100412','DEMO-100437')").get() as { n: number }).n).toBe(0);
    expect((sqlite.prepare("SELECT action FROM audit_events WHERE target='GC-SP-001' ORDER BY at").all() as { action: string }[]).map((r) => r.action)).toEqual(["gold_case.submitted", "gold_case.approved"]);
  });

  it("writes an audit history for the seeded Gold Cases", () => {
    const actions = (sqlite.prepare("SELECT action FROM audit_events WHERE target='GC-018' ORDER BY at").all() as { action: string }[]).map((r) => r.action);
    expect(actions).toEqual(["gold_case.submitted", "gold_case.approved", "gold_case.withdrawn"]);
  });
});

describe("WhatsApp reply consolidation history", () => {
  const { sqlite, db } = openDb(join(mkdtempSync(join(tmpdir(), "dairis-wa-")), "wa.db"));
  sqlite.exec(DDL);
  sqlite.transaction(() => seed(db))();
  const wa = loadScenarios().waCost;

  it("seeds a mid-size telco line (about 40,000 and 25,000 service messages a month), and charges only above 1,000 from October", () => {
    const rows = sqlite.prepare("SELECT month, number_id AS n, COUNT(*) AS sent, SUM(charged) AS charged FROM wa_service_messages GROUP BY month, number_id").all() as { month: string; n: string; sent: number; charged: number }[];
    for (const r of rows.filter((x) => x.month < "2026-12")) {
      const [lo, hi] = r.n === "KM-CARE" ? [35_000, 45_000] : [22_000, 28_000];
      expect(r.sent).toBeGreaterThan(lo);
      expect(r.sent).toBeLessThan(hi);
      expect(r.charged).toBe(r.month < "2026-10" ? 0 : r.sent - 1000);
    }
    // December runs to 6 Dec (6/31 of a month), and past the allowance everything is charged
    for (const r of rows.filter((x) => x.month === "2026-12")) {
      expect(r.sent).toBeGreaterThan(1000);
      expect(r.sent).toBeLessThan(r.n === "KM-CARE" ? 9000 : 6000);
      expect(r.charged).toBe(r.sent - 1000);
    }
  });

  it("is deterministic: the same seed gives the same rows", () => {
    expect(JSON.stringify(generateWaHistory(wa))).toBe(JSON.stringify(generateWaHistory(wa)));
  });

  it("fills the BSP invoices from the generated charged counts, keeping the +4 KM-BIZ November variance", () => {
    const charged = chargedCounts(generateWaHistory(wa).messages);
    for (const inv of wa.bspInvoices) {
      expect(inv.billed).toBe((charged[`${inv.month}|${inv.numberId}`] ?? 0) + (inv.variance ?? 0));
      expect(inv.amountRm).toBeCloseTo(inv.billed! * wa.rateRm, 2);
    }
    expect(wa.bspInvoices.filter((i) => i.variance)).toHaveLength(1);
  });

  it("seeds pilot and December LLM rows with the use-wa- prefix and the new columns", () => {
    const rows = sqlite.prepare("SELECT * FROM ai_usage WHERE id LIKE 'use-wa-%'").all() as Record<string, unknown>[];
    expect(rows.length).toBeGreaterThan(500);
    expect(rows.every((r) => r.chat_id && r.full_history_tokens_est !== null)).toBe(true);
    expect(rows.some((r) => r.cache_hit === 1)).toBe(true);
    expect(rows.some((r) => (r.tokens_cached as number) > 0)).toBe(true);
    expect(rows.every((r) => String(r.at) >= "2026-11" && String(r.at) < "2026-12-07")).toBe(true);
  });

  it("refuses UPDATE on the append-only tables and an early DELETE", () => {
    // The two ewallet_ tables are empty after the seed, so give each a row to refuse.
    sqlite.prepare("INSERT INTO ewallet_wa_service_messages (id, at, month, number_id, queue, conversation_id, sender, text, avoidable_rule, charged) VALUES ('t', ?, '2026-12', 'SP-CARE', 'Sutera Pay Care', 'chat-x', 'agent', 'Hello', NULL, 0)").run(new Date().toISOString());
    sqlite.prepare("INSERT INTO ewallet_reply_interventions (id, at, chat_id, queue, number_id, actor_type, actor_id, kind) VALUES ('t', ?, 'chat-x', 'Sutera Pay Care', 'SP-CARE', 'agent', 'chiew', 'held')").run(new Date().toISOString());
    for (const t of ["reply_interventions", "wa_service_messages", "ai_usage", "audit_events", "ewallet_wa_service_messages", "ewallet_reply_interventions"]) {
      expect(() => sqlite.prepare(`UPDATE ${t} SET at = at`).run(), t).toThrow(/append-only/);
      expect(() => sqlite.prepare(`DELETE FROM ${t}`).run(), t).toThrow(/retention/);
    }
  });

  it("allows DELETE only for rows older than the retention days", () => {
    sqlite.prepare("INSERT INTO audit_events (id, actor, action, target, payload, at) VALUES ('old', 'x', 'test', null, null, '2010-01-01T00:00:00Z'), ('new', 'x', 'test', null, null, ?)").run(new Date().toISOString());
    expect(sqlite.prepare("DELETE FROM audit_events WHERE id = 'old'").run().changes).toBe(1);
    expect(() => sqlite.prepare("DELETE FROM audit_events WHERE id = 'new'").run()).toThrow(/retention/);
    // a shorter retention setting makes more rows deletable
    sqlite.prepare("INSERT INTO settings (key, value) VALUES ('replyConsolidation.retentionDays', '30')").run();
    sqlite.prepare("INSERT INTO audit_events (id, actor, action, at) VALUES ('mid', 'x', 'test', '2026-01-01T00:00:00Z')").run();
    expect(sqlite.prepare("DELETE FROM audit_events WHERE id = 'mid'").run().changes).toBe(1);
  });
});
