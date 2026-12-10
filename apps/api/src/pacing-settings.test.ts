import { describe, expect, it } from "vitest";
import { PACING_DEFAULTS } from "@dairis/contracts";
import { bearerFor, makeTestApp, ANONYMOUS } from "./testing.js";

describe("pacing settings (docs/behavioral-intelligence.md 5.3 to 5.5)", () => {
  it("returns the defaults, saves a change, audits each changed key once and validates the body", async () => {
    const app = await makeTestApp();
    const headers = await bearerFor(app, "rina");
    const get = await app.inject({ method: "GET", url: "/v1/settings/pacing" });
    expect(get.json()).toEqual(PACING_DEFAULTS);

    const put = await app.inject({ method: "PUT", url: "/v1/settings/pacing", headers, payload: { liveChatPauseSec: 20, burstGuard: "off" } });
    expect(put.statusCode).toBe(200);
    expect(put.json()).toMatchObject({ liveChatPauseSec: 20, burstGuard: "off", burstSettleSec: 8 });

    const again = await app.inject({ method: "PUT", url: "/v1/settings/pacing", headers, payload: { liveChatPauseSec: 20 } });
    expect(again.statusCode).toBe(200);
    const rows = app.ctx.sqlite!.prepare("SELECT actor, target, payload FROM audit_events WHERE action = 'settings.updated' AND target LIKE 'pacing.%' ORDER BY rowid").all() as Array<{ actor: string; target: string; payload: string }>;
    expect(rows.map((r) => r.target)).toEqual(["pacing.liveChatPauseSec", "pacing.burstGuard"]);
    expect(rows[0].actor).toBe("rina");
    expect(JSON.parse(rows[0].payload)).toEqual({ area: "pacing", before: { liveChatPauseSec: null }, after: { liveChatPauseSec: 20 } });

    expect((await app.inject({ method: "PUT", url: "/v1/settings/pacing", headers, payload: { burstSettleSec: 99 } })).statusCode).toBe(400);
    await app.close();
  });

  it("refuses a change without a session (401) and without settings.manage (403), and changes nothing", async () => {
    const app = await makeTestApp();
    expect((await app.inject({ method: "PUT", url: "/v1/settings/pacing", payload: { burstGuard: "off" }, headers: ANONYMOUS })).statusCode).toBe(401);
    const chiew = await bearerFor(app, "chiew");
    const denied = await app.inject({ method: "PUT", url: "/v1/settings/pacing", headers: chiew, payload: { burstGuard: "off" } });
    expect(denied.statusCode).toBe(403);
    expect(denied.json().message ?? denied.json().error).toMatch(/Team Lead/);
    expect((await app.inject({ method: "GET", url: "/v1/settings/pacing" })).json()).toEqual(PACING_DEFAULTS);
    await app.close();
  });
});
