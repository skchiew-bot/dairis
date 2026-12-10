import { describe, expect, it } from "vitest";
import { libraryReviewView, relevanceOf, relevanceView } from "./goldView";

const rel = { score: 0.82, reasons: ["Same category: Roaming", 'Customer said: "how much in Japan"'], current: true, reviewBy: "2027-06-07", version: 2 };

describe("Gold Case relevance (5.9)", () => {
  it("shows the API's score as a percentage, with its reasons and version", () => {
    expect(relevanceView(rel)).toEqual({ score: "Relevance 82%", tone: "ok", reasons: rel.reasons, version: "Version 2", reviewDue: false, reviewNote: null });
  });
  it("marks a case that is not current as Review Due, with its review date", () => {
    const v = relevanceView({ ...rel, current: false, reviewBy: "2026-11-30", score: 0.4 })!;
    expect(v.reviewDue).toBe(true);
    expect(v.reviewNote).toBe("Review by 30 Nov 2026");
    expect(v.tone).toBe("neutral");
  });
  it("reads relevance off a row only when it matches the contract", () => {
    expect(relevanceOf({ id: "GC-1", relevance: rel })).toEqual(rel);
    expect(relevanceOf({ id: "GC-1" })).toBeNull();
    expect(relevanceOf({ id: "GC-1", relevance: { score: 2 } })).toBeNull();
    expect(relevanceView(null)).toBeNull();
  });
  it("shows Review Due on a library row from the summary's reviewDue and reviewBy, and nothing for a current case", () => {
    expect(libraryReviewView({ reviewDue: false, reviewBy: "2027-06-07" })).toBeNull();
    const due = libraryReviewView({ reviewDue: true, reviewBy: "2026-11-30" })!;
    expect(due.reviewDue).toBe(true);
    expect(due.reviewNote).toBe("Review by 30 Nov 2026");
    expect(due.reasons).toEqual([]);
    expect(libraryReviewView({ reviewDue: true, reviewBy: null })!.reviewNote).toBeNull();
  });
});
