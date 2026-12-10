import { describe, expect, it } from "vitest";
import { PACING_DEFAULTS } from "@dairis/contracts";
import { makeTestApp } from "./testing.js";

describe("pacing settings (docs/behavioral-intelligence.md 5.3 to 5.5)", () => {
  it("returns the defaults, saves a change, audits each changed key once and validates the body", async () => {
    const app = await makeTestApp();
    const get = await app.inject({ method: "GET", url: "/v1/settings/pacing" });
    expect(get.json()).toEqual(PACING_DEFAULTS);

    const put = await app.inject({ method: "PUT", url: "/v1/settings/pacing", payload: { liveChatPauseSec: 20, burstGuard: "off" } });
    expect(put.statusCode).toBe(200);
    expect(put.json()).toMatchObject({ liveChatPauseSec: 20, burstGuard: "off", burstSettleSec: 8 });

    const again = await app.inject({ method: "PUT", url: "/v1/settings/pacing", payload: { liveChatPauseSec: 20 } });
    expect(again.statusCode).toBe(200);
    const rows = app.ctx.sqlite!.prepare("SELECT target, payload FROM audit_events WHERE action = 'settings.updated' AND target LIKE 'pacing.%' ORDER BY rowid").all() as Array<{ target: string; payload: string }>;
    expect(rows.map((r) => r.target)).toEqual(["pacing.liveChatPauseSec", "pacing.burstGuard"]);
    expect(JSON.parse(rows[0].payload)).toMatchObject({ area: "pacing", from: null, to: 20 });

    expect((await app.inject({ method: "PUT", url: "/v1/settings/pacing", payload: { burstSettleSec: 99 } })).statusCode).toBe(400);
    await app.close();
  });
});
