import type { ActivitySurface, AgentDayFigures, FocusEndReason, FocusSession, InteractionChannel } from "@dairis/contracts";

/**
 * Focus sessions (docs/agent-activity.md section 3), worked out from the raw focus signals, the confirmed API actions, the replies
 * and the chat close times. Pure: the same input always gives the same sessions. Times are ms since the epoch inside, ISO outside.
 */

/** A half-open time span [from, to) in ms. */
export type Interval = [number, number];

/** Sorted, non-overlapping, without empty spans. Overlaps count once. */
export function union(spans: Interval[]): Interval[] {
  const sorted = spans.filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  const out: Interval[] = [];
  for (const [a, b] of sorted) {
    const last = out.at(-1);
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

/** Each span cut to [lo, hi). */
export const clip = (spans: Interval[], lo: number, hi: number): Interval[] => spans.flatMap(([a, b]): Interval[] => (Math.min(b, hi) > Math.max(a, lo) ? [[Math.max(a, lo), Math.min(b, hi)]] : []));

/** Length of the union, in ms. */
export const totalMs = (spans: Interval[]) => union(spans).reduce((n, [a, b]) => n + (b - a), 0);

/** Whole seconds from ms. */
export const secOf = (ms: number) => Math.max(0, Math.round(ms / 1000));

export interface RawSignal {
  personId: string;
  tabId: string;
  surface: ActivitySurface;
  kind: string;
  chatId: string | null;
  at: string;
}
/** A confirmed API action (send, draft check, verify, articulate, inquiry, waiting switch) by a person on a chat. */
export interface ActionPoint {
  personId: string;
  chatId: string;
  at: string;
}
/** An agent reply delivered or held in a chat. */
export interface ResponsePoint {
  chatId: string;
  at: string;
}

export interface DeriveInput {
  signals: RawSignal[];
  actions?: ActionPoint[];
  responses?: ResponsePoint[];
  /** chatId to the time the chat closed. A session never opens on a chat at or after its close. */
  closes?: Record<string, string>;
  now: Date;
  activeWindowSec: number;
  staleAfterSec: number;
  people?: Record<string, { name: string; role: string }>;
  channels?: Record<string, InteractionChannel>;
}

/** A focus session with the spans behind its figures (internal: the API strips them before anything leaves). */
export interface DerivedSession extends FocusSession {
  tabId: string;
  startMs: number;
  /** The end, or now while the session is open. */
  endMs: number;
  /** Active handling inside the session (input windows, compose spans, API actions), already a union. */
  activeSpans: Interval[];
  /** Compose spans inside the session, already a union. */
  composeSpans: Interval[];
  /** Replies (delivered or held) in the chat during the session. */
  responseTimes: number[];
}

/** What one browser tab last showed. */
export interface TabState {
  personId: string;
  tabId: string;
  surface: ActivitySurface;
  lastSignalAt: string;
  chatId: string | null;
  visible: boolean;
  focused: boolean;
  /** Silent for more than staleAfterSec. */
  stale: boolean;
  /** The id of the tab's open session, if any. */
  openSessionId: string | null;
}

interface RawSession {
  personId: string;
  tabId: string;
  surface: ActivitySurface;
  chatId: string;
  startMs: number;
  endMs: number | null;
  reason: FocusEndReason;
}

interface TabRun {
  sessions: RawSession[];
  inputs: Array<{ chatId: string | null; t: number }>;
  compose: Array<{ chatId: string; span: Interval }>;
  state: TabState;
}

/** The state machine for one tab. Signals must be in time order (the API clamps them so they are). */
function runTab(personId: string, tabId: string, signals: RawSignal[], closes: Map<string, number>, nowMs: number, staleMs: number): TabRun {
  const sessions: RawSession[] = [];
  const inputs: TabRun["inputs"] = [];
  const compose: TabRun["compose"] = [];
  const composing = new Map<string, number>();
  let chat: string | null = null;
  // A tab is taken as visible and focused until it says otherwise: the first signal of a tab comes from a page in use.
  let visible = true;
  let focused = true;
  let surface: ActivitySurface = signals[0]?.surface ?? "workbench";
  let last: number | null = null;
  let open: RawSession | null = null;

  const end = (at: number, reason: FocusEndReason) => {
    if (!open) return;
    sessions.push({ ...open, endMs: Math.max(open.startMs, at), reason });
    open = null;
  };
  const closedBy = (chatId: string, at: number) => {
    const c = closes.get(chatId);
    return c !== undefined && c <= at;
  };
  const maybeOpen = (at: number) => {
    if (!open && chat && visible && focused && !closedBy(chat, at)) open = { personId, tabId, surface, chatId: chat, startMs: at, endMs: null, reason: "open" };
  };
  /** Ends the open session if its chat closed, or the tab went silent, before `t`. */
  const expire = (t: number) => {
    if (!open || last === null) return;
    const closeAt = closes.get(open.chatId);
    const staleAt = last + staleMs;
    if (closeAt !== undefined && closeAt <= t && closeAt <= staleAt) end(closeAt, "chat_closed");
    else if (t > staleAt) end(last, "stale");
  };

  for (const s of signals) {
    const t = Date.parse(s.at);
    if (!Number.isFinite(t) || t > nowMs) continue;
    expire(t);
    // Every signal names the chat on screen, so a missed chat_selected or chat_cleared is caught here.
    if (s.chatId !== chat) {
      end(t, s.chatId === null ? "cleared" : "switched");
      chat = s.chatId;
    }
    switch (s.kind) {
      case "chat_cleared":
        end(t, "cleared");
        chat = null;
        break;
      case "app_hidden":
        end(t, "app_hidden");
        visible = false;
        break;
      case "app_visible":
        visible = true;
        break;
      case "window_blur":
        end(t, "window_blur");
        focused = false;
        break;
      case "window_focus":
        focused = true;
        break;
      case "input":
        inputs.push({ chatId: s.chatId, t });
        break;
      case "compose_start":
        if (s.chatId && !composing.has(s.chatId)) composing.set(s.chatId, t);
        break;
      case "compose_end":
        if (s.chatId && composing.has(s.chatId)) {
          compose.push({ chatId: s.chatId, span: [composing.get(s.chatId)!, t] });
          composing.delete(s.chatId);
        }
        break;
      default:
        // chat_selected is handled above; heartbeat only keeps the tab alive.
        break;
    }
    surface = s.surface;
    last = t;
    maybeOpen(t);
  }
  expire(nowMs);
  for (const [chatId, from] of composing) compose.push({ chatId, span: [from, nowMs] });
  const openRaw = open as RawSession | null;
  if (openRaw) sessions.push(openRaw);
  const lastAt = last ?? nowMs;
  return {
    sessions,
    inputs,
    compose,
    state: { personId, tabId, surface, lastSignalAt: new Date(lastAt).toISOString(), chatId: chat, visible, focused, stale: nowMs - lastAt > staleMs, openSessionId: openRaw ? sessionId(openRaw) : null },
  };
}

const sessionId = (s: Pick<RawSession, "personId" | "tabId" | "startMs">) => `fs-${s.personId}-${s.tabId}-${s.startMs}`;

function groupByTab(signals: RawSignal[]) {
  const byTab = new Map<string, { personId: string; tabId: string; signals: Array<RawSignal & { i: number }> }>();
  signals.forEach((s, i) => {
    const key = `${s.personId}\u0000${s.tabId}`;
    let g = byTab.get(key);
    if (!g) byTab.set(key, (g = { personId: s.personId, tabId: s.tabId, signals: [] }));
    g.signals.push({ ...s, i });
  });
  // Time order, ties in the order received.
  for (const g of byTab.values()) g.signals.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.i - b.i);
  return [...byTab.values()].sort((a, b) => a.personId.localeCompare(b.personId) || a.tabId.localeCompare(b.tabId));
}

function runAll(input: DeriveInput) {
  const nowMs = input.now.getTime();
  const staleMs = input.staleAfterSec * 1000;
  const closes = new Map(Object.entries(input.closes ?? {}).map(([k, v]) => [k, Date.parse(v)]));
  return groupByTab(input.signals).map((g) => runTab(g.personId, g.tabId, g.signals, closes, nowMs, staleMs));
}

/**
 * Focus sessions from the signals, per person and tab. A session is one stretch with a chat on screen, the app visible and the window
 * focused. It ends switched, cleared, app_hidden, window_blur, chat_closed, stale (silent for staleAfterSec, ended at the last signal),
 * or stays open. Active handling is the union of [input, input + activeWindowSec], the compose spans and the person's API actions on
 * the chat (each also [t, t + activeWindowSec]), clipped to the session. Responded: a reply was delivered or held in the chat during it.
 * Sessions are in start order.
 */
export function deriveFocusSessions(input: DeriveInput): DerivedSession[] {
  const nowMs = input.now.getTime();
  const aw = input.activeWindowSec * 1000;
  const actions = input.actions ?? [];
  const responses = (input.responses ?? []).map((r) => ({ chatId: r.chatId, t: Date.parse(r.at) }));
  const out: DerivedSession[] = [];
  for (const run of runAll(input)) {
    for (const s of run.sessions) {
      const endMs = s.endMs ?? nowMs;
      if (endMs <= s.startMs) continue;
      const inWindow = (t: number) => t >= s.startMs && t <= endMs;
      const inputSpans = run.inputs.filter((x) => x.chatId === s.chatId).map((x): Interval => [x.t, x.t + aw]);
      const mine = actions.filter((a) => a.personId === s.personId && a.chatId === s.chatId).map((a) => Date.parse(a.at));
      const composeSpans = union(clip(run.compose.filter((c) => c.chatId === s.chatId).map((c) => c.span), s.startMs, endMs));
      const activeSpans = union(clip([...inputSpans, ...composeSpans, ...mine.map((t): Interval => [t, t + aw])], s.startMs, endMs));
      const responseTimes = responses.filter((r) => r.chatId === s.chatId && inWindow(r.t)).map((r) => r.t);
      const focusSec = secOf(endMs - s.startMs);
      const activeSec = Math.min(focusSec, secOf(totalMs(activeSpans)));
      const person = input.people?.[s.personId];
      out.push({
        id: sessionId(s),
        personId: s.personId,
        personName: person?.name ?? s.personId,
        role: person?.role ?? "",
        surface: s.surface,
        chatId: s.chatId,
        channel: input.channels?.[s.chatId] ?? "whatsapp",
        startedAt: new Date(s.startMs).toISOString(),
        endedAt: s.endMs === null ? null : new Date(endMs).toISOString(),
        endReason: s.reason,
        focusSec,
        activeSec,
        inactiveSec: focusSec - activeSec,
        composeSec: Math.min(activeSec, secOf(totalMs(composeSpans))),
        responded: responseTimes.length > 0,
        actions: mine.filter(inWindow).length,
        tabId: s.tabId,
        startMs: s.startMs,
        endMs,
        activeSpans,
        composeSpans,
        responseTimes,
      });
    }
  }
  return out.sort((a, b) => a.startMs - b.startMs || a.personId.localeCompare(b.personId) || a.tabId.localeCompare(b.tabId));
}

/** What each tab shows at `now`, from the same state machine as deriveFocusSessions. */
export function deriveTabStates(input: DeriveInput): TabState[] {
  return runAll(input).map((r) => r.state);
}

/** The focus span of a session. */
export const focusSpan = (s: Pick<DerivedSession, "startMs" | "endMs">): Interval => [s.startMs, s.endMs];

/** One person's focus, active and compose time over some sessions, as unions: two tabs open at once count once. */
export function personTotals(sessions: DerivedSession[], lo = -Infinity, hi = Infinity) {
  const focusMs = totalMs(clip(sessions.map(focusSpan), lo, hi));
  const activeMs = Math.min(focusMs, totalMs(clip(sessions.flatMap((s) => s.activeSpans), lo, hi)));
  const composeMs = Math.min(activeMs, totalMs(clip(sessions.flatMap((s) => s.composeSpans), lo, hi)));
  return { focusMs, activeMs, composeMs };
}

/** Switches per hour of focus, one decimal; 0 with under one minute of focus. */
export const switchesPerHour = (switches: number, focusSec: number) => (focusSec < 60 ? 0 : Math.round((switches / (focusSec / 3600)) * 10) / 10);

/** One person's figures for a day (sessions overlapping [lo, hi)). responses is counted by the caller from the replies. */
export function dayFigures(sessions: DerivedSession[], lo: number, hi: number, responses: number): AgentDayFigures {
  const inDay = sessions.filter((s) => s.endMs > lo && s.startMs < hi);
  const t = personTotals(inDay, lo, hi);
  const focusSec = secOf(t.focusMs);
  const activeSec = Math.min(focusSec, secOf(t.activeMs));
  const switches = inDay.filter((s) => s.endReason === "switched").length;
  return {
    focusSec,
    activeSec,
    inactiveFocusSec: focusSec - activeSec,
    composeSec: Math.min(activeSec, secOf(t.composeMs)),
    sessions: inDay.length,
    sessionsWithoutResponse: inDay.filter((s) => !s.responded).length,
    switches,
    switchesPerHour: switchesPerHour(switches, focusSec),
    focusLosses: inDay.filter((s) => s.endReason === "app_hidden" || s.endReason === "window_blur").length,
    responses,
  };
}
