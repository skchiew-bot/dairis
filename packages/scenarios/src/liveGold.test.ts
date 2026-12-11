import { describe, expect, it } from "vitest";
import { LiveGoldFile, liveGoldIssues, loadScenarios } from "./index.js";

/** Live Gold Cases (gold-cases-sutera-pay.yaml): Sutera Pay's own fictional seed, checked like the telco gold data. */
describe("gold-cases-sutera-pay.yaml", () => {
  const s = loadScenarios();
  const lg = s.liveGold;
  const issues = (patch: Partial<LiveGoldFile>) => liveGoldIssues({ ...lg, ...patch }, s.gold, s.live, s.kb);

  it("loads with no problems: a small seed of Gold Cases and two approved playbooks", () => {
    expect(liveGoldIssues(lg, s.gold, s.live, s.kb)).toEqual([]);
    expect(lg.goldCases.map((c) => c.id)).toEqual(["GC-SP-001", "GC-SP-002", "GC-SP-003", "GC-SP-004"]);
    expect(lg.playbooks.map((p) => p.id)).toEqual(["PB-SP-001", "PB-SP-002"]);
    expect(lg.caption).toContain("Fictional");
    expect(lg.policyCaption).toBe(s.kb.caption);
  });

  it("puts every Sutera Pay persona in exactly one scenario, each citing a Sutera Pay article", () => {
    const all = lg.taxonomy.flatMap((c) => c.scenarios.flatMap((x) => x.personas));
    expect([...all].sort()).toEqual(s.live.personas.map((p) => p.id).sort());
    for (const x of lg.taxonomy.flatMap((c) => c.scenarios)) expect(s.kb.articles.some((a) => a.id === x.articleId)).toBe(true);
  });

  it("never shares an id, a team or a category with the Simulator", () => {
    const telco = new Set([...s.gold.goldCases.map((c) => c.id), ...s.gold.playbooks.map((p) => p.id)]);
    for (const id of [...lg.goldCases.map((c) => c.id), ...lg.playbooks.map((p) => p.id)]) expect(telco.has(id)).toBe(false);
    expect(lg.teams.filter((t) => s.gold.teams.includes(t))).toEqual([]);
    const telcoCats = new Set(s.gold.taxonomy.map((c) => c.id));
    for (const c of lg.taxonomy) expect(telcoCats.has(c.id)).toBe(false);
  });

  it("rejects an identifier, a Kirana mention, a Simulator id, an unknown article and an unplaced persona", () => {
    const gc = lg.goldCases[0];
    const v = gc.versions[0];
    const withText = (t: string) => issues({ goldCases: [{ ...gc, versions: [{ ...v, recommendedHandling: t }] }, ...lg.goldCases.slice(1)] });
    expect(withText("Call the customer on +60 12-000 1234 first.").join()).toContain("a phone number");
    expect(withText("Check NRIC 900101-18-1234 before you start.").join()).toContain("an NRIC");
    expect(withText("Send it to someone@example.com today.").join()).toContain("an email address");
    expect(withText("Check postcode 50450 before you start.").join()).toContain("a postcode");
    expect(withText("Offer the Kirana add-on as well.").join()).toContain("names Kirana");
    expect(issues({ goldCases: [{ ...gc, id: "GC-011" }, ...lg.goldCases.slice(1)] }).join()).toContain("must start with GC-SP-");
    const [cat, ...rest] = lg.taxonomy;
    expect(issues({ taxonomy: [{ ...cat, scenarios: [{ ...cat.scenarios[0], articleId: "KB-3101" }, ...cat.scenarios.slice(1)] }, ...rest] }).join()).toContain("unknown article KB-3101");
    expect(issues({ taxonomy: [{ ...cat, scenarios: cat.scenarios.slice(1) }, ...rest] }).join()).toContain("persona abusive_unauthorised must sit in exactly one scenario");
  });

  it("only links playbooks to approved Live Gold Cases in their own category, and resolved cases to a historical Live case", () => {
    const pb = lg.playbooks[0];
    expect(issues({ playbooks: [{ ...pb, versions: [{ ...pb.versions[0], goldCaseIds: ["GC-SP-004"] }] }] }).join()).toContain("GC-SP-004 is not an approved Live Gold Case");
    expect(issues({ goldCases: [{ ...lg.goldCases[0], sourceRef: "DEMO-102977" }, ...lg.goldCases.slice(1)] }).join()).toContain("not a historical case");
  });
});
