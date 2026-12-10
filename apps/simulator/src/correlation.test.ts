import { describe, expect, it, vi } from "vitest";
import { CORRELATION_HEADER, correlatedFetch, simulatorFetch, simulatorKeyHolder } from "./simulator.js";
import { SIMULATOR_KEY_HEADER } from "./key.js";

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

describe("the simulator's private key", () => {
  const KEY = "k".repeat(40);
  it("goes with every call to the API, and never to another host (Mailpit)", async () => {
    const base = vi.fn(async () => new Response("{}"));
    const f = correlatedFetch(API, base as unknown as typeof fetch, () => KEY);
    await f(`${API}/v1/chats`);
    await f("http://localhost:8025/api/v1/messages");
    const [toApi, toMailpit] = base.mock.calls as unknown as Array<[string, RequestInit | undefined]>;
    expect(new Headers(toApi[1]?.headers).get(SIMULATOR_KEY_HEADER)).toBe(KEY);
    expect(toMailpit[1]?.headers).toBeUndefined();
  });

  it("is not sent while the simulator has none yet", async () => {
    const base = vi.fn(async () => new Response("{}"));
    await correlatedFetch(API, base as unknown as typeof fetch, () => "")(`${API}/v1/chats`);
    expect(new Headers((base.mock.calls[0] as unknown as [string, RequestInit])[1].headers).has(SIMULATOR_KEY_HEADER)).toBe(false);
  });

  it("is read again while empty (the API starts later) and after forget (a 401), and kept otherwise", () => {
    const reads = ["", "first", "second"];
    const read = vi.fn(() => reads.shift() ?? "none");
    const h = simulatorKeyHolder(read);
    expect(h.get()).toBe("");
    expect(h.get()).toBe("first");
    expect(h.get()).toBe("first");
    expect(read).toHaveBeenCalledTimes(2);
    h.forget();
    expect(h.get()).toBe("second");
  });

  it("a 401 from the API reads the key again and tells the operator once, until a call succeeds; other hosts' 401s are not the key's", async () => {
    const statuses = [401, 401, 200, 401];
    const base = vi.fn(async (input: string) => new Response("{}", { status: input.startsWith(API) ? statuses.shift() ?? 200 : 401 }));
    const read = vi.fn(() => KEY);
    const lines: string[] = [];
    const f = simulatorFetch(API, base as unknown as typeof fetch, simulatorKeyHolder(read), (l) => lines.push(l));
    for (let i = 0; i < 4; i++) await f(`${API}/v1/chats`);
    await f("http://localhost:8025/api/v1/messages");
    expect(lines).toEqual([
      "the API refused the simulator's key (401): the API and the simulator must share data/simulator.key, or the same SIMULATOR_KEY",
      "the API refused the simulator's key (401): the API and the simulator must share data/simulator.key, or the same SIMULATOR_KEY",
    ]);
    expect(read).toHaveBeenCalledTimes(3);
    expect(lines.join(" ")).not.toContain(KEY);
  });
});
