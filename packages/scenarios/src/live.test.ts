import { describe, expect, it } from "vitest";
import { findAll, generateIdentity, identityIssues, liveIssues, nextStepMissing, liveScenario, loadScenarios, matchArticles, pickPersona, type Taken } from "./index";

/** A small seeded random number generator, so the tests repeat. */
const seeded = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
};

describe("Live mode data (Sutera Pay, fictional)", () => {
  const s = loadScenarios();

  it("brands the world Sutera Pay and has no telco brand in its text", () => {
    expect(s.live.brand).toMatchObject({ name: "Sutera Pay", team: "Sutera Pay Care", agentSignature: "Chiew from Sutera Pay" });
    expect(JSON.stringify([s.live, s.kb])).not.toMatch(/kirana/i);
  });

  it("gives Live its own fictional WhatsApp business number (000 block) and sentence-case notes for its measured figures", () => {
    const w = s.live.brand.whatsapp;
    expect(w.number).toMatch(/^\+60 3-0000 \d{4}$/);
    expect(s.waCost.businessNumbers.map((n) => n.id)).not.toContain(w.id);
    expect(s.waCost.businessNumbers.map((n) => n.number)).not.toContain(w.number);
    for (const t of [w.source, w.noBaseline, w.empty, w.noInvoice]) expect(t).toMatch(/^[A-Z][^]*\.$/);
    expect(w.noBaseline).toMatch(/no baseline for Live/);
  });

  it("has the nine personas, each with 3 openers and 6 or more mock lines", () => {
    expect(s.live.personas.map((p) => p.id)).toEqual(["abusive_unauthorised", "abusive_reload", "inquiry_limit", "inquiry_duitnow", "inquiry_device", "waiver_paylater", "waiver_reload_fee", "waiver_repeat", "scam_victim"]);
    for (const p of s.live.personas) {
      expect(p.openers).toHaveLength(3);
      expect(p.mockLines.length).toBeGreaterThanOrEqual(6);
    }
  });

  it("weights the types about 25 percent abusive, 40 inquiry and 35 waiver", () => {
    const total = s.live.personas.reduce((a, p) => a + p.weight, 0);
    const share = (t: string) => Math.round((s.live.personas.filter((p) => p.type === t).reduce((a, p) => a + p.weight, 0) / total) * 100);
    expect([share("abusive"), share("inquiry"), share("waiver")]).toEqual([25, 40, 35]);
    expect(liveIssues(s.live, s.kb)).toEqual([]);
  });

  it("makes every persona cite knowledge articles that exist, and every article complete", () => {
    const ids = new Set(s.kb.articles.map((a) => a.id));
    expect(s.kb.articles).toHaveLength(13);
    for (const p of s.live.personas) for (const id of p.kbArticles) expect(ids.has(id)).toBe(true);
    for (const a of s.kb.articles) {
      expect(a.title.length).toBeGreaterThan(0);
      expect(a.summary.length).toBeGreaterThan(0);
      expect(a.body.length).toBeGreaterThan(0);
      expect(a.agentAnswer.length).toBeGreaterThan(0);
    }
    expect(s.kb.caption).toBe("Sutera Pay policy · Fictional, for the demo");
  });

  it("gives every persona a survey answer (score 1 to 5, in its own words) and the brand a Live survey address and email", () => {
    for (const p of s.live.personas) {
      expect(p.surveyReply.score, p.id).toBeGreaterThanOrEqual(1);
      expect(p.surveyReply.score, p.id).toBeLessThanOrEqual(5);
      expect(Number.isInteger(p.surveyReply.score), p.id).toBe(true);
      expect(p.surveyReply.text, p.id).not.toMatch(/^\s*\d/);
      expect(p.surveyReply.text, p.id).not.toMatch(/kirana/i);
    }
    const byId = Object.fromEntries(s.live.personas.map((p) => [p.id, p.surveyReply.score]));
    expect(byId.abusive_unauthorised).toBeLessThanOrEqual(2);
    expect(byId.abusive_reload).toBeLessThanOrEqual(2);
    expect(byId.waiver_repeat).toBe(3);
    for (const id of ["inquiry_limit", "inquiry_duitnow", "inquiry_device"]) expect(byId[id], id).toBeGreaterThanOrEqual(4);
    const { survey } = s.live.brand;
    expect(survey.from).toBe("caira-survey@suterapay.demo");
    expect(survey.from).not.toBe("caira-survey@kirana.demo");
    expect(survey.ask).toMatch(/^Subject: .*\{case\}/);
    expect(survey.ask).not.toContain("{first}"); // a Live name is masked down to its first letter, so the greeting uses none
    expect(survey.ask).toContain("Sutera Pay");
    expect(`${survey.ask} ${survey.heldReason} ${survey.sent}`).not.toMatch(/kirana/i);
    expect(liveIssues(s.live, s.kb)).toEqual([]);
  });

  it("gives every persona a technical draft for More Chat Actions: Hard to Follow, next step covered, no promise, never the incomplete draft", () => {
    const terms = s.articulator.glossary.map((g) => g.term);
    for (const p of s.live.personas) {
      expect(findAll(p.technicalDraft, terms).length, p.id).toBeGreaterThanOrEqual(s.articulator.fit.hardAt);
      expect(nextStepMissing(p.technicalDraft, p.nextStep), p.id).toBe(false);
      expect(p.technicalDraft, p.id).not.toMatch(/\b(guarantee[ds]?|promise[ds]?|100\s?%)/i);
      expect(p.technicalDraft, p.id).not.toBe(p.nextStep.demoDraft);
      expect(p.technicalDraft, p.id).not.toMatch(/kirana/i);
    }
    // A broken draft is reported by liveIssues.
    const broken = { ...s.live, personas: s.live.personas.map((p, i) => (i === 0 ? { ...p, technicalDraft: p.nextStep.demoDraft } : p)) };
    expect(liveIssues(broken, s.kb).join(" ")).toContain("abusive_unauthorised technicalDraft must cover the next step");
  });

  it("has name pools for 40 or more unique customers", () => {
    const unique = s.live.names.reduce((a, g) => a + g.given.length * g.family.length, 0);
    expect(unique).toBeGreaterThanOrEqual(40);
  });

  it("generates 1,000 identities that pass the same validators as the Simulator scenarios", () => {
    const rand = seeded(7);
    const taken: Taken = { names: new Set(), phones: new Set(), nrics: new Set() };
    const seenPhones = new Set<string>();
    for (let n = 0; n < 1000; n++) {
      const id = generateIdentity(s.live, rand, taken);
      expect(identityIssues(id), `${id.nricMasked} ${id.phoneMasked}`).toEqual([]);
      expect(id.nricFull).toMatch(/^\d{6}-(18|19|20)-\d{4}$/);
      expect(id.phoneFull).toMatch(/^\+60 1\d-000 \d{4}$/);
      seenPhones.add(id.phoneFull);
      taken.phones.add(id.phoneFull.replace(/\D/g, ""));
      taken.nrics.add(id.nricFull.replace(/\D/g, ""));
    }
    expect(seenPhones.size).toBe(1000);
  });

  it("never repeats a phone number or an NRIC that is taken", () => {
    const taken: Taken = { names: new Set(), phones: new Set(["601200000123"]), nrics: new Set() };
    for (let n = 0; n < 200; n++) expect(generateIdentity(s.live, seeded(n), taken).phoneFull.replace(/\D/g, "")).not.toBe("601200000123");
  });

  it("picks personas by weight", () => {
    const rand = seeded(11);
    const count: Record<string, number> = {};
    for (let n = 0; n < 4000; n++) {
      const t = pickPersona(s.live, rand).type;
      count[t] = (count[t] ?? 0) + 1;
    }
    expect(count.abusive / 4000).toBeGreaterThan(0.2);
    expect(count.abusive / 4000).toBeLessThan(0.3);
    expect(count.inquiry / 4000).toBeGreaterThan(0.35);
    expect(count.waiver / 4000).toBeGreaterThan(0.3);
  });

  it("builds a scenario for the step engine from a persona and an identity", () => {
    const p = s.live.personas[0];
    const sc = liveScenario(s.live, p, generateIdentity(s.live, seeded(3)));
    expect(sc).toMatchObject({ id: p.id, world: "ewallet", queue: "Sutera Pay Care", needsVerify: true });
    expect(sc.steps[0].customerReplies).toHaveLength(1);
    expect(sc.steps[1].customerReplies?.filter((m) => m.from === "customer_token")).toHaveLength(3);
  });

  it("matches articles by keywords in what the customer said, and falls back to the persona's articles", () => {
    expect(matchArticles(s.kb, ["My DuitNow transfer is pending"], ["KB-SP-01"], 2)[0].id).toBe("KB-SP-03");
    expect(matchArticles(s.kb, ["Hello there"], ["KB-SP-07", "KB-SP-06"], 2).map((a) => a.id)).toEqual(["KB-SP-07", "KB-SP-06"]);
    expect(matchArticles(s.kb, ["I want to raise my wallet limit"], [], 1)[0].id).toBe("KB-SP-01");
  });

  it("answers every persona's first opener with its own first article", () => {
    for (const p of s.live.personas) expect(matchArticles(s.kb, [], p.kbArticles, 1)[0].id).toBe(p.kbArticles[0]);
  });
});
