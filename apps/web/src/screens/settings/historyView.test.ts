import { describe, expect, it } from "vitest";
import { SettingsHistory } from "@dairis/contracts";
import { historyRows, keyLabel, valueLabel } from "./historyView";

describe("Settings History rows", () => {
  it("names the card, the person and each change with its value before and after, newest first", () => {
    const h = SettingsHistory.parse({
      changes: [
        { id: "a2", at: "2026-12-10T03:00:00Z", actor: "rina", actorName: "Rina K.", area: "validation", before: { relevance: "warn" }, after: { relevance: "guide" }, correlationId: "web-1" },
        { id: "a1", at: "2026-12-10T02:00:00Z", actor: "rina", actorName: "Rina K.", area: "chat-timing", before: { agentWaitAlertMin: 2, demoSpeed: true }, after: { agentWaitAlertMin: 1, demoSpeed: false }, correlationId: null },
      ],
    });
    const rows = historyRows(h);
    expect(rows.map((r) => [r.who, r.area, r.lines])).toEqual([
      ["Rina K.", "Response Validation", ["Relevance: warn → guide"]],
      ["Rina K.", "Chat Timing", ["Agent wait alert min: 2 → 1", "Demo speed: On → Off"]],
    ]);
    expect(rows[0].when).toBe("10 Dec, 11:00 am");
    expect(rows[0].correlationId).toBe("web-1");
  });

  it("falls back to the actor id and the stored area, and keeps at most the asked number", () => {
    const h = SettingsHistory.parse({ changes: Array.from({ length: 30 }, (_, i) => ({ id: `x${i}`, at: "2026-12-10T02:00:00Z", actor: "system", area: "new-area", before: {}, after: { a: i }, correlationId: null })) });
    const rows = historyRows(h, 5);
    expect(rows).toHaveLength(5);
    expect(rows[0]).toMatchObject({ who: "system", area: "new-area", lines: ["A: - → 0"] });
  });

  it("reads keys and values plainly", () => {
    expect(keyLabel("whatsapp_rates")).toBe("Whatsapp rates");
    expect(keyLabel("sendPauseSec")).toBe("Send pause sec");
    expect([valueLabel(true), valueLabel(false), valueLabel(null), valueLabel([1, 2]), valueLabel(30)]).toEqual(["On", "Off", "-", "[1,2]", "30"]);
  });
});
