import { afterEach, describe, expect, it, vi } from "vitest";
import { columnPct, debounce, durationWords, effortLanes, effortRows, effortScale, effortSummary, filterInteractions, isMonitoringEvent, kpiTiles, liveSeconds, partWidths, pendingLabel, pendingPill, secondsUntil, sectionTitles, sessionsLabel, struggleView } from "./monitoringView";
import { T0, at, effort, interaction, overview } from "./fixtures";

const now = (sec: number) => Date.parse(T0) + sec * 1000;
afterEach(() => vi.useRealTimers());

describe("Agent Monitoring labels", () => {
  it("writes accumulated time in words for the tiles", () => {
    expect(durationWords(45)).toBe("45 s");
    expect(durationWords(750)).toBe("12 min");
    expect(durationWords(150)).toBe("2 min 30 s");
    expect(durationWords(3900)).toBe("1 h 05 min");
  });

  it("moves running timers on from the API's time, and leaves stopped ones alone", () => {
    expect(liveSeconds(80, T0, now(10), true)).toBe(90);
    expect(liveSeconds(80, T0, now(10), false)).toBe(80);
    expect(secondsUntil(at(24), now(0))).toBe(24);
    expect(secondsUntil(null, now(0))).toBe(0);
    expect(secondsUntil(at(-5), now(0))).toBe(0);
  });

  it("titles the sections as the agent's own when the scope is self", () => {
    expect(sectionTitles("self").agents).toBe("Your Activity");
    expect(sectionTitles("team").agents).toBe("Agents");
  });

  it("shows help in the bold critical tone that may blink, watch in pastel amber, and nothing at none", () => {
    expect(struggleView("help")).toEqual({ tone: "critical", label: "Needs Help", blink: true });
    expect(struggleView("watch")).toEqual({ tone: "watch", label: "Watch" });
    expect(struggleView("none")).toBeNull();
  });

  it("names who an interaction waits on", () => {
    expect(pendingLabel({ status: "open", pendingParty: "internal" })).toBe("Internal Team");
    expect(pendingLabel({ status: "queued", pendingParty: null })).toBe("In Queue");
    expect(pendingLabel({ status: "ended", pendingParty: null })).toBe("Ended");
    expect(pendingPill({ status: "open", pendingParty: "agent" })).toBe("Waiting on Agent");
    expect(pendingPill({ status: "queued", pendingParty: null })).toBe("In Queue");
    expect(sessionsLabel(5, 2)).toBe("5 · 2 without reply");
    expect(sessionsLabel(4, 0)).toBe("4");
  });
});

describe("KPI row", () => {
  it("lists the nine team figures, with the help pill only when a chat needs help", () => {
    const tiles = kpiTiles(overview(), now(0));
    expect(tiles.map((t) => t.label)).toEqual(["Agents Online", "Open Interactions", "Focus Time", "Active Handling", "Inactive Focus", "Sessions Without Response", "Switches per Hour", "Chats Needing Help", "Longest Customer Wait"]);
    expect(tiles.find((t) => t.key === "openInteractions")?.note).toBe("WhatsApp 2 · Live Chat 1 · Email 1");
    expect(tiles.find((t) => t.key === "needsHelp")?.status?.tone).toBe("critical");
    expect(tiles.find((t) => t.key === "switches")?.value).toBe("7.5");
    const calm = kpiTiles(overview({ totals: { ...overview().totals, needsHelp: 0 } }), now(0));
    expect(calm.find((t) => t.key === "needsHelp")?.status).toBeUndefined();
  });

  it("ticks the longest wait while someone waits, and drops Agents Online for an agent's own view", () => {
    expect(kpiTiles(overview(), now(10)).find((t) => t.key === "longestWait")?.value).toBe("1:30");
    const nobody = overview({ totals: { ...overview().totals, customersWaiting: 0 } });
    expect(kpiTiles(nobody, now(10)).find((t) => t.key === "longestWait")?.value).toBe("–");
    expect(kpiTiles(overview({ scope: "self" }), now(0)).map((t) => t.key)).not.toContain("agentsOnline");
  });
});

describe("Effort to Resolution bar", () => {
  it("splits handling and waiting into two lanes, the customer's wait by who it was on", () => {
    const l = effortLanes(effort({ externalWaitSec: 40 }));
    expect(l.handling.map((p) => [p.key, p.sec])).toEqual([["active", 180], ["inactive", 120]]);
    expect(l.waiting.map((p) => [p.key, p.sec])).toEqual([["queue", 30], ["agent", 180], ["internal", 60], ["external", 40], ["customer", 90]]);
  });

  it("names an external dependency as its own pending party", () => {
    expect(pendingPill({ status: "open", pendingParty: "external" })).toBe("Waiting on External Party");
    expect(effortRows(effort()).map((r) => r.label)).toEqual(expect.arrayContaining(["Of Which Waiting on Agent", "Of Which External Dependency"]));
  });

  it("puts every row on one scale and drops parts at zero", () => {
    expect(effortScale([effort(), effort({ waitingOnCustomerSec: 1000 })])).toBe(1270);
    expect(effortScale([])).toBe(1);
    const w = partWidths(effortLanes(effort({ inactiveFocusSec: 0 })).handling, 360);
    expect(w).toEqual([{ part: expect.objectContaining({ key: "active" }), pct: 50 }]);
  });

  it("names every part in the bar's accessible name and in the table view", () => {
    expect(effortSummary(effort())).toBe("Effort to Resolution 3:00. Handling: active handling 3:00, inactive focus 2:00. Waiting: queue 0:30, waiting on agent 3:00, internal dependency 1:00, external dependency 0:00, waiting on customer 1:30.");
    expect(effortRows(effort()).map((r) => r.label)).toContain("Of Which Internal Dependency");
    expect(effortRows(effort())).toHaveLength(14);
  });

  it("sizes channel bars against the largest in the column", () => {
    expect(columnPct(30, [30, 60])).toBe(50);
    expect(columnPct(0, [0, 0])).toBe(0);
  });
});

describe("interactions and refetching", () => {
  it("filters open and ended interactions", () => {
    const rows = [interaction({ chatId: "a" }), interaction({ chatId: "b", status: "ended", pendingParty: null }), interaction({ chatId: "c", status: "queued", pendingParty: null })];
    expect(filterInteractions(rows, "open").map((r) => r.chatId)).toEqual(["a", "c"]);
    expect(filterInteractions(rows, "ended").map((r) => r.chatId)).toEqual(["b"]);
    expect(filterInteractions(rows, "all")).toHaveLength(3);
  });

  it("refetches on activity, struggle and chat events only", () => {
    for (const type of ["activity.updated", "airis.struggle_changed", "chat.assigned", "chat.closed", "chat.waiting_changed", "message.received"]) expect(isMonitoringEvent({ type } as never)).toBe(true);
    for (const type of ["survey.sent", "guidance.updated", "evaluation.created"]) expect(isMonitoringEvent({ type } as never)).toBe(false);
  });

  it("debounces a burst of events into one refetch", () => {
    vi.useFakeTimers();
    const fn = vi.fn();
    const d = debounce(fn, 500);
    d.call(); vi.advanceTimersByTime(300); d.call(); vi.advanceTimersByTime(499);
    expect(fn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(fn).toHaveBeenCalledTimes(1);
    d.call(); d.cancel(); vi.advanceTimersByTime(1000);
    expect(fn).toHaveBeenCalledTimes(1);
  });
});
