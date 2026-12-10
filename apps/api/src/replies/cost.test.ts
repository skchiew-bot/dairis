import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WaBaseline, WaInterventionList, WaLlmCallList, WaOverview, WaReconciliation, WaRoi, WaServiceMessageList } from "@dairis/contracts";
import { schema } from "@dairis/db";
import { bearerFor, makeTestApp } from "../testing.js";
import { breakEvenVolume, metaSaving, toCsv } from "./cost.js";
import type { App } from "../app.js";

let app: App;
beforeEach(async () => {
  app = await makeTestApp({ AIRIS_AUTO_DELAY_MS: 0 });
});
afterEach(async () => {
  await app.close();
});
const get = async (url: string) => (await app.inject(url)).json();
const audits = (a: string) => app.ctx.db.select().from(schema.auditEvents).all().filter((x) => x.action === a);

describe("ROI formula with the free allowance", () => {
  it("saves only the messages that would have been charged: max(0, sent + avoided - 1000) - max(0, sent - 1000)", () => {
    const rate = 0.0564;
    expect(metaSaving(1370, 231, 1000, rate)).toBeCloseTo(231 * rate, 10); // all above the allowance
    expect(metaSaving(900, 231, 1000, rate)).toBeCloseTo(131 * rate, 10); // straddles it
    expect(metaSaving(500, 231, 1000, rate)).toBe(0); // all inside the allowance
    expect(metaSaving(1370, 231, 1000, rate, false)).toBe(0); // before charging starts
  });
});

describe("overview", () => {
  it("counts per month and number against the 1,000 allowance and charges only from 1 Oct", async () => {
    const o = WaOverview.parse(await get("/v1/whatsapp-cost/overview"));
    expect(o.months.map((m) => [m.month, m.period])).toEqual([["2026-09", "baseline"], ["2026-10", "baseline"], ["2026-11", "pilot"], ["2026-12", "live"]]);
    for (const m of o.months) for (const n of m.byNumber) {
      expect(n.freeUsed).toBe(Math.min(n.serviceMessages, 1000));
      expect(n.charged).toBe(Math.max(0, n.serviceMessages - 1000) * (m.month >= "2026-10" ? 1 : 0));
      expect(n.metaCostRm).toBeCloseTo(n.charged * 0.0564, 2);
    }
    const sep = o.months[0];
    expect(sep.metaCostRm).toBe(0);
    expect(sep.byNumber.every((n) => !n.chargingActive)).toBe(true);
    expect(o.months[1].metaCostRm).toBeGreaterThan(0);
    // a mid-size telco line: about 40,000 service messages a month on KM-CARE and about 25,000 on KM-BIZ
    for (const m of o.months.slice(0, 3)) {
      const by = (id: string) => m.byNumber.find((n) => n.numberId === id)!.serviceMessages;
      expect(by("KM-CARE")).toBeGreaterThan(35_000);
      expect(by("KM-CARE")).toBeLessThan(45_000);
      expect(by("KM-BIZ")).toBeGreaterThan(22_000);
      expect(by("KM-BIZ")).toBeLessThan(28_000);
    }
    // December runs to 6 Dec: about 6/31 of a month
    const dec = o.months[3];
    expect(dec.byNumber.reduce((a, n) => a + n.serviceMessages, 0)).toBeGreaterThan(10_000);
    expect(dec.byNumber.reduce((a, n) => a + n.serviceMessages, 0)).toBeLessThan(14_000);
  });

  it("shows the pilot saving and the avoided replies falling where consolidation is on", async () => {
    const o = WaOverview.parse(await get("/v1/whatsapp-cost/overview"));
    const [, oct, nov, dec] = o.months;
    expect(oct.messagesAvoided).toBe(0);
    expect(oct.metaSavingRm).toBe(0);
    expect(nov.messagesAvoided).toBeGreaterThan(3000);
    expect(nov.metaSavingRm).toBeGreaterThan(0);
    expect(nov.avoidableRate).toBeLessThan(oct.avoidableRate);
    expect(nov.llm.calls).toBeGreaterThan(0);
    expect(nov.llm.tokensCached).toBeGreaterThan(0);
    expect(nov.llm.fullHistoryTokensEst).toBeGreaterThan(nov.llm.tokensIn);
    expect(dec.messagesAvoided).toBeGreaterThan(0);
    expect(oct.llm.calls).toBe(0);
  });

  it("filters by queue and rejects an unknown one", async () => {
    const all = WaOverview.parse(await get("/v1/whatsapp-cost/overview"));
    const biz = WaOverview.parse(await get("/v1/whatsapp-cost/overview?queue=Kirana%20Business%20Care"));
    expect(biz.queue).toBe("Kirana Business Care");
    expect(biz.months[2].serviceMessages).toBeLessThan(all.months[2].serviceMessages);
    expect(biz.months[2].messagesAvoided).toBe(0); // not in the pilot
    expect((await app.inject("/v1/whatsapp-cost/overview?queue=Nowhere")).statusCode).toBe(400);
  });
});

describe("baseline (AU5)", () => {
  it("is locked with a stable sha256 over Sep and Oct, and is unaffected by live deliveries and Settings", async () => {
    const a = WaBaseline.parse(await get("/v1/whatsapp-cost/baseline"));
    expect(a).toMatchObject({ months: ["2026-09", "2026-10"], locked: true, lockedBy: "Rina K." });
    expect(a.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(a.method.phraseListsSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(a.figures).toHaveLength(4);
    expect(a.figures.find((f) => f.month === "2026-09")!.potentialSavingRm).toBe(0);
    await app.inject({ method: "PUT", url: "/v1/settings/reply-consolidation", payload: { exceptions: [{ kind: "link", label: "Link", enabled: false, patterns: ["x"] }] }, headers: await bearerFor(app) });
    expect(WaBaseline.parse(await get("/v1/whatsapp-cost/baseline")).sha256).toBe(a.sha256);
  });

  it("refuses every change with 409 'The baseline is locked' and audits it", async () => {
    const r = await app.inject({ method: "PUT", url: "/v1/whatsapp-cost/baseline", payload: { months: ["2026-11"] } });
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: "The baseline is locked" });
    expect(audits("whatsapp_cost.baseline_change_refused")).toHaveLength(1);
  });
});

describe("reconciliation (AU3)", () => {
  it("pins the statuses: matched, explained +4 on KM-BIZ November, not charged for September, invoice due for December", async () => {
    const r = WaReconciliation.parse(await get("/v1/whatsapp-cost/reconciliation"));
    expect(r.rows.map((x) => `${x.month} ${x.numberId} ${x.status}`)).toEqual([
      "2026-09 KM-CARE not_charged", "2026-09 KM-BIZ not_charged",
      "2026-10 KM-CARE matched", "2026-10 KM-BIZ matched",
      "2026-11 KM-CARE matched", "2026-11 KM-BIZ explained_variance",
      "2026-12 KM-CARE invoice_due", "2026-12 KM-BIZ invoice_due",
    ]);
    const biz = r.rows.find((x) => x.month === "2026-11" && x.numberId === "KM-BIZ")!;
    expect(biz).toMatchObject({ variance: 4, statusLabel: "Explained Variance", note: "4 marketing template messages billed to this number; not service replies.", invoiceNo: "ADA-SIM-2026-11-0002" });
    expect(biz.billed).toBe(biz.counted + 4);
    expect(biz.billedRm).toBeCloseTo(biz.billed! * 0.0564, 2);
    for (const x of r.rows.filter((y) => y.status === "matched")) expect(x.billed).toBe(x.counted);
    expect(r.rows[0].statusLabel).toBe("Not Charged (Before 1 Oct 2026)");
    expect(r.rows[6].statusLabel).toBe("Invoice Due Jan 2027");
  });
});

describe("ROI report", () => {
  it("adds up the months, reads the admin inputs, and pays back in 10 to 14 months at December's run rate", async () => {
    const r = WaRoi.parse(await get("/v1/whatsapp-cost/roi"));
    expect([r.fromMonth, r.toMonth]).toEqual(["2026-11", "2026-12"]);
    const line = (k: string) => r.lines.find((l) => l.key === k)!;
    expect(line("messages_avoided").value).toBe(r.monthly.reduce((a, m) => a + m.messagesAvoided, 0));
    expect(line("meta_saving").value).toBeCloseTo(r.monthly.reduce((a, m) => a + m.metaSavingRm, 0), 2);
    // November is a whole month; December ran 6 days of 31, so its running cost is pro rata
    expect(r.monthly.map((m) => m.runningCostRm)).toEqual([150, 29.03]);
    expect(line("running_cost").value).toBeCloseTo(179.03, 2);
    expect(line("dev_cost").value).toBe(8000);
    expect(line("meta_saving").drill).toEqual({ log: "interventions", query: { kind: "merged_sent" } });
    expect(line("llm_spend").value).toBeGreaterThan(0);
    expect(r.paybackMonths).toBeGreaterThanOrEqual(10);
    expect(r.paybackMonths).toBeLessThanOrEqual(14);
    expect(line("payback").valueLabel).toBe(`${r.paybackMonths!.toFixed(1)} months`);
    // payback = development cost / net per month, the net being December scaled to a whole month
    expect(line("net_monthly").value).toBeGreaterThan(500);
    expect(r.paybackMonths).toBeCloseTo(8000 / line("net_monthly").value, 1);
    expect(line("net_benefit").value).toBeCloseTo(r.monthly.reduce((a, m) => a + m.netRm, 0) - 8000, 1);
    // still paying back the development cost: the sign goes before the currency, and money lines use 2 decimals
    expect(line("net_benefit").label).toBe("Net Benefit to Date");
    expect(line("net_benefit").valueLabel).toMatch(/^-RM \d{1,3}(,\d{3})*\.\d{2}$/);
    expect(line("llm_spend").valueLabel).toMatch(/^RM \d+\.\d{2}$/);
    // the avoided share stays plausible: no more than about a quarter of the replies sent
    const o = WaOverview.parse(await get("/v1/whatsapp-cost/overview"));
    expect(o.months[3].messagesAvoided / o.months[3].serviceMessages).toBeLessThan(0.26);
    expect(o.months[3].messagesAvoided / o.months[3].serviceMessages).toBeGreaterThan(0.15);
  });

  it("shows the break-even volume, and it is where the net per month is zero", async () => {
    const r = WaRoi.parse(await get("/v1/whatsapp-cost/roi"));
    const be = r.lines.find((l) => l.key === "break_even")!;
    expect(be.label).toBe("Break-Even Volume");
    expect(r.breakEvenMessagesPerMonth).toBeGreaterThan(0);
    expect(be.value).toBe(r.breakEvenMessagesPerMonth);
    expect(be.valueLabel).toBe(`${r.breakEvenMessagesPerMonth!.toLocaleString("en-MY")} messages a month`);
    // December sends more than the break-even volume, which is why it pays back
    const o = WaOverview.parse(await get("/v1/whatsapp-cost/overview"));
    expect(o.months[3].serviceMessages / (6 / 31)).toBeGreaterThan(r.breakEvenMessagesPerMonth!);
    // the figure follows the admin inputs
    await app.inject({ method: "PUT", url: "/v1/settings/reply-consolidation", payload: { runningCostRmPerMonth: 300 }, headers: await bearerFor(app) });
    const higher = WaRoi.parse(await get("/v1/whatsapp-cost/roi"));
    expect(higher.breakEvenMessagesPerMonth!).toBeGreaterThan(r.breakEvenMessagesPerMonth!);
  });

  it("shows payback as not reached when the net per month is not positive, and follows the admin inputs", async () => {
    await app.inject({ method: "PUT", url: "/v1/settings/reply-consolidation", payload: { runningCostRmPerMonth: 5000 }, headers: await bearerFor(app) });
    const r = WaRoi.parse(await get("/v1/whatsapp-cost/roi"));
    expect(r.paybackMonths).toBeNull();
    expect(r.lines.find((l) => l.key === "payback")!.valueLabel).toBe("Not Reached");
    expect(r.lines.find((l) => l.key === "running_cost")!.value).toBeCloseTo(5000 * (1 + 6 / 31), 2);
    await app.inject({ method: "PUT", url: "/v1/settings/reply-consolidation", payload: { devCostRm: 100, runningCostRmPerMonth: 0 }, headers: await bearerFor(app) });
    const r2 = WaRoi.parse(await get("/v1/whatsapp-cost/roi"));
    expect(r2.lines.find((l) => l.key === "dev_cost")!.value).toBe(100);
    expect(r2.paybackMonths).toBeGreaterThan(0);
    expect(r2.paybackMonths).toBeLessThan(1);
    expect(r2.breakEvenMessagesPerMonth).toBe(0);
  });
});

describe("break-even volume", () => {
  const base = { rate: 0.0564, allowance: 1000, numbers: 2, runningCostRm: 150 };
  it("is running cost / (avoided share x rate - LLM cost per message) once each number is past its allowance", () => {
    const v = breakEvenVolume({ ...base, avoidedShare: 0.25, llmPerMessageRm: 0.0006 });
    expect(v).toBe(Math.ceil(150 / (0.25 * 0.0564 - 0.0006)));
    // at that volume the saving covers the cost: net is zero to within one message
    const s = v! / 2;
    const net = 2 * metaSaving(s, 0.25 * s, 1000, 0.0564) - 0.0006 * v! - 150;
    expect(Math.abs(net)).toBeLessThan(0.0564);
  });
  it("adds the free allowance back in when the volume is that low", () => {
    const o = { ...base, runningCostRm: 150, avoidedShare: 0.25, llmPerMessageRm: 0.0006, allowance: 8000 };
    const v = breakEvenVolume(o)!;
    expect(v).toBe(Math.ceil((150 + 2 * 8000 * 0.0564) / (0.0564 * 1.25 - 0.0006)));
    const s = v / 2;
    expect(Math.abs(2 * metaSaving(s, 0.25 * s, 8000, 0.0564) - 0.0006 * v - 150)).toBeLessThan(0.1);
  });
  it("does not exist when nothing is avoided or the LLM costs more than it saves", () => {
    expect(breakEvenVolume({ ...base, avoidedShare: 0, llmPerMessageRm: 0.0006 })).toBeNull();
    expect(breakEvenVolume({ ...base, avoidedShare: 0.01, llmPerMessageRm: 0.01 })).toBeNull();
    expect(breakEvenVolume({ ...base, avoidedShare: 0.2, llmPerMessageRm: 0.0006, runningCostRm: 0 })).toBe(0);
  });
});

describe("speed on the seeded history", () => {
  it("answers the overview and the ROI report in under 300 ms, the first time too", async () => {
    for (const url of ["/v1/whatsapp-cost/overview", "/v1/whatsapp-cost/roi", "/v1/whatsapp-cost/overview?queue=Kirana%20Care%20EN", "/v1/whatsapp-cost/reconciliation", "/v1/whatsapp-cost/baseline"]) {
      const t = performance.now();
      expect((await app.inject(url)).statusCode).toBe(200);
      expect(performance.now() - t, url).toBeLessThan(300);
    }
  });
  it("pages the logs quickly", async () => {
    for (const url of ["/v1/whatsapp-cost/interventions?page=40", "/v1/whatsapp-cost/llm-calls?page=100", "/v1/whatsapp-cost/service-messages?month=2026-10&avoidable=true&page=40", "/v1/whatsapp-cost/service-messages?page=300"]) {
      const t = performance.now();
      expect((await app.inject(url)).statusCode).toBe(200);
      expect(performance.now() - t, url).toBeLessThan(300);
    }
  });
});

describe("logs and exports", () => {
  it("pages the interventions 50 at a time, newest first, with filters", async () => {
    const p1 = WaInterventionList.parse(await get("/v1/whatsapp-cost/interventions"));
    expect(p1).toMatchObject({ page: 1, pageSize: 50 });
    expect(p1.items).toHaveLength(50);
    expect(p1.total).toBeGreaterThan(100);
    const p2 = WaInterventionList.parse(await get("/v1/whatsapp-cost/interventions?page=2"));
    expect(p2.items[0].id).not.toBe(p1.items[0].id);
    const f = WaInterventionList.parse(await get("/v1/whatsapp-cost/interventions?kind=merged_sent&month=2026-11"));
    expect(f.items.every((i) => i.kind === "merged_sent" && i.at.startsWith("2026-11") && !i.live)).toBe(true);
    expect(f.items.every((i) => i.messagesAvoided >= 1)).toBe(true);
    expect((await app.inject("/v1/whatsapp-cost/interventions?kind=nope")).statusCode).toBe(400);
  });

  it("lists LLM calls with live false for the seeded history, and service messages with the avoidable filter", async () => {
    const l = WaLlmCallList.parse(await get("/v1/whatsapp-cost/llm-calls?task=context_analysis"));
    expect(l.items.every((i) => i.task === "context_analysis" && i.live === false && i.chatId)).toBe(true);
    const hits = WaLlmCallList.parse(await get("/v1/whatsapp-cost/llm-calls?task=message_check&month=2026-11"));
    expect(hits.items.some((i) => i.cacheHit && i.tokensIn === 0)).toBe(true);
    const s = WaServiceMessageList.parse(await get("/v1/whatsapp-cost/service-messages?month=2026-10&numberId=KM-CARE&avoidable=true"));
    expect(s.items.every((i) => i.avoidableRule && i.month === "2026-10" && i.numberId === "KM-CARE")).toBe(true);
    expect(s.total).toBeGreaterThan(100);
  });

  it("exports CSV that opens in Excel, with a header row, the same filters, and an audit row each", async () => {
    const r = await app.inject("/v1/whatsapp-cost/export/interventions.csv?kind=merged_sent&month=2026-11");
    expect(r.statusCode).toBe(200);
    expect(r.headers["content-type"]).toMatch(/^text\/csv/);
    expect(r.headers["content-disposition"]).toContain("whatsapp-cost-interventions.csv");
    expect(r.body.startsWith("﻿\"id\",\"at\",\"chat_id\"")).toBe(true);
    const lines = r.body.trim().split("\r\n");
    const list = WaInterventionList.parse(await get("/v1/whatsapp-cost/interventions?kind=merged_sent&month=2026-11"));
    expect(lines).toHaveLength(list.total + 1);
    for (const k of ["llm-calls", "service-messages", "roi"]) expect((await app.inject(`/v1/whatsapp-cost/export/${k}.csv`)).statusCode).toBe(200);
    expect((await app.inject("/v1/whatsapp-cost/export/other.csv")).statusCode).toBe(404);
    const rows = audits("whatsapp_cost.exported");
    expect(rows).toHaveLength(4);
    expect(JSON.parse(rows[0].payload!)).toMatchObject({ kind: "interventions", rows: list.total, filters: { kind: "merged_sent", month: "2026-11" } });
    expect((await app.inject("/v1/whatsapp-cost/export/llm-calls.csv")).body.split("\r\n")[0]).toContain("\"live\"");
  });

  it("quotes cells and defuses formulas", () => {
    expect(toCsv(["a", "b"], [["x, \"y\"", "=SUM(A1)"]])).toBe("﻿\"a\",\"b\"\r\n\"x, \"\"y\"\"\",\"'=SUM(A1)\"\r\n");
  });
});

describe("existing Quality and ROI figures do not change", () => {
  it("excludes the use-wa- rows: the simulated month still sums to 14,990 and the live spend starts at zero", async () => {
    const s = await get("/v1/metrics/spend");
    expect(s.totalAiCostRm).toBeCloseTo(14990, 2);
    expect(s.aiUsage).toMatchObject({ rows: 0 });
    expect(app.ctx.db.select().from(schema.aiUsage).all().some((u) => u.id.startsWith("use-wa-"))).toBe(true);
  });
});
