import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, isNotNull, ne } from "drizzle-orm";
import { schema } from "@dairis/db";
import { InteractionEffortDetail, MonitoringOverview, type ActivityFeedItem, type AgentActivity, type AppState, type AssistFigures, type AssistOffer, type ChannelEffort, type InteractionChannel, type PostActivitySignals, type StruggleAssessment } from "@dairis/contracts";
import { fillActivity, REPORT_COLUMNS } from "@dairis/scenarios";
import { HttpError, type AppContext } from "../context.js";
import { writeAudit } from "../audit/index.js";
import { patchState, stateOf } from "../airis/state.js";
import type { Person } from "../gold/people.js";
import { dayFigures, switchesPerHour, type DerivedSession } from "./derive.js";
import { clockDuration } from "./struggle.js";
import { readActivitySettings } from "./settings.js";
import { assessmentOf, buildSnapshot, customerNameOf, interactionOf, isOpenChat, personNameOf, struggleResultOf, waitSpansOf, type ChatRow, type InteractionView, type Snapshot, type World } from "./snapshot.js";
import type { StruggleResult } from "./struggle.js";
import { currentAssist, updateAssist } from "./assist.js";
import { pacingFigures, pausesOf, pauseSecOf, type PauseRecord } from "./pacing.js";
import { isCompanySide } from "../chats/waiting.js";

/**
 * Agent Activity (docs/agent-activity.md): records focus signals, builds Agent Monitoring (overview, interaction detail, CSV report)
 * and records struggle level changes. Every figure is worked out from the stored signals, messages and audit rows at the time asked.
 */

const CHANNELS: InteractionChannel[] = ["whatsapp", "live_chat", "email"];
const LEVEL_RANK = { help: 0, watch: 1, none: 2 } as const;

export const scopeOf = (viewer: Person): "team" | "self" => (viewer.permissions.includes("monitoring.view_team") ? "team" : "self");

// ---------- signals ----------

/** When activity.updated was last published, per person (in memory: a restart only repeats an event). */
const lastUpdate = new WeakMap<AppContext, Map<string, number>>();

/**
 * POST /v1/activity/signals. With tracking off every signal is dropped and nothing is written. A signal on a chat outside the session's
 * world (or an unknown chat) is dropped. Times are clamped: never in the future, never older than maxSignalAgeSec, never before the
 * tab's previous signal. One activity.signals_recorded audit row per batch, with counts only. activity.updated at most once per
 * updateEverySec per person. Then Airis re-assesses the open chats the batch touched.
 */
export async function recordSignals(ctx: AppContext, personId: string, world: World, body: PostActivitySignals, now = new Date()): Promise<{ accepted: number; dropped: number }> {
  if (!readActivitySettings(ctx).trackingEnabled) return { accepted: 0, dropped: body.signals.length };
  const cfg = ctx.scenarios.agentActivity.tracking;
  const chatIds = [...new Set(body.signals.flatMap((s) => (s.chatId ? [s.chatId] : [])))];
  const worldOf = new Map(chatIds.length ? ctx.db.select({ id: schema.chats.id, world: schema.chats.world }).from(schema.chats).where(inArray(schema.chats.id, chatIds)).all().map((c) => [c.id, c.world]) : []);
  const keep = body.signals.filter((s) => s.chatId === null || worldOf.get(s.chatId) === world);
  const nowMs = now.getTime();
  const floor = nowMs - cfg.maxSignalAgeSec * 1000;
  const prev = ctx.db
    .select({ at: schema.focusSignals.at })
    .from(schema.focusSignals)
    .where(and(eq(schema.focusSignals.personId, personId), eq(schema.focusSignals.tabId, body.tabId)))
    .orderBy(desc(schema.focusSignals.at))
    .limit(1)
    .get();
  let last = prev ? Date.parse(prev.at) : -Infinity;
  const receivedAt = now.toISOString();
  const rows = keep.map((s) => {
    const t = Math.max(last, floor, Math.min(nowMs, Date.parse(s.at)));
    last = t;
    return { id: `fs-${randomUUID()}`, personId, tabId: body.tabId, surface: body.surface, world, kind: s.kind, chatId: s.chatId, at: new Date(t).toISOString(), receivedAt };
  });
  const kinds: Record<string, number> = {};
  for (const r of rows) kinds[r.kind] = (kinds[r.kind] ?? 0) + 1;
  ctx.db.transaction((tx) => {
    for (const r of rows) tx.insert(schema.focusSignals).values(r).run();
  });
  writeAudit(ctx.db, { actor: personId, action: "activity.signals_recorded", target: personId, payload: { surface: body.surface, accepted: rows.length, dropped: body.signals.length - rows.length, kinds } });

  let seen = lastUpdate.get(ctx);
  if (!seen) lastUpdate.set(ctx, (seen = new Map()));
  const prevAt = seen.get(personId);
  if (rows.length && (prevAt === undefined || nowMs - prevAt >= cfg.updateEverySec * 1000)) {
    seen.set(personId, nowMs);
    ctx.bus.publish({ type: "activity.updated", personId });
  }
  const touched = new Set(rows.flatMap((r) => (r.chatId ? [r.chatId] : [])));
  if (touched.size) await assessStruggleChanges(ctx, now, touched);
  return { accepted: rows.length, dropped: body.signals.length - rows.length };
}

// ---------- struggle level changes ----------

/**
 * Under the chat's lock: stores the new level in the chat state, audits airis.struggle_changed and publishes it, then makes or clears
 * the proactive assistance offer (assist.ts). False when nothing changed.
 */
function recordStruggleChange(ctx: AppContext, chatId: string, result: StruggleResult, now: Date): boolean {
  const fresh = ctx.db.select().from(schema.chats).where(eq(schema.chats.id, chatId)).get();
  if (!fresh || !isOpenChat(fresh)) return false;
  const from = stateOf(fresh).struggle?.level ?? "none";
  if (from === result.level) return false;
  const cfg = ctx.scenarios.agentActivity.struggle;
  patchState(ctx.db, chatId, { struggle: { level: result.level, since: now.toISOString(), cause: result.likelyCause } });
  writeAudit(ctx.db, {
    actor: "airis",
    action: "airis.struggle_changed",
    target: chatId,
    payload: { level: result.level, from, likelyCause: result.likelyCause, agentId: fresh.agentId, signals: result.signals.map((s) => s.code), ruleVersion: cfg.ruleVersion, thresholds: cfg.thresholds },
  });
  updateAssist(ctx, fresh, from, result, cfg.ruleVersion, now);
  ctx.bus.publish({ type: "airis.struggle_changed", chatId, agentId: fresh.agentId, level: result.level, likelyCause: result.likelyCause });
  return true;
}

/**
 * Airis assesses every open chat (or only `only`) and records each level change once. Runs on the scheduler tick and after each
 * signal batch. Nothing runs while tracking is off. Returns how many chats changed level.
 */
export async function assessStruggleChanges(ctx: AppContext, now = new Date(), only?: Set<string>): Promise<number> {
  if (!readActivitySettings(ctx).trackingEnabled) return 0;
  let changed = 0;
  for (const world of ["telco", "ewallet"] as const) {
    const open = ctx.db
      .select({ id: schema.chats.id })
      .from(schema.chats)
      .where(and(eq(schema.chats.world, world), ne(schema.chats.section, "ended"), isNotNull(schema.chats.agentId)))
      .all()
      .filter((c) => !only || only.has(c.id));
    if (!open.length) continue;
    const snap = buildSnapshot(ctx, world, now);
    for (const { id } of open) {
      const chat = snap.chatById.get(id);
      const result = chat && struggleResultOf(snap, chat);
      if (!chat || !result || (stateOf(chat).struggle?.level ?? "none") === result.level) continue;
      if (await ctx.engine.exclusive(id, () => recordStruggleChange(ctx, id, result, now))) changed++;
    }
  }
  return changed;
}

/** ChatDetail.struggle: the assessment of an open chat; null while tracking is off or the chat is queued or ended. */
export function chatStruggle(ctx: AppContext, chat: ChatRow, now = new Date()): StruggleAssessment | null {
  if (!isOpenChat(chat) || !readActivitySettings(ctx).trackingEnabled) return null;
  const snap = buildSnapshot(ctx, chat.world, now);
  return assessmentOf(snap, snap.chatById.get(chat.id) ?? chat);
}

/** ChatDetail.assist: Airis's current proactive assistance offer while the level stays raised, else null. */
export const chatAssist = (ctx: AppContext, chat: ChatRow): AssistOffer | null => currentAssist(ctx, chat);

// ---------- cooldown effectiveness and assistance figures ----------

interface DayRecords {
  pauses: PauseRecord[];
  /** Per person: chat.send_pause_override and chat.send_pause_exception rows today. */
  overrides: Map<string, number>;
  bypasses: Map<string, number>;
  /** Per agent: assistance offers today and the feedback on them. */
  assist: Map<string, AssistFigures>;
}

const bump = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1);

/**
 * Today's send pauses (docs/behavioral-intelligence.md 5.3), the pause overrides and essential bypasses the send path audited, and the
 * proactive assistance offers and feedback. An audit row counts for its actor when that is a person, else for the chat's agent.
 */
function dayRecords(snap: Snapshot): DayRecords {
  const chats = snap.chats
    .filter((c) => c.agentId)
    .map((c) => ({ chatId: c.id, agentId: c.agentId, pauseSec: pauseSecOf(c.channel, snap.sendPauseSec, snap.pacing.liveChatPauseSec), messages: snap.messages.get(c.id) ?? [], spans: waitSpansOf(snap, c) }));
  const pauses = pausesOf({ chats, sessions: snap.sessions, dayStart: snap.dayStart, nowMs: snap.nowMs });
  const overrides = new Map<string, number>();
  const bypasses = new Map<string, number>();
  const assist = new Map<string, AssistFigures>();
  const figures = (k: string) => {
    let f = assist.get(k);
    if (!f) assist.set(k, (f = { offered: 0, opened: 0, used: 0, dismissed: 0 }));
    return f;
  };
  for (const c of snap.chats) {
    for (const a of snap.audits.get(c.id) ?? []) {
      const at = Date.parse(a.at);
      if (at < snap.dayStart || at > snap.nowMs) continue;
      const who = snap.people.has(a.actor) ? a.actor : c.agentId;
      if (!who) continue;
      if (a.action === "chat.send_pause_override") bump(overrides, who);
      else if (a.action === "chat.send_pause_exception") bump(bypasses, who);
      else if (a.action === "airis.assist_offered") figures(c.agentId ?? who).offered++;
      else if (a.action === "airis.assist_feedback") {
        let action: unknown;
        try {
          action = JSON.parse(a.payload ?? "{}").action;
        } catch {
          // an unreadable row is skipped
        }
        if (action === "opened" || action === "used" || action === "dismissed") figures(who)[action]++;
      }
    }
  }
  return { pauses, overrides, bypasses, assist };
}

const sumAssist = (list: AssistFigures[]): AssistFigures =>
  list.reduce((n, f) => ({ offered: n.offered + f.offered, opened: n.opened + f.opened, used: n.used + f.used, dismissed: n.dismissed + f.dismissed }), { offered: 0, opened: 0, used: 0, dismissed: 0 });

// ---------- Agent Monitoring ----------

/** When the interaction started waiting on the agent side (or in the queue), for "longest wait"; null when it is not waiting. */
function waitingSinceOf(snap: Snapshot, v: InteractionView): number | null {
  const i = v.interaction;
  if (i.status === "queued") return Date.parse(v.waits[0]?.from ?? i.createdAt);
  if (i.status === "open" && isCompanySide(i.pendingParty)) {
    const since = snap.waits.get(i.chatId)?.waitingSince;
    return since ? Date.parse(since) : null;
  }
  return null;
}

/** Open first (help, then watch, then longest wait), then ended today, newest first. Self scope: the viewer's own chats only. */
function interactionsInScope(snap: Snapshot, viewer: Person, scope: "team" | "self"): InteractionView[] {
  const chats = snap.chats.filter((c) => (c.section !== "ended" || Date.parse(snap.closes.get(c.id) ?? c.createdAt) >= snap.dayStart) && (scope === "team" || c.agentId === viewer.id));
  const views = chats.map((c) => interactionOf(snap, c));
  const since = new Map(views.map((v) => [v.interaction.chatId, waitingSinceOf(snap, v)]));
  return views.sort((a, b) => {
    const ea = a.interaction.status === "ended" ? 1 : 0;
    const eb = b.interaction.status === "ended" ? 1 : 0;
    if (ea !== eb) return ea - eb;
    if (ea) return (b.interaction.endedAt ?? "").localeCompare(a.interaction.endedAt ?? "");
    const la = LEVEL_RANK[a.interaction.struggle.level];
    const lb = LEVEL_RANK[b.interaction.struggle.level];
    if (la !== lb) return la - lb;
    const sa = since.get(a.interaction.chatId) ?? Infinity;
    const sb = since.get(b.interaction.chatId) ?? Infinity;
    if (sa !== sb) return sa - sb;
    return b.interaction.createdAt.localeCompare(a.interaction.createdAt);
  });
}

function appStateOf(snap: Snapshot, personId: string): { appState: AppState; lastSeenAt: string | null } {
  const tabs = snap.tabs.filter((t) => t.personId === personId);
  const lastSeenAt = tabs.map((t) => t.lastSignalAt).sort().at(-1) ?? null;
  const live = tabs.filter((t) => !t.stale);
  // A hidden page sends no heartbeat, so a hidden tab stays hidden however long it is quiet; a visible tab that goes quiet is not seen.
  const appState: AppState = live.some((t) => t.visible && t.focused) ? "focused" : live.some((t) => t.visible) ? "visible_unfocused" : tabs.some((t) => !t.visible) ? "hidden" : "not_seen";
  return { appState, lastSeenAt };
}

function agentActivityOf(snap: Snapshot, person: NonNullable<ReturnType<Snapshot["people"]["get"]>>, views: InteractionView[], day: DayRecords): AgentActivity {
  const sessions = snap.sessions.filter((s) => s.personId === person.id);
  const current = sessions.filter((s) => s.endReason === "open").sort((a, b) => b.startMs - a.startMs)[0];
  const mine = snap.chats.filter((c) => c.agentId === person.id);
  const responses = mine.flatMap((c) => snap.messages.get(c.id) ?? []).filter((m) => m.sender === "agent" && Date.parse(m.sentAt) >= snap.dayStart && Date.parse(m.sentAt) <= snap.nowMs).length;
  const open = views.filter((v) => v.interaction.agentId === person.id && v.interaction.status === "open");
  return {
    agentId: person.id,
    name: person.name,
    role: person.role,
    team: person.team,
    status: snap.world === "ewallet" ? person.liveStatus : person.status,
    ...appStateOf(snap, person.id),
    currentChat: current ? { chatId: current.chatId, customerName: customerNameOf(snap, current.chatId), channel: current.channel, since: current.startedAt } : null,
    slots: { used: mine.filter((c) => c.section !== "ended").length, max: person.maxSlots },
    today: dayFigures(sessions, snap.dayStart, snap.nowMs, responses),
    needsHelp: open.filter((v) => v.interaction.struggle.level === "help").length,
    watch: open.filter((v) => v.interaction.struggle.level === "watch").length,
    pacing: pacingFigures(day.pauses.filter((p) => p.agentId === person.id), day.overrides.get(person.id) ?? 0, day.bypasses.get(person.id) ?? 0),
    assist: day.assist.get(person.id) ?? { offered: 0, opened: 0, used: 0, dismissed: 0 },
  };
}

/** Recent Activity from the derived sessions and the struggle changes of today, newest first, at most 30. */
function recentActivity(snap: Snapshot, sessions: DerivedSession[], chatIds: Set<string>): ActivityFeedItem[] {
  const feed = snap.cfg.monitoring.feed;
  const items: ActivityFeedItem[] = [];
  const add = (atMs: number, personName: string, kind: ActivityFeedItem["kind"], text: string, chatId: string | null) => {
    if (atMs >= snap.dayStart && atMs <= snap.nowMs) items.push({ at: new Date(atMs).toISOString(), personName, kind, text, chatId });
  };
  const byTab = new Map<string, DerivedSession[]>();
  for (const s of sessions) byTab.set(`${s.personId}\u0000${s.tabId}`, [...(byTab.get(`${s.personId}\u0000${s.tabId}`) ?? []), s]);
  for (const list of byTab.values()) {
    list.sort((a, b) => a.startMs - b.startMs);
    list.forEach((s, k) => {
      const prev = list[k - 1];
      const next = list[k + 1];
      const person = s.personName;
      const customer = customerNameOf(snap, s.chatId);
      if (prev && prev.endReason === "switched" && prev.endMs === s.startMs) add(s.startMs, person, "switched", fillActivity(feed.switched, { person, from: customerNameOf(snap, prev.chatId), to: customer }), s.chatId);
      else if (prev && (prev.endReason === "app_hidden" || prev.endReason === "window_blur" || prev.endReason === "stale")) add(s.startMs, person, "returned", fillActivity(feed.returned, { person, customer }), s.chatId);
      else add(s.startMs, person, "opened", fillActivity(s.surface === "monitoring" ? feed.lookedIn : feed.opened, { person, customer }), s.chatId);
      if (s.responseTimes.length) add(s.responseTimes[0], person, "replied", fillActivity(feed.replied, { person, customer }), s.chatId);
      const away = clockDuration(((next?.startMs ?? snap.nowMs) - s.endMs) / 1000);
      if (s.endReason === "app_hidden") add(s.endMs, person, "app_hidden", fillActivity(feed.appHidden, { person, duration: away }), s.chatId);
      if (s.endReason === "window_blur") add(s.endMs, person, "window_blur", fillActivity(feed.windowBlur, { person, duration: away }), s.chatId);
      if (s.endReason === "stale") add(s.endMs, person, "stale", fillActivity(feed.stale, { person, customer }), s.chatId);
    });
  }
  for (const chatId of chatIds) {
    for (const a of snap.audits.get(chatId) ?? []) {
      if (a.action !== "airis.struggle_changed") continue;
      let p: { level?: string; agentId?: string } = {};
      try {
        p = JSON.parse(a.payload ?? "{}");
      } catch {
        // an unreadable row is skipped
      }
      const level = p.level === "watch" || p.level === "help" || p.level === "none" ? p.level : null;
      if (!level) continue;
      const person = personNameOf(snap, p.agentId ?? snap.chatById.get(chatId)?.agentId ?? null);
      add(Date.parse(a.at), person, "struggle", fillActivity(feed.struggle[level], { person, customer: customerNameOf(snap, chatId) }), chatId);
    }
  }
  return items.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 30);
}

/** GET /v1/monitoring/overview. Team scope with monitoring.view_team; everyone else sees their own figures and chats. */
export function monitoringOverview(ctx: AppContext, viewer: Person, world: World, now = new Date()): MonitoringOverview {
  const snap = buildSnapshot(ctx, world, now);
  const scope = scopeOf(viewer);
  const views = interactionsInScope(snap, viewer, scope);
  const people = [...snap.people.values()].filter((p) => (scope === "team" ? p.role === "Agent" && p.team === viewer.team : p.id === viewer.id));
  const day = dayRecords(snap);
  const agents = people.map((p) => agentActivityOf(snap, p, views, day));
  const inScope = new Set(people.map((p) => p.id));
  const open = views.filter((v) => v.interaction.status !== "ended");
  const waiting = open.map((v) => waitingSinceOf(snap, v)).filter((t): t is number => t !== null);
  const sum = (f: (a: AgentActivity) => number) => agents.reduce((n, a) => n + f(a), 0);
  const focusSec = sum((a) => a.today.focusSec);
  const activeSec = Math.min(focusSec, sum((a) => a.today.activeSec));
  const avg = (list: InteractionView[], f: (v: InteractionView) => number) => (list.length ? Math.round(list.reduce((n, v) => n + f(v), 0) / list.length) : 0);
  const channels: ChannelEffort[] = CHANNELS.map((channel) => {
    const list = views.filter((v) => v.interaction.channel === channel);
    return {
      channel,
      open: list.filter((v) => v.interaction.status !== "ended").length,
      ended: list.filter((v) => v.interaction.status === "ended").length,
      avgEffortSec: avg(list, (v) => v.interaction.effort.effortSec),
      avgFocusSec: avg(list, (v) => v.interaction.effort.focusSec),
      avgElapsedSec: avg(list, (v) => v.interaction.effort.elapsedSec),
      avgCustomerWaitSec: avg(list, (v) => v.interaction.effort.customerWaitSec),
    };
  });
  const scopeSessions = snap.sessions.filter((s) => scope === "team" || s.personId === viewer.id);
  return MonitoringOverview.parse({
    generatedAt: now.toISOString(),
    scope,
    world,
    trackingEnabled: snap.trackingEnabled,
    totals: {
      agentsOnline: agents.filter((a) => a.status === "available").length,
      openInteractions: open.length,
      openByChannel: Object.fromEntries(CHANNELS.map((c) => [c, open.filter((v) => v.interaction.channel === c).length])),
      focusSec,
      activeSec,
      inactiveFocusSec: focusSec - activeSec,
      sessionsWithoutResponse: sum((a) => a.today.sessionsWithoutResponse),
      switchesPerHour: switchesPerHour(sum((a) => a.today.switches), focusSec),
      needsHelp: open.filter((v) => v.interaction.struggle.level === "help").length,
      customersWaiting: waiting.length,
      longestWaitSec: waiting.length ? Math.max(0, Math.round((snap.nowMs - Math.min(...waiting)) / 1000)) : 0,
    },
    agents,
    interactions: views.map((v) => v.interaction),
    channels,
    recent: recentActivity(snap, scopeSessions, new Set(views.map((v) => v.interaction.chatId))),
    pacing: pacingFigures(day.pauses.filter((p) => inScope.has(p.agentId)), [...inScope].reduce((n, id) => n + (day.overrides.get(id) ?? 0), 0), [...inScope].reduce((n, id) => n + (day.bypasses.get(id) ?? 0), 0)),
    assist: sumAssist(agents.map((a) => a.assist)),
    caveat: snap.cfg.monitoring.caveat,
  });
}

/** GET /v1/monitoring/chats/{id}: the interaction with its focus timeline and waits. 404 for an unknown chat or one of the other world; 403 in self scope for someone else's chat. */
export function interactionDetail(ctx: AppContext, viewer: Person, world: World, chatId: string, now = new Date()): InteractionEffortDetail {
  const chat = ctx.db.select().from(schema.chats).where(eq(schema.chats.id, chatId)).get();
  if (!chat || chat.world !== world) throw new HttpError(404, `Chat ${chatId} not found`);
  if (scopeOf(viewer) === "self" && chat.agentId !== viewer.id) throw new HttpError(403, "You can see your own chats only");
  const snap = buildSnapshot(ctx, world, now);
  const v = interactionOf(snap, snap.chatById.get(chatId)!);
  return InteractionEffortDetail.parse({ ...v.interaction, timeline: v.sessions, waits: v.waits });
}

const csvCell = (v: string | number | null) => {
  if (v === null) return "";
  if (typeof v === "number") return String(v);
  // A cell that starts like a formula is read as text by spreadsheet apps.
  const safe = /^[=+\-@]/.test(v) ? `'${v}` : v;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** GET /v1/monitoring/report.csv: one row per interaction of the overview (same scope), columns and labels from agent-activity.yaml. */
export function monitoringReport(ctx: AppContext, viewer: Person, world: World, now = new Date()): { csv: string; fileName: string; rows: number; scope: "team" | "self" } {
  const overview = monitoringOverview(ctx, viewer, world, now);
  const { columns, labels, fileName } = ctx.scenarios.agentActivity.monitoring.report;
  const rows = overview.interactions.map((i) => {
    const values: Record<(typeof REPORT_COLUMNS)[number], string | number | null> = {
      chatId: i.chatId,
      customerName: i.customerName,
      channel: labels.channel[i.channel],
      agentName: i.agentName,
      status: labels.status[i.status],
      pendingParty: i.pendingParty ? labels.pendingParty[i.pendingParty] : null,
      createdAt: i.createdAt,
      endedAt: i.endedAt,
      closeReason: i.closeReason,
      ...i.effort,
      sessions: i.sessions,
      sessionsWithoutResponse: i.sessionsWithoutResponse,
      responses: i.responses,
      struggleLevel: labels.level[i.struggle.level],
      likelyCause: i.struggle.likelyCauseLabel,
      signals: i.struggle.signals.map((s) => s.label).join("; "),
    };
    return REPORT_COLUMNS.map((k) => csvCell(values[k])).join(",");
  });
  const header = REPORT_COLUMNS.map((k) => csvCell(columns[k])).join(",");
  const day = now.toISOString().slice(0, 10);
  return { csv: [header, ...rows].join("\r\n") + "\r\n", fileName: `${fileName}-${world}-${day}.csv`, rows: rows.length, scope: overview.scope };
}
