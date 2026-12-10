import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { schema } from "@dairis/db";
import { createSimulator } from "../../simulator/src/simulator.js";
import { makeTestApp, ANONYMOUS, AS_SIMULATOR, TEST_SIMULATOR_KEY } from "./testing.js";
import type { App } from "./app.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(check: () => boolean, ms = 6000, label = "condition") {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return;
    await sleep(15);
  }
  throw new Error(`timed out waiting for ${label}`);
}

describe("Customer Goes Quiet: Simulator mode only", () => {
  it("refuses a Live Production session with 403 and accepts a Simulator one", async () => {
    const app = await makeTestApp({ LIVE_PRODUCTION_ENABLED: "true", AIRIS_AUTO_DELAY_MS: 0 });
    try {
      await app.inject({ method: "POST", url: "/v1/agents/chiew/status", payload: { status: "available" } });
      await app.inject({ method: "POST", url: "/v1/channels/whatsapp/webhook", payload: (await import("./testing.js")).waPayload("60170002290", "Hello", "q-1") });
      await app.ctx.engine.settled();
      const sign = async (mode: "simulator" | "production") => app.ctx.sessions.create("chiew", mode, mode === "production" ? "ewallet" : "telco").token;
      const quiet = (headers: Record<string, string>) => app.inject({ method: "POST", url: "/v1/simulator/chats/C-1004/quiet", payload: { quiet: true }, headers: { ...ANONYMOUS, ...headers } });
      const prod = await quiet({ authorization: `Bearer ${await sign("production")}` });
      expect(prod.statusCode).toBe(403);
      expect(app.ctx.db.select().from(schema.auditEvents).all().some((a) => a.action === "simulator.customer_quiet")).toBe(false);
      expect((await quiet({})).statusCode).toBe(401); // nobody: refused before the route runs
      expect((await quiet({ authorization: `Bearer ${await sign("simulator")}` })).statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it("is open to the simulator's key while Live Production is off, like the other demo controls, and closed to nobody (401)", async () => {
    const app = await makeTestApp({ AIRIS_AUTO_DELAY_MS: 0 });
    try {
      await app.inject({ method: "POST", url: "/v1/agents/chiew/status", payload: { status: "available" } });
      await app.inject({ method: "POST", url: "/v1/channels/whatsapp/webhook", payload: (await import("./testing.js")).waPayload("60170002290", "Hello", "q-1") });
      await app.ctx.engine.settled();
      expect((await app.inject({ method: "POST", url: "/v1/simulator/chats/C-1004/quiet", payload: { quiet: true }, headers: ANONYMOUS })).statusCode).toBe(401);
      expect((await app.inject({ method: "POST", url: "/v1/simulator/chats/C-1004/quiet", payload: { quiet: true }, headers: AS_SIMULATOR })).statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });
});

describe("the simulator and a quiet chat", () => {
  let app: App;
  let base: string;
  let sim: ReturnType<typeof createSimulator>;
  beforeEach(async () => {
    app = await makeTestApp({ AIRIS_AUTO_DELAY_MS: 40 });
    await app.listen({ port: 0, host: "127.0.0.1" });
    base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
    // Replies take 400 ms, so the quiet flag can be set after the reply was scheduled and before it is sent.
    sim = createSimulator({ apiUrl: base, key: () => TEST_SIMULATOR_KEY, timings: { arrivalMs: 100000, replyMinMs: 400, replyMaxMs: 400, gapMs: 5, reconnectMs: 50 } });
    await sim.start();
  });
  afterEach(async () => {
    sim.stop();
    await app.close();
  });

  const customerMessages = (id: string) => app.ctx.db.select().from(schema.messages).where(eq(schema.messages.chatId, id)).all().filter((m) => m.sender === "customer");
  const airisMessages = (id: string) => app.ctx.db.select().from(schema.messages).where(eq(schema.messages.chatId, id)).all().filter((m) => m.sender === "airis");
  /** The presenter, signed in as Chiew (Go Available, Customer Goes Quiet, close), beside the simulator. */
  const asChiew = () => ({ "content-type": "application/json", authorization: `Bearer ${app.ctx.sessions.create("chiew", "simulator").token}` });
  const setQuiet = (id: string, quiet: boolean) => fetch(`${base}/v1/simulator/chats/${id}/quiet`, { method: "POST", headers: asChiew(), body: JSON.stringify({ quiet }) });

  it("sends no scripted reply while quiet (checked when sending, not when scheduling) and sends the skipped reply when quiet ends", async () => {
    await fetch(`${base}/v1/agents/chiew/status`, { method: "POST", headers: asChiew(), body: JSON.stringify({ status: "available" }) });
    await until(() => sim.status().arrived.includes("C-1001"), 6000, "Nadia to arrive");
    // Nadia's first message is in; Airis sends the Pulse Check greeting, and the simulator schedules her answer 400 ms later.
    await until(() => airisMessages("C-1001").length === 1, 6000, "the greeting");
    expect(customerMessages("C-1001")).toHaveLength(1);
    expect((await setQuiet("C-1001", true)).status).toBe(200); // after scheduling, before sending
    await sleep(1200);
    expect(customerMessages("C-1001")).toHaveLength(1);
    expect(sim.status().held).toContain("C-1001");

    expect((await setQuiet("C-1001", false)).status).toBe(200);
    await until(() => customerMessages("C-1001").length === 2, 6000, "the skipped reply");
    expect(sim.status().held).not.toContain("C-1001");
  });

  it("does not send the skipped reply if the chat has ended meanwhile", async () => {
    await fetch(`${base}/v1/agents/chiew/status`, { method: "POST", headers: asChiew(), body: JSON.stringify({ status: "available" }) });
    await until(() => airisMessages("C-1001").length === 1, 6000, "the greeting");
    await setQuiet("C-1001", true);
    await sleep(700);
    await fetch(`${base}/v1/chats/C-1001/close`, { method: "POST", headers: asChiew(), body: JSON.stringify({ reason: "no_response" }) });
    await sleep(100);
    expect(app.ctx.db.select().from(schema.chats).where(eq(schema.chats.id, "C-1001")).get()?.section).toBe("ended");
    await setQuiet("C-1001", false).catch(() => undefined); // ended: refused, the flag is not what ends the hold
    await sleep(2500); // past the simulator's 2 s safety check
    expect(customerMessages("C-1001")).toHaveLength(1);
    expect(sim.status().held).not.toContain("C-1001"); // the simulator forgot the held reply
  });
});
