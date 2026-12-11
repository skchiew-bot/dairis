import { describe, expect, it } from "vitest";
import { sentenceCase, titleCase } from "../../ui";
import { WA_LIVE_COPY as C } from "./waLiveCopy";

describe("WhatsApp Cost copy in Live", () => {
  it("keeps headings, buttons, pills and table headers in Title Case", () => {
    const { reconEmpty, notCharged, ...titles } = C;
    // A bracketed list such as "(In · Out · Cached)" capitalises each item, as the Simulator table does, so only the words before it are checked.
    for (const t of Object.values(titles).flat().map((x) => x.replace(/\s*\(.*\)$/, ""))) expect(titleCase(t)).toBe(t);
    for (const t of [reconEmpty, notCharged]) expect(sentenceCase(t)).toBe(t);
  });
  it("says the figures are measured from Live chats and that Live has no baseline", () => {
    expect(C.measuredPill).toMatch(/Measured From Live Chats/);
    expect(C.noBaselinePill).toBe("No Baseline for Live");
  });
});
