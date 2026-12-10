import { describe, expect, it } from "vitest";
import { cleanNote, dependencyLine, isDependency, pendingCaption, PARTY_LABEL, QUICK_SWITCH, showsWaitTimer, takesNote, turnLabel, waitingBody } from "./pendingView";

const AT = "2026-12-10T01:32:00.000Z"; // 9:32 am in Kuala Lumpur

describe("pending party labels", () => {
  it("names all four parties in Title Case", () => {
    expect(Object.values(PARTY_LABEL)).toEqual(["Waiting for Agent", "Waiting for Customer", "Waiting for Internal Team", "Waiting for External Party"]);
  });
  it("swaps agent and customer on one click, and sends a dependency back to the agent", () => {
    expect(QUICK_SWITCH).toEqual({ agent: "customer", customer: "agent", internal: "agent", external: "agent" });
  });
  it("takes a note only for an internal team or an external party", () => {
    expect([takesNote("agent"), takesNote("customer"), takesNote("internal"), takesNote("external")]).toEqual([false, false, true, true]);
  });
});

describe("the waiting request body", () => {
  it("sends a trimmed note with a dependency", () => {
    expect(waitingBody("internal", "  Billing   team ")).toEqual({ waitingOn: "internal", note: "Billing team" });
    expect(waitingBody("external", "The courier")).toEqual({ waitingOn: "external", note: "The courier" });
  });
  it("never sends an empty note, or a note for agent and customer", () => {
    expect(waitingBody("internal", "   ")).toEqual({ waitingOn: "internal" });
    expect(waitingBody("customer", "Billing team")).toEqual({ waitingOn: "customer" });
    expect(waitingBody("agent")).toEqual({ waitingOn: "agent" });
  });
  it("cuts a note to the API's 80 characters", () => {
    expect(cleanNote("x".repeat(100))).toHaveLength(80);
  });
});

describe("the composer caption", () => {
  it("says who set it and until when", () => {
    expect(pendingCaption({ waitingOn: "customer", waitingSource: "agent", waitingSetAt: AT, waitingNote: null })).toBe("Set by you at 9:32 am · Until the next message");
    expect(pendingCaption({ waitingOn: "internal", waitingSource: "agent", waitingSetAt: AT, waitingNote: "Billing team" })).toBe("Set by you at 9:32 am · Billing team · Until the next message");
  });
  it("credits Airis when it detected the party from the agent's words", () => {
    expect(pendingCaption({ waitingOn: "internal", waitingSource: "airis", waitingSetAt: AT, waitingNote: "Billing team" })).toBe("Detected by Airis · Billing team · Until the next message");
    expect(pendingCaption({ waitingOn: "external", waitingSource: "airis", waitingSetAt: null, waitingNote: null })).toBe("Detected by Airis · Until the next message");
  });
  it("shows nothing while the last-message rule decides, or when nothing waits", () => {
    expect(pendingCaption({ waitingOn: "agent", waitingSource: "rule", waitingSetAt: null, waitingNote: null })).toBeNull();
    expect(pendingCaption({ waitingOn: null, waitingSource: null, waitingSetAt: AT, waitingNote: null })).toBeNull();
    expect(pendingCaption({ waitingOn: "agent", waitingSource: null, waitingSetAt: null, waitingNote: null })).toBeNull();
  });
  it("reads an older API's waitingSetAt without a source as the agent's own setting", () => {
    expect(pendingCaption({ waitingOn: "customer", waitingSource: null, waitingSetAt: AT, waitingNote: null })).toBe("Set by you at 9:32 am · Until the next message");
  });
  it("ignores a note on agent and customer", () => {
    expect(pendingCaption({ waitingOn: "customer", waitingSource: "agent", waitingSetAt: AT, waitingNote: "Billing team" })).toBe("Set by you at 9:32 am · Until the next message");
  });
});

describe("the inbox row", () => {
  it("keeps the wave 1 arrow names for agent and customer", () => {
    expect(turnLabel("agent")).toBe("Waiting on you");
    expect(turnLabel("customer", { setByAgent: true })).toBe("Waiting on customer · Set by agent");
    expect(turnLabel("agent", { setByAgent: true, source: "agent" })).toBe("Waiting on you · Set by agent");
  });
  it("puts the note and the source in a dependency's title", () => {
    expect(turnLabel("internal", { source: "airis", note: "Billing team", setByAgent: true })).toBe("Waiting on an internal team · Billing team · Detected by Airis");
    expect(turnLabel("external", { source: "agent", note: "The courier" })).toBe("Waiting on an external party · The courier · Set by agent");
    expect(turnLabel("external", { source: "rule" })).toBe("Waiting on an external party");
  });
  it("adds a short line only for a dependency", () => {
    expect(dependencyLine("internal", "Billing team")).toBe("Internal team · Billing team");
    expect(dependencyLine("external", null)).toBe("External party");
    expect(dependencyLine("agent", "x")).toBeNull();
    expect(dependencyLine(null, null)).toBeNull();
  });
  it("keeps the timer under the face for waiting on you; a dependency counts on its own line", () => {
    expect([showsWaitTimer("agent"), showsWaitTimer("internal"), showsWaitTimer("external"), showsWaitTimer("customer"), showsWaitTimer(null)]).toEqual([true, false, false, false, false]);
    expect([isDependency("internal"), isDependency("external"), isDependency("agent"), isDependency(null)]).toEqual([true, true, false, false]);
  });
});
