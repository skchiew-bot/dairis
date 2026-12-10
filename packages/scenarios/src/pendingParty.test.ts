import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { DATA_DIR, detectPendingParty, loadScenarios, PendingPartyFile, pendingPartyIssues } from "./index";

/** pending-party.yaml (docs/behavioral-intelligence.md 5.4). */
describe("pending-party.yaml", () => {
  const file = loadScenarios().pendingParty;
  const raw = () => parse(readFileSync(join(DATA_DIR, "pending-party.yaml"), "utf8"));

  it("loads both lists with Title Case labels and sentence-case default notes", () => {
    expect(file.internal).toMatchObject({ label: "Internal Investigation", defaultNote: "Another team" });
    expect(file.external).toMatchObject({ label: "External Dependency", defaultNote: "An external party" });
    expect(file.internal.phrases.length).toBeGreaterThan(5);
    expect(file.external.phrases.length).toBeGreaterThan(5);
    expect(pendingPartyIssues(file)).toEqual([]);
  });

  it("rejects a lower-case label, a lower-case note, an unknown key and a phrase listed twice", () => {
    const ok = (mutate: (f: ReturnType<typeof raw>) => void) => {
      const f = raw();
      mutate(f);
      return PendingPartyFile.safeParse(f).success;
    };
    expect(ok(() => undefined)).toBe(true);
    expect(ok((f) => (f.internal.label = "internal investigation"))).toBe(false);
    expect(ok((f) => (f.external.defaultNote = "a courier"))).toBe(false);
    expect(ok((f) => (f.customer = { label: "Customer", defaultNote: "The customer", phrases: [{ phrase: "waiting on you" }] }))).toBe(false);
    const twice = PendingPartyFile.parse(raw());
    twice.external.phrases.push({ phrase: "Check With Our Billing Team" });
    expect(pendingPartyIssues(twice)).toEqual(['"Check With Our Billing Team" is listed twice (internal and external)']);
  });

  it("detects every internal phrase, with its note or the default note", () => {
    for (const p of file.internal.phrases) expect(detectPendingParty(file, `Thanks for waiting. Let me ${p.phrase} the details.`)).toEqual({ party: "internal", phrase: p.phrase, note: p.note ?? "Another team" });
  });

  it("detects every external phrase, with its note or the default note", () => {
    for (const p of file.external.phrases) expect(detectPendingParty(file, `Sorry for the delay, ${p.phrase} get back to us soon.`)).toEqual({ party: "external", phrase: p.phrase, note: p.note ?? "An external party" });
  });

  it("folds case and curly quotes, matches whole words only, and the earliest phrase wins", () => {
    expect(detectPendingParty(file, "I’ll CHECK WITH OUR  Billing Team now.")).toMatchObject({ party: "internal", note: "Billing team" });
    expect(detectPendingParty(file, "The bank willow branch is closed.")).toBeNull();
    expect(detectPendingParty(file, "The courier will call you, and I will check with our billing team too.")).toMatchObject({ party: "external", note: "Courier" });
    expect(detectPendingParty(file, "I will check with our billing team, and the courier will call you.")).toMatchObject({ party: "internal", note: "Billing team" });
  });

  it("leaves information alone: a parcel with the courier or a booked technician is not a wait", () => {
    expect(detectPendingParty(file, "Your SIM is with the courier and arrives tomorrow.")).toBeNull();
    expect(detectPendingParty(file, "I've booked a technician for Friday morning.")).toBeNull();
    expect(detectPendingParty(file, "A technician will visit tomorrow.")).toBeNull();
  });
});
