import { afterEach, describe, expect, it, vi } from "vitest";
import { CORRELATION_HEADER, CorrelationId } from "@dairis/contracts";
import { getAirisPanel, getChat, newCorrelationId, revealField, signInDemo } from "./client";
import { getLastCall, redact, shortBody } from "./lastCall";
import { canManageSettings, SETTINGS_READ_ONLY } from "./permissions";

const reply = (status: number, body: unknown) => vi.fn(async () => ({ status, json: async () => body }) as Response);
afterEach(() => vi.unstubAllGlobals());

describe("api client", () => {
  it("reports routes that are not built yet as unavailable, without throwing", async () => {
    vi.stubGlobal("fetch", reply(404, { error: "Not found" }));
    const r = await getAirisPanel("C-1001");
    expect(r).toMatchObject({ ok: false, status: 404, unavailable: true });
    vi.stubGlobal("fetch", reply(501, { error: "Not implemented" }));
    expect(await getAirisPanel("C-1001")).toMatchObject({ ok: false, unavailable: true });
  });

  it("returns the 403 for an early reveal as a normal result", async () => {
    vi.stubGlobal("fetch", reply(403, { error: "Verify identity first" }));
    expect(await revealField("C-1001", "nric")).toMatchObject({ ok: false, status: 403, unavailable: false, error: "Verify identity first" });
  });

  it("treats Live Production 403 as a failure that stores nothing", async () => {
    vi.stubGlobal("fetch", reply(403, { error: "Live Production is not enabled. Use Simulator mode." }));
    const r = await signInDemo({ mode: "production", email: "a@b.co" });
    expect(r.ok).toBe(false);
  });

  it("flags a response that does not match the contract", async () => {
    vi.stubGlobal("fetch", reply(200, { nope: true }));
    expect(await getChat("C-1001")).toMatchObject({ ok: false, unavailable: false });
  });

  it("survives a network failure", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    expect(await getChat("C-1001")).toMatchObject({ ok: false, status: 0 });
  });
});

describe("correlation ids", () => {
  /** A fetch that answers 404 and echoes the id it was sent, or answers with its own. */
  const echo = (sent: string[], own?: string) => vi.fn(async (_path: string, init: RequestInit) => {
    const id = (init.headers as Record<string, string>)[CORRELATION_HEADER];
    sent.push(id);
    return { status: 404, headers: new Headers({ [CORRELATION_HEADER]: own ?? id }), json: async () => ({ error: "Not found" }) } as unknown as Response;
  });

  it("sends a fresh, valid x-correlation-id with every call and keeps the answered id with the last call", async () => {
    const sent: string[] = [];
    vi.stubGlobal("fetch", echo(sent));
    await getAirisPanel("C-1001");
    await getAirisPanel("C-1001");
    expect(sent).toHaveLength(2);
    expect(sent[0]).toMatch(/^web-/);
    expect(sent[0]).not.toBe(sent[1]);
    for (const id of sent) expect(CorrelationId.safeParse(id).success).toBe(true);
    expect(getLastCall()).toMatchObject({ method: "GET", status: 404, correlationId: sent[1] });
  });

  it("keeps the API's own id when the API replaced the one sent", async () => {
    vi.stubGlobal("fetch", echo([], "cor-from-the-api-0001"));
    await getAirisPanel("C-1001");
    expect(getLastCall()?.correlationId).toBe("cor-from-the-api-0001");
  });

  it("makes ids that the API accepts", () => {
    for (let i = 0; i < 20; i++) expect(CorrelationId.safeParse(newCorrelationId()).success).toBe(true);
  });
});

describe("settings permission", () => {
  it("only a session with settings.manage may change settings; the caption is sentence case", () => {
    expect(canManageSettings(null)).toBe(false);
    expect(canManageSettings({ token: "t", agentId: "chiew", agentName: "Chiew", mode: "simulator", expiresAt: "", permissions: ["gold_case.submit", "demo.control"] })).toBe(false);
    expect(canManageSettings({ token: "t", agentId: "rina", agentName: "Rina K.", mode: "simulator", expiresAt: "", permissions: ["settings.manage"] })).toBe(true);
    expect(SETTINGS_READ_ONLY).toBe("Only a Team Lead can change settings. Switch to Rina K. to edit.");
  });
});

describe("API bar text", () => {
  it("hides tokens and revealed values", () => {
    expect(JSON.stringify(redact({ token: "abc", agentId: "chiew", value: "900314-18-5126", ttlSeconds: 3 }))).toBe('{"token":"[hidden]","agentId":"chiew","value":"[hidden]","ttlSeconds":3}');
  });
  it("shortens long bodies", () => {
    expect(shortBody("x".repeat(400)).length).toBe(150);
  });
});
