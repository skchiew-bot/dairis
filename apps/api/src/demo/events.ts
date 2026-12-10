import { sql } from "drizzle-orm";
import { schema } from "@dairis/db";
import { DemoEvents, type DemoEvent, type DemoEventCategory } from "@dairis/contracts";
import { demoEventRule } from "@dairis/scenarios";
import type { AppContext } from "../context.js";
import { LIVE_CUSTOMER_PREFIX } from "../live/world.js";
import { readDemoRun } from "./run.js";

/**
 * GET /v1/demo/events: the Simulator world's audit rows and AI calls (ai_usage) since the current run started (else since local midnight,
 * Malaysia time), as one stream, newest first. Categories and summaries come from demo-sets.yaml (events). A summary is filled only from
 * whitelisted payload fields that hold codes, counts or channel names: never a masked field's value, never typed text.
 */

const MYT_OFFSET_MS = 8 * 3600_000;
/** ai.call and ai.cache_hit duplicate the ai_usage rows, which carry the same call as an AI event. */
const AI_AUDIT = new Set(["ai.call", "ai.cache_hit"]);
/** Payload fields a summary may show. Everything else (texts, notes, ids, masked values) never reaches a summary. */
const PLACEHOLDERS = new Set(["channel", "waitingOn", "party", "kind", "reason", "number", "of", "passed", "step", "level", "from", "to", "action", "inquiry", "field", "verdict", "result", "resetSec", "setId", "target"]);
/** A code word, a short label or a number. Long strings and anything with a run of digits (a phone or NRIC fragment) are refused. */
const SAFE = /^[A-Za-z][A-Za-z0-9 _.:-]{0,39}$/;
const FIELD_LABELS: Record<string, string> = { nric: "NRIC", phone: "phone number", email: "email address", passport: "passport number", address: "address", accountNo: "account number" };

type AuditRow = typeof schema.auditEvents.$inferSelect & { rowid: number };
type UsageRow = typeof schema.aiUsage.$inferSelect & { rowid: number };
interface Item {
  event: DemoEvent;
  rowid: number;
  table: 0 | 1;
}

const sentence = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
const humanize = (code: string) => code.replace(/[_.]+/g, " ").replace(/\s+/g, " ").trim();
const parse = (payload: string | null): Record<string, unknown> => {
  try {
    const v = payload ? (JSON.parse(payload) as unknown) : {};
    return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

/** Start of the stream: the current run's reset, or local midnight (Malaysia time) when no set has run today. */
export function streamStart(ctx: AppContext, now: Date): string {
  const date = new Date(now.getTime() + MYT_OFFSET_MS).toISOString().slice(0, 10);
  const midnight = new Date(`${date}T00:00:00+08:00`).toISOString();
  const run = readDemoRun(ctx.db);
  return run && run.startedAt > midnight ? run.startedAt : midnight;
}

export function demoEvents(ctx: AppContext, q: { after?: string; limit: number }, now: Date = new Date()): DemoEvents {
  const from = streamStart(ctx, now);
  const cfg = ctx.scenarios.demo.events;
  const channelLabels = ctx.scenarios.channels.labels as Record<string, string>;
  const chats = new Map(ctx.db.select({ id: schema.chats.id, world: schema.chats.world }).from(schema.chats).all().map((c) => [c.id, c.world]));
  const evaluationChat = new Map(ctx.db.select({ id: schema.evaluations.id, chatId: schema.evaluations.chatId }).from(schema.evaluations).all().map((e) => [e.id, e.chatId]));
  const people = ctx.db.select({ id: schema.agents.id, name: schema.agents.name }).from(schema.agents).all();
  const personName = (who: string) => people.find((p) => p.id === who || p.name.toLowerCase() === who.toLowerCase())?.name;
  const isLiveChat = (id: unknown) => typeof id === "string" && chats.get(id) === "ewallet";

  const audits = ctx.db.all<AuditRow>(sql`SELECT rowid, id, actor, action, target, payload, at, correlation_id AS correlationId FROM audit_events WHERE at >= ${from} ORDER BY at, rowid`);
  // The expression of index ai_usage_page: the seeded WhatsApp history (about 290,000 rows) is skipped without being read.
  const usage = ctx.db.all<UsageRow>(
    sql`SELECT rowid, id, evaluation_id AS evaluationId, task, provider, model, tokens_in AS tokensIn, tokens_out AS tokensOut, cost_rm AS costRm, at, chat_id AS chatId, cache_hit AS cacheHit, correlation_id AS correlationId, latency_ms AS latencyMs FROM ai_usage WHERE (NOT (id >= 'use-wa-' AND id < 'use-wa.')) AND at >= ${from} ORDER BY at, rowid`,
  );

  /** Live (e-wallet) rows never appear in the Simulator stream. */
  const liveAudit = (a: AuditRow, p: Record<string, unknown>) =>
    a.action.startsWith("live.") || a.action.startsWith("auth.live") || p.world === "ewallet" || isLiveChat(a.target) || isLiveChat(p.chatId) || (a.target ?? "").startsWith(LIVE_CUSTOMER_PREFIX);

  const actorLabel = (actor: string) => {
    if (actor === "airis") return "Airis";
    if (actor === "simulator") return "Simulator";
    if (actor === "system") return "System";
    if (actor === "admin") return "Admin";
    if (actor.startsWith("channel:")) return channelLabels[actor.slice(8)] ?? "Channel";
    return personName(actor) ?? sentence(humanize(actor));
  };

  const value = (key: string, raw: unknown): string | null => {
    if (typeof raw === "number") return Number.isFinite(raw) && !/\d{4,}/.test(String(raw)) ? String(raw) : null;
    if (typeof raw === "boolean") return raw ? "yes" : "no";
    if (typeof raw !== "string" || !SAFE.test(raw) || /\d{4,}/.test(raw)) return null;
    if (key === "channel" && channelLabels[raw]) return channelLabels[raw];
    if (key === "field") return FIELD_LABELS[raw] ?? humanize(raw);
    if (key === "setId") return ctx.scenarios.demo.sets.find((s) => s.id === raw)?.title ?? humanize(raw);
    return humanize(raw);
  };

  const summaryOf = (template: string, fields: Record<string, unknown>): string | null => {
    let ok = true;
    const out = template.replace(/\{(\w+)\}/g, (_, key: string) => {
      const v = PLACEHOLDERS.has(key) ? value(key, fields[key]) : null;
      if (v === null) ok = false;
      return v ?? "";
    });
    return ok ? out : null;
  };

  const items: Item[] = [];
  for (const a of audits) {
    if (AI_AUDIT.has(a.action)) continue;
    const p = parse(a.payload);
    if (liveAudit(a, p)) continue;
    const rule = demoEventRule(cfg.rules, a.action);
    const chatId = a.target && chats.has(a.target) ? a.target : typeof p.chatId === "string" && chats.has(p.chatId) ? p.chatId : null;
    const summary = (rule && summaryOf(rule.summary, { ...p, target: a.action === "settings.updated" ? a.target : undefined })) ?? sentence(humanize(a.action));
    items.push({
      rowid: a.rowid,
      table: 0,
      event: {
        id: a.id,
        at: a.at,
        category: (rule?.category ?? "system") as DemoEventCategory,
        action: a.action,
        actor: actorLabel(a.actor),
        chatId,
        correlationId: a.correlationId ?? null,
        summary,
        latencyMs: typeof p.latencyMs === "number" && p.latencyMs >= 0 ? p.latencyMs : null,
      },
    });
  }

  // Latency of each AI call: ai_usage.latency_ms where it is recorded, else the matching ai.call audit row (same task and chat, written just after).
  const callLatency = audits
    .filter((a) => a.action === "ai.call")
    .map((a) => ({ a, p: parse(a.payload), used: false }))
    .filter((x) => typeof x.p.latencyMs === "number");
  const latencyFor = (u: UsageRow): number | null => {
    if (typeof u.latencyMs === "number") return u.latencyMs;
    const t = Date.parse(u.at);
    const hit = callLatency.find((x) => !x.used && x.p.task === u.task && (x.a.target ?? null) === (u.chatId ?? null) && Math.abs(Date.parse(x.a.at) - t) <= 2000);
    if (!hit) return null;
    hit.used = true;
    return hit.p.latencyMs as number;
  };

  for (const u of usage) {
    const chatId = u.chatId ?? (u.evaluationId ? (evaluationChat.get(u.evaluationId) ?? null) : null);
    if (isLiveChat(chatId)) continue;
    const label = cfg.aiTasks[u.task] ?? sentence(humanize(u.task));
    const fill: Record<string, string> = { task: label, tokensIn: u.tokensIn.toLocaleString("en-MY"), tokensOut: u.tokensOut.toLocaleString("en-MY"), costRm: u.costRm.toFixed(4) };
    const summary = (u.cacheHit ? cfg.aiCacheHit : cfg.aiCall).replace(/\{(\w+)\}/g, (_, k: string) => fill[k] ?? "");
    items.push({
      rowid: u.rowid,
      table: 1,
      event: { id: u.id, at: u.at, category: "ai", action: u.task, actor: "Airis", chatId: chatId && chats.has(chatId) ? chatId : null, correlationId: u.correlationId ?? null, summary, latencyMs: u.cacheHit ? null : latencyFor(u) },
    });
  }

  // Oldest first, then cut at the cursor: only events newer than `after` are returned, newest first, at most `limit`.
  items.sort((x, y) => x.event.at.localeCompare(y.event.at) || x.table - y.table || x.rowid - y.rowid);
  const cut = q.after ? items.findIndex((i) => i.event.id === q.after) : -1;
  const newer = cut >= 0 ? items.slice(cut + 1) : items;
  // With a cursor the page is the oldest newer events, so a poll that falls behind catches up on the next one instead of skipping rows.
  const page = cut >= 0 ? newer.slice(0, q.limit) : newer.slice(-q.limit);
  const events = page.reverse().map((i) => i.event);
  return DemoEvents.parse({ events, lastId: events[0]?.id ?? q.after ?? null });
}
