import { describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { GoldCaseDetail, GoldCaseList, PlaybookRun } from "@dairis/contracts";
import { schema } from "@dairis/db";
import { PHONES } from "./workbench.helpers.js";
import { useGoldApp } from "./gold.helpers.js";
import { buildBrief } from "./gold/brief.js";
import { listGold } from "./gold/goldCases.js";
import { isPastReview, reviewByOf } from "./gold/relevance.js";
import { stateOf } from "./airis/state.js";
import { findScenario } from "./live/world.js";

/** Gold Case relevance and outdated protection (docs/behavioral-intelligence.md 5.9). */
describe("Gold Case relevance and review dates", () => {
  const g = useGoldApp();
  const nadia = async () => {
    await g.online();
    await g.say(PHONES.nadia, "I’m going to Tokyo next week, will my data work?");
    return g.panel("C-1001");
  };
  const brief = (now: Date) => {
    const chat = g.chatRow("C-1001");
    return buildBrief(g.app.ctx, chat, stateOf(chat), { handoverText: findScenario(g.app.ctx, chat)?.handoverSummary ?? "", airisNext: null, now });
  };
  /** Moves a version's approval back so it is past its review date. */
  const approvedDaysAgo = (id: string, days: number) =>
    g.app.ctx.db.update(schema.goldCaseVersions).set({ decidedAt: new Date(Date.now() - days * 86_400_000).toISOString() }).where(and(eq(schema.goldCaseVersions.goldCaseId, id), eq(schema.goldCaseVersions.version, 1))).run();

  it("reviewBy is the approval date plus reviewAfterDays; past it the case is Review Due (fixed clock)", () => {
    const ctx = g.app.ctx;
    expect(ctx.scenarios.gold.reviewAfterDays).toBe(180);
    expect(reviewByOf(ctx, "2026-11-20T15:40:00+08:00")).toBe("2027-05-19");
    expect(reviewByOf(ctx, null)).toBeNull();
    expect(isPastReview("2027-05-19", new Date("2027-05-19T23:59:59Z"))).toBe(false);
    expect(isPastReview("2027-05-19", new Date("2027-05-20T00:00:00Z"))).toBe(true);
    expect(isPastReview(null, new Date("2030-01-01T00:00:00Z"))).toBe(false);
    const on = (iso: string) => Object.fromEntries(listGold(ctx, {}, new Date(iso)).items.filter((i) => i.id === "GC-011" || i.id === "GC-012").map((i) => [i.id, [i.reviewBy, i.reviewDue]]));
    expect(on("2026-12-10T00:00:00Z")).toEqual({ "GC-011": ["2027-05-19", false], "GC-012": ["2027-05-23", false] });
    expect(on("2027-05-20T00:00:00Z")).toEqual({ "GC-011": ["2027-05-19", true], "GC-012": ["2027-05-23", false] });
  });

  it("the library and the detail show reviewBy and the Review Due flag", async () => {
    const { rina } = await g.people();
    const list = GoldCaseList.parse((await rina.get("/v1/gold-cases")).json());
    expect(list.items.find((i) => i.id === "GC-011")).toMatchObject({ reviewBy: "2027-05-19", reviewDue: false });
    approvedDaysAgo("GC-011", 200);
    const detail = GoldCaseDetail.parse((await rina.get("/v1/gold-cases/GC-011")).json());
    expect(detail).toMatchObject({ reviewDue: true, status: "approved" });
  });

  it("the Agent Brief names the most relevant current case, with the score and the reasons", async () => {
    await nadia();
    const top = (await g.panel("C-1001")).brief!.goldCase;
    // GC-011 and GC-012 score the same; the newer approval wins.
    expect(top).toEqual({
      id: "GC-012",
      title: "Month-Long Trip: Offer Asia Roam 30D Instead of Repeating 7D",
      relevance: { score: 0.75, reasons: ["Matches the classified scenario: Roaming activation", 'Customer said: "will my data work"', "Same category: Roaming"], current: true, reviewBy: "2027-05-23", version: 1 },
    });
  });

  it("the source interaction's channel adds the channel weight", async () => {
    await nadia();
    g.app.ctx.db.insert(schema.contacts).values({ id: "rel-c1", customerId: "cus-siti", channel: "WhatsApp", startedAt: "2026-10-12T09:00:00.000Z", summary: "Roaming activated", ticketId: "DEMO-102977" }).run();
    const top = (await g.panel("C-1001")).brief!.goldCase!;
    expect(top.id).toBe("GC-011");
    expect(top.relevance).toMatchObject({ score: 0.85, current: true, reviewBy: "2027-05-19" });
    expect(top.relevance.reasons.at(-1)).toBe("Same channel: WhatsApp");
  });

  it("the opened playbook lists only current cases, each with its relevance", async () => {
    await nadia();
    const { chiew } = await g.people();
    const run = PlaybookRun.parse((await chiew.get("/v1/chats/C-1001/playbooks/PB-021")).json());
    expect(run.references.map((r) => [r.goldCaseId, r.relevance?.score, r.relevance?.current])).toEqual([["GC-011", 0.75, true], ["GC-012", 0.75, true]]);
    approvedDaysAgo("GC-012", 181);
    const after = PlaybookRun.parse((await chiew.get("/v1/chats/C-1001/playbooks/PB-021")).json());
    expect(after.references.map((r) => r.goldCaseId)).toEqual(["GC-011"]);
  });

  it("a case past review, withdrawn or only superseded is never recommended: brief, playbook count and Gold Case view", async () => {
    await nadia();
    approvedDaysAgo("GC-012", 181);
    let p = await g.panel("C-1001");
    expect(p.brief).toMatchObject({ goldCase: { id: "GC-011" }, playbook: { playbookId: "PB-021", goldCaseCount: 1 } });
    expect((await g.app.inject("/v1/chats/C-1001/gold-cases/GC-012")).statusCode).toBe(404);
    expect((await g.app.inject("/v1/chats/C-1001/gold-cases/GC-011")).statusCode).toBe(200);
    // Withdrawn: no live version.
    g.app.ctx.db.update(schema.goldCases).set({ status: "withdrawn", liveVersion: null }).where(eq(schema.goldCases.id, "GC-011")).run();
    p = await g.panel("C-1001");
    // Only a weaker case of the same category is left, and PB-021 is suspended while a case it cites is withdrawn.
    expect(p.brief).toMatchObject({ goldCase: { id: "GC-014", relevance: { score: 0.2, reasons: ["Same category: Roaming"], current: true } }, playbook: null });
    expect((await g.app.inject("/v1/chats/C-1001/gold-cases/GC-011")).statusCode).toBe(404);
  });

  it("with a fixed clock past every review date, the brief recommends no case", async () => {
    await nadia();
    expect(brief(new Date("2026-12-10T00:00:00Z")).goldCase?.id).toBe("GC-012");
    const later = brief(new Date("2027-06-01T00:00:00Z"));
    expect(later.goldCase).toBeNull();
    // PB-021 cites only cases now past review, so it is outdated too and not recommended.
    expect(later.playbook).toBeNull();
  });
});
