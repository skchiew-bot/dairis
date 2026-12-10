import { describe, expect, it, vi } from "vitest";
import { CORRELATION_HEADER, correlatedFetch } from "./simulator.js";

const API = "http://127.0.0.1:4000";
/** CORRELATION_HEADER and CorrelationId in packages/contracts/src/intelligence.ts (the simulator does not depend on that package). */
const CONTRACT_HEADER = "x-correlation-id";
const VALID = /^[A-Za-z0-9._:-]{8,80}$/;

describe("simulator correlation ids", () => {
  it("uses the contract's header name", () => {
    expect(CORRELATION_HEADER).toBe(CONTRACT_HEADER);
  });

  it("sends a fresh sys-sim- id on every call to the API, keeping the other headers", async () => {
    const base = vi.fn(async () => new Response("{}"));
    const f = correlatedFetch(API, base as unknown as typeof fetch);
    await f(`${API}/v1/channels/whatsapp/webhook`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    await f(`${API}/v1/chats/C-1001`);
    const sent = base.mock.calls.map((c) => new Headers((c as unknown as [string, RequestInit])[1].headers));
    const ids = sent.map((h) => h.get(CORRELATION_HEADER)!);
    expect(ids[0]).toMatch(/^sys-sim-/);
    expect(ids[0]).not.toBe(ids[1]);
    for (const id of ids) expect(id).toMatch(VALID);
    expect(sent[0].get("content-type")).toBe("application/json");
  });

  it("leaves calls to other hosts (Mailpit) alone", async () => {
    const base = vi.fn(async () => new Response("{}"));
    const f = correlatedFetch(API, base as unknown as typeof fetch);
    await f("http://localhost:8025/api/v1/messages");
    expect((base.mock.calls[0] as unknown as [string, RequestInit | undefined])[1]?.headers).toBeUndefined();
  });
});
