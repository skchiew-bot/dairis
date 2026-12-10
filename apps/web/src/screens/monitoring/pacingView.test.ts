import { describe, expect, it } from "vitest";
import { AgentActivity, EMPTY_PACING } from "@dairis/contracts";
import { titleCase } from "../../ui/copy";
import { overview } from "./fixtures";
import { otherWaitLabel, pacingAgents, pacingTiles, ratePercent } from "./pacingView";

const agent = (agentId: string, name: string, pacing: Partial<typeof EMPTY_PACING> = {}) => AgentActivity.parse({
  agentId, name, role: "Agent", team: "Broadband", status: "available", appState: "focused", lastSeenAt: null, currentChat: null,
  slots: { used: 1, max: 3 },
  today: { focusSec: 0, activeSec: 0, inactiveFocusSec: 0, composeSec: 0, sessions: 0, sessionsWithoutResponse: 0, switches: 0, switchesPerHour: 0, focusLosses: 0, responses: 0 },
  needsHelp: 0, watch: 0, pacing: { ...EMPTY_PACING, ...pacing },
});

describe("Cooldown Effectiveness", () => {
  it("defaults to no cooldowns when an older API leaves pacing out", () => {
    expect(overview().pacing).toEqual(EMPTY_PACING);
    expect(pacingTiles(overview().pacing)).toBeNull();
  });
  it("words the figures, labels in Title Case", () => {
    const tiles = pacingTiles({ pauses: 4, redirected: 3, servedOther: 2, overrides: 1, essentialBypasses: 1, redirectRate: 0.75, avgOtherWaitAtStartSec: 130, avgOtherWaitAtEndSec: 40 })!;
    const by = Object.fromEntries(tiles.map((t) => [t.key, t]));
    expect(by.redirected.value).toBe("75%");
    expect(by.redirected.note).toBe("3 of 4 cooldowns · Another chat opened");
    expect(by.otherWait.value).toBe("2 min 10 s to 40 s");
    for (const t of tiles) expect(t.label).toBe(titleCase(t.label));
  });
  it("says when no other customer was waiting", () => {
    expect(otherWaitLabel({ avgOtherWaitAtStartSec: 0, avgOtherWaitAtEndSec: 0 })).toBe("–");
    const t = pacingTiles({ ...EMPTY_PACING, pauses: 1 })!.find((x) => x.key === "otherWait")!;
    expect(t.note).toBe("No other customer was waiting");
  });
  it("holds the rate to 0 to 100", () => {
    expect(ratePercent(1.4)).toBe("100%");
    expect(ratePercent(0.333)).toBe("33%");
  });
  it("lists agents with cooldowns, most first", () => {
    const rows = pacingAgents([agent("a", "Aisha"), agent("b", "Ben", { pauses: 2 }), agent("c", "Chiew", { pauses: 5 }), agent("d", "Dina", { overrides: 1 })]);
    expect(rows.map((a) => a.name)).toEqual(["Chiew", "Ben", "Dina"]);
  });
});
