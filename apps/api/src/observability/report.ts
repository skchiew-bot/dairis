import { and, eq, gte, inArray, ne, sql } from "drizzle-orm";
import { schema } from "@dairis/db";
import { ApiHealthReport, Trace, type World } from "@dairis/contracts";
import { redact } from "../audit/index.js";
import type { AppContext } from "../context.js";
import { requestWindowOf, type RequestSample } from "./requests.js";

/**
 * GET /v1/observability/api and GET /v1/observability/trace/:correlationId (docs/behavioral-intelligence.md section 10).
 * Both keep to the caller's world: a row that names a chat of the other world is left out. Summaries are built from a short list of
 * safe payload fields only, so no draft, message text, revealed value or full personal value can reach them.
 */

/** Nearest-rank percentile of sorted values (0 when there are none). */
export function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1];
}

const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

/** The world of each id that is a chat. Ids that are not chats are not in the map. */
function chatWorlds(ctx: AppContext, ids: Array<string | null | undefined>): Map<string, World> {
  const wanted = [...new Set(ids.filter((x): x is string => !!x))];
  const out = new Map<string, World>();
  for (let i = 0; i < wanted.length; i += 500) {
    const part = wanted.slice(i, i + 500);
    for (const r of ctx.db.select({ id: schema.chats.id, world: schema.chats.world }).from(schema.chats).where(inArray(schema.chats.id, part)).all()) out.set(r.id, r.world);
  }
  return out;
}

/** A row belongs to the caller's world unless it names a chat of the other world (or, for a request with no chat, came from a session of the other world). */
const inWorld = (worlds: Map<string, World>, world: World, chatId: string | null | undefined, ownWorld?: World | null) => {
  const w = chatId ? worlds.get(chatId) : undefined;
  if (w) return w === world;
  return !ownWorld || ownWorld === world;
};

export function apiHealthReport(ctx: AppContext, world: World): ApiHealthReport {
  const window = requestWindowOf(ctx);
  const now = window.now();
  const since = new Date(now - window.windowMs).toISOString();
  const samples = window.recent();

  const usage = ctx.db
    .select({ task: schema.aiUsage.task, provider: schema.aiUsage.provider, chatId: schema.aiUsage.chatId, latencyMs: schema.aiUsage.latencyMs, tokensIn: schema.aiUsage.tokensIn, tokensOut: schema.aiUsage.tokensOut, costRm: schema.aiUsage.costRm })
    .from(schema.aiUsage)
    .where(and(gte(schema.aiUsage.at, since), eq(schema.aiUsage.cacheHit, false), ne(schema.aiUsage.provider, "simulated")))
    .all();
  const calls = ctx.db
    .select({ target: schema.auditEvents.target, payload: schema.auditEvents.payload })
    .from(schema.auditEvents)
    .where(and(eq(schema.auditEvents.action, "ai.call"), gte(schema.auditEvents.at, since), sql`json_extract(${schema.auditEvents.payload}, '$.error') IS NOT NULL`))
    .all();
  const worlds = chatWorlds(ctx, [...samples.map((s) => s.chatId), ...usage.map((u) => u.chatId), ...calls.map((c) => c.target)]);

  const byRoute = new Map<string, { method: string; route: string; ms: number[]; errors: number }>();
  for (const s of samples) {
    if (!inWorld(worlds, world, s.chatId, s.world)) continue;
    const key = `${s.method} ${s.route}`;
    let g = byRoute.get(key);
    if (!g) byRoute.set(key, (g = { method: s.method, route: s.route, ms: [], errors: 0 }));
    g.ms.push(s.ms);
    if (s.status >= 500) g.errors++;
  }
  const routes = [...byRoute.values()]
    .map((g) => {
      const ms = [...g.ms].sort((a, b) => a - b);
      return { method: g.method, route: g.route, count: ms.length, errors: g.errors, p50Ms: round(percentile(ms, 50)), p95Ms: round(percentile(ms, 95)), maxMs: round(ms.at(-1) ?? 0) };
    })
    .sort((a, b) => a.route.localeCompare(b.route) || a.method.localeCompare(b.method));

  const byTask = new Map<string, { task: string; provider: string; calls: number; failures: number; ms: number[]; tokensIn: number; tokensOut: number; costRm: number }>();
  const group = (task: string, provider: string) => {
    const key = `${task}|${provider}`;
    let g = byTask.get(key);
    if (!g) byTask.set(key, (g = { task, provider, calls: 0, failures: 0, ms: [], tokensIn: 0, tokensOut: 0, costRm: 0 }));
    return g;
  };
  for (const u of usage) {
    if (!inWorld(worlds, world, u.chatId)) continue;
    const g = group(u.task, u.provider);
    g.calls++;
    if (u.latencyMs !== null) g.ms.push(u.latencyMs);
    g.tokensIn += u.tokensIn;
    g.tokensOut += u.tokensOut;
    g.costRm += u.costRm;
  }
  for (const c of calls) {
    if (!inWorld(worlds, world, c.target)) continue;
    const p = parse(c.payload);
    if (typeof p.task === "string" && typeof p.provider === "string") group(p.task, p.provider).failures++;
  }
  const ai = [...byTask.values()]
    .map((g) => {
      const ms = [...g.ms].sort((a, b) => a - b);
      return { task: g.task, provider: g.provider, calls: Math.max(g.calls, g.failures), failures: g.failures, p50Ms: round(percentile(ms, 50)), p95Ms: round(percentile(ms, 95)), tokensIn: g.tokensIn, tokensOut: g.tokensOut, costRm: round(g.costRm, 4) };
    })
    .sort((a, b) => a.task.localeCompare(b.task) || a.provider.localeCompare(b.provider));

  return ApiHealthReport.parse({ generatedAt: new Date(now).toISOString(), windowSec: Math.round(window.windowMs / 1000), routes, ai });
}

// ---------- Trace ----------

function parse(payload: string | null): Record<string, unknown> {
  if (!payload) return {};
  try {
    const v = JSON.parse(payload) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Payload fields that are ids, codes, counts or labels. Anything else (texts, drafts, values, before and after) never reaches a summary. */
const SAFE_FIELDS = [
  "task", "provider", "model", "route", "result", "reason", "field", "area", "status", "error", "note", "promptVersion", "confidence",
  "tokensIn", "tokensOut", "costRm", "latencyMs", "step", "mode", "kind", "channel", "party", "choice", "verdict", "source", "queue", "rule",
  "style", "inquiry", "permission", "method", "ttlSeconds", "length", "count", "action", "check", "useRewrite", "sendAnyway",
] as const;

const words = (s: string) => s.replace(/[._]/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().trim();
const sentence = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

function details(p: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const k of SAFE_FIELDS) {
    const v = p[k];
    if (typeof v === "number" || typeof v === "boolean") parts.push(`${words(k)} ${v}`);
    else if (typeof v === "string" && v) parts.push(`${words(k)} ${redact(v).slice(0, 60)}`);
  }
  return parts.join(", ");
}

const SOURCE_ORDER = { request: 0, ai_usage: 1, audit: 2 } as const;

/** Everything one correlation id caused, oldest first, kept to the caller's world. */
export function traceOf(ctx: AppContext, correlationId: string, world: World): Trace {
  const audits = ctx.db.select().from(schema.auditEvents).where(eq(schema.auditEvents.correlationId, correlationId)).orderBy(sql`rowid`).all();
  const usage = ctx.db.select().from(schema.aiUsage).where(eq(schema.aiUsage.correlationId, correlationId)).orderBy(sql`rowid`).all();
  const requests: RequestSample[] = requestWindowOf(ctx).byCorrelation(correlationId);
  const worlds = chatWorlds(ctx, [...audits.map((a) => a.target), ...usage.map((u) => u.chatId), ...requests.map((r) => r.chatId)]);

  type Item = Trace["items"][number] & { order: number };
  const items: Item[] = [];
  let n = 0;
  for (const r of requests) {
    if (!inWorld(worlds, world, r.chatId, r.world)) continue;
    items.push({ at: new Date(r.at).toISOString(), source: "request", action: `${r.method} ${r.route}`, actor: r.actor, target: r.chatId, summary: `Request answered with status ${r.status}`, latencyMs: r.ms, order: n++ });
  }
  for (const u of usage) {
    if (!inWorld(worlds, world, u.chatId)) continue;
    const tokens = u.cacheHit ? "served from the cache" : `${u.tokensIn} tokens in, ${u.tokensOut} out`;
    const version = u.promptVersion ? ` · prompt ${u.promptVersion}` : "";
    items.push({ at: u.at, source: "ai_usage", action: u.task, actor: null, target: u.chatId ?? u.evaluationId, summary: `${sentence(words(u.task))} on ${u.provider} (${u.model}) · ${tokens}${version}`, latencyMs: u.latencyMs, order: n++ });
  }
  for (const a of audits) {
    if (!inWorld(worlds, world, a.target)) continue;
    const p = parse(a.payload);
    const more = details(p);
    const latency = typeof p.latencyMs === "number" ? p.latencyMs : null;
    items.push({ at: a.at, source: "audit", action: a.action, actor: a.actor, target: a.target, summary: `${sentence(words(a.action))}${more ? ` · ${more}` : ""}`, latencyMs: latency, order: n++ });
  }
  items.sort((x, y) => x.at.localeCompare(y.at) || SOURCE_ORDER[x.source] - SOURCE_ORDER[y.source] || x.order - y.order);
  return Trace.parse({ correlationId, items: items.map(({ order: _order, ...rest }) => rest) });
}
