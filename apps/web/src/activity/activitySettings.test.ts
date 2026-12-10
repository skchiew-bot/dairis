import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getActivitySettingsSnapshot, refreshActivitySettings, resetActivitySettingsForTest, setActivitySettingsSnapshot, subscribeActivitySettings, trackingFrom } from "./activitySettings";

const reply = (status: number, body: unknown) => vi.fn(async () => ({ status, json: async () => body }) as Response);
beforeEach(() => resetActivitySettingsForTest());
afterEach(() => vi.unstubAllGlobals());

describe("activity settings store", () => {
  it("turns sending on only from an API answer", async () => {
    expect(trackingFrom(getActivitySettingsSnapshot())).toBeNull();
    vi.stubGlobal("fetch", reply(200, { trackingEnabled: true, agentNudges: false }));
    await refreshActivitySettings();
    expect(getActivitySettingsSnapshot()).toMatchObject({ state: "ready", data: { trackingEnabled: true, agentNudges: false } });
    expect(trackingFrom(getActivitySettingsSnapshot())).toBe(true);
  });

  it("keeps the last answer when a refresh fails, and holds signals while the route is not built", async () => {
    setActivitySettingsSnapshot({ trackingEnabled: false, agentNudges: true });
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    await refreshActivitySettings();
    expect(trackingFrom(getActivitySettingsSnapshot())).toBe(false);
    resetActivitySettingsForTest();
    vi.stubGlobal("fetch", reply(404, { error: "Not found" }));
    await refreshActivitySettings();
    expect(getActivitySettingsSnapshot().state).toBe("unavailable");
    expect(trackingFrom(getActivitySettingsSnapshot())).toBeNull();
  });

  it("tells every subscriber when Settings saves a change", () => {
    const seen: boolean[] = [];
    const stop = subscribeActivitySettings(() => seen.push(getActivitySettingsSnapshot().data?.trackingEnabled ?? false));
    setActivitySettingsSnapshot({ trackingEnabled: false, agentNudges: true });
    stop();
    setActivitySettingsSnapshot({ trackingEnabled: true, agentNudges: true });
    expect(seen).toEqual([false]);
  });

  it("asks once while a request is already on its way", async () => {
    const f = reply(200, { trackingEnabled: true, agentNudges: true });
    vi.stubGlobal("fetch", f);
    await Promise.all([refreshActivitySettings(), refreshActivitySettings()]);
    expect(f).toHaveBeenCalledTimes(1);
  });
});
