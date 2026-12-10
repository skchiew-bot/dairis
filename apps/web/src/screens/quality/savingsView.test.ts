import { describe, expect, it } from "vitest";
import { savingsOf, savingsView } from "./savingsView";

const split = { confirmedMessages: 12, confirmedRm: 0.68, estimatedMessages: 1, estimatedRm: 0.06, ratePerMessageRm: 0.0564, freePerNumberPerMonth: 1000 };

describe("savings from Airis advice", () => {
  it("reads savings from the overview when the API sends it, else null", () => {
    expect(savingsOf({ savings: split })).toEqual(split);
    expect(savingsOf({ rateRm: 0.0564 })).toBeNull();
    expect(savingsOf({ savings: { confirmedRm: 1 } })).toBeNull();
    expect(savingsOf(null)).toBeNull();
  });
  it("keeps confirmed and estimated apart and never adds them", () => {
    const v = savingsView(split);
    expect(v.confirmed).toMatchObject({ label: "Confirmed Avoidance", value: "RM 0.68", messages: "12 messages not sent" });
    expect(v.estimated).toMatchObject({ label: "Estimated Opportunity", value: "RM 0.06", messages: "1 message sent as written" });
    expect(JSON.stringify(v)).not.toContain("0.74");
    expect(v.caption).toBe("Shown side by side, never added · Rate 5.64 sen per service message · 1,000 free per business number each month");
  });
});
