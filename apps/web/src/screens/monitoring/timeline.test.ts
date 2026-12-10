import { describe, expect, it } from "vitest";
import { tickStepSec, timelineModel } from "./timeline";
import { EFFORT_COLOUR } from "./monitoringView";
import { T0, detail } from "./fixtures";

const nowAt = (sec: number) => Date.parse(T0) + sec * 1000;

describe("focus timeline", () => {
  it("keeps the axis to five labels or fewer", () => {
    expect(tickStepSec(60)).toBe(15);
    expect(tickStepSec(600)).toBe(120);
    expect(tickStepSec(3 * 3600)).toBe(3600);
  });

  it("gives each person a lane in the order they first looked, with sessions placed by their times", () => {
    const m = timelineModel(detail(), nowAt(600), 600);
    expect(m.lanes.map((l) => l.name)).toEqual(["Chiew", "Aisha"]);
    const chiew = m.lanes[0].sessions;
    expect(chiew.map((s) => [Math.round(s.x), Math.round(s.w), s.responded])).toEqual([[30, 60, true], [120, 480, false]]);
    expect(chiew[1].label).toContain("No reply");
    expect(chiew[1].label).toContain("to now");
  });

  it("draws the waits beneath in their colours, and an open wait runs to now", () => {
    const m = timelineModel(detail(), nowAt(600), 600);
    expect(m.waits.map((w) => w.colour)).toEqual([EFFORT_COLOUR.queue, EFFORT_COLOUR.agent, EFFORT_COLOUR.customer]);
    expect(Math.round(m.waits[2].x + m.waits[2].w)).toBe(600);
    expect(m.nowX).toBe(600);
  });

  it("ends at the close time for an ended chat, with no now line", () => {
    const d = detail({ status: "ended", endedAt: new Date(nowAt(300)).toISOString(), pendingParty: null,
      timeline: [], waits: [{ party: "queue", from: T0, to: new Date(nowAt(30)).toISOString() }] });
    const m = timelineModel(d, nowAt(900), 300);
    expect(m.nowX).toBeNull();
    expect(Math.round(m.waits[0].w)).toBe(30);
    expect(m.ticks.length).toBeGreaterThan(0);
    expect(m.ticks.length).toBeLessThanOrEqual(6);
  });

  it("keeps a very short session visible", () => {
    const d = detail({ timeline: [{ ...detail().timeline[0], startedAt: T0, endedAt: new Date(nowAt(0.1)).toISOString() }] });
    const m = timelineModel(d, nowAt(3600), 600);
    expect(m.lanes[0].sessions[0].w).toBeGreaterThanOrEqual(2);
  });

  it("says when there is nothing to draw", () => {
    expect(timelineModel(detail({ timeline: [], waits: [] }), nowAt(10), 600).empty).toBe(true);
  });
});
