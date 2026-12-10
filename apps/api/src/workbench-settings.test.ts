import { describe, expect, it } from "vitest";
import { DisplaySettings } from "@dairis/contracts";
import { useWorkbenchApp } from "./workbench.helpers.js";

const h = useWorkbenchApp();
const { put, audits } = h;

describe("display settings", () => {
  it("defaults apiActivityVisible to false and keeps blinkEnabled", async () => {
    expect(DisplaySettings.parse((await h.app.inject("/v1/settings")).json())).toEqual({ blinkEnabled: true, apiActivityVisible: false, turnArrowsAnimated: true, nextStepCheck: false });
  });

  it("saves turnArrowsAnimated and audits settings.updated with the change", async () => {
    const r = await put("/v1/settings", { turnArrowsAnimated: false });
    expect(DisplaySettings.parse(r.json())).toEqual({ blinkEnabled: true, apiActivityVisible: false, turnArrowsAnimated: false, nextStepCheck: false });
    expect(DisplaySettings.parse((await h.app.inject("/v1/settings")).json()).turnArrowsAnimated).toBe(false);
    const rows = audits("settings.updated");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ target: "turnArrowsAnimated" });
    expect(JSON.parse(rows[0].payload!)).toEqual({ area: "display", before: { turnArrowsAnimated: true }, after: { turnArrowsAnimated: false } });
    await put("/v1/settings", { turnArrowsAnimated: false }); // no change: no row
    expect(audits("settings.updated")).toHaveLength(1);
  });

  it("accepts a partial update, audits one row per changed key, returns the full settings", async () => {
    const r = await put("/v1/settings", { apiActivityVisible: true });
    expect(DisplaySettings.parse(r.json())).toEqual({ blinkEnabled: true, apiActivityVisible: true, turnArrowsAnimated: true, nextStepCheck: false });
    let rows = audits("settings.updated");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ target: "apiActivityVisible" });
    expect(JSON.parse(rows[0].payload!)).toEqual({ area: "display", before: { apiActivityVisible: false }, after: { apiActivityVisible: true } });

    const both = DisplaySettings.parse((await put("/v1/settings", { blinkEnabled: false, apiActivityVisible: false })).json());
    expect(both).toEqual({ blinkEnabled: false, apiActivityVisible: false, turnArrowsAnimated: true, nextStepCheck: false });
    rows = audits("settings.updated");
    expect(rows.map((x) => x.target).sort()).toEqual(["apiActivityVisible", "apiActivityVisible", "blinkEnabled"]);

    await put("/v1/settings", { blinkEnabled: false }); // no change: no row
    expect(audits("settings.updated")).toHaveLength(3);
    expect(DisplaySettings.parse((await h.app.inject("/v1/settings")).json())).toEqual({ blinkEnabled: false, apiActivityVisible: false, turnArrowsAnimated: true, nextStepCheck: false });
    expect((await put("/v1/settings", { apiActivityVisible: "yes" })).statusCode).toBe(400);
  });
});
