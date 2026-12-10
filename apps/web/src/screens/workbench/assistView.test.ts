import { describe, expect, it } from "vitest";
import { AssistOffer } from "@dairis/contracts";
import { assistView, feedbackKey, shouldSendFeedback, stepsDone } from "./assistView";

const offer = (over: Record<string, unknown> = {}) => AssistOffer.parse({
  offerId: "AUD-77",
  goldCase: { id: "GC-104", title: "Roaming Price Question Answered in One Reply", relevance: { score: 0.86, reasons: ["Same category: Roaming"], current: true, reviewBy: "2027-06-01", version: 3 } },
  playbook: { id: "PB-022", title: "Roaming Price Inquiry", version: 1 },
  article: { id: "KB-7", title: "Japan Roaming: Prices and Charging" },
  steps: ["Confirm the destination and dates", "Quote Asia Roam at RM 38 for 7 days", "Say how to activate it"],
  why: "Two customer questions are still open and the chat has run longer than usual for a roaming question.",
  ...over,
});

describe("the assist offer (5.8)", () => {
  it("shows the Gold Case with its relevance and version, the playbook, the article and the steps", () => {
    const v = assistView(offer());
    expect(v.goldCase).toEqual({ id: "GC-104", title: "Roaming Price Question Answered in One Reply", relevance: { score: "Relevance 86%", tone: "ok", reasons: ["Same category: Roaming"], version: "Version 3", reviewDue: false, reviewNote: null } });
    expect(v.playbook).toEqual({ id: "PB-022", title: "Roaming Price Inquiry", version: "Version 1" });
    expect(v.article?.title).toBe("Japan Roaming: Prices and Charging");
    expect(v.steps).toHaveLength(3);
    expect(v.stepsFrom).toBe("From the approved playbook");
  });
  it("says the steps come from the Gold Case when there is no playbook", () => {
    expect(assistView(offer({ playbook: null })).stepsFrom).toBe("From the Gold Case's handling");
    expect(assistView(offer({ steps: [] })).stepsFrom).toBeNull();
    expect(assistView(offer({ goldCase: null })).goldCase).toBeNull();
  });
  it("sends each kind of feedback once per offer", () => {
    const sent = new Set([feedbackKey("AUD-77", "opened")]);
    expect(shouldSendFeedback(sent, "AUD-77", "opened")).toBe(false);
    expect(shouldSendFeedback(sent, "AUD-77", "used")).toBe(true);
    expect(shouldSendFeedback(sent, "AUD-78", "opened")).toBe(true);
  });
  it("counts the ticked steps", () => {
    expect(stepsDone(2, 5)).toBe("2 of 5 steps done");
    expect(stepsDone(0, 1)).toBe("0 of 1 step done");
  });
});
