import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Session } from "@dairis/contracts";
import { schema } from "@dairis/db";
import { makeTestApp, PHONES, TEST_SIMULATOR_KEY, waPayload } from "./testing.js";
import { SIMULATOR_KEY_HEADER } from "./auth/simulatorKey.js";
import type { App } from "./app.js";

let app: App;
let base: string;
beforeEach(async () => {
  app = await makeTestApp();
  await app.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
});
afterEach(async () => {
  await app.close();
});

/** Reads an SSE response until `done` returns true or the timeout passes. */
async function readStream(res: Response, done: (text: string) => boolean, ms = 5000) {
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let text = "";
  const deadline = Date.now() + ms;
  while (Date.now() < deadline && !done(text)) {
    const chunk = await Promise.race([reader.read(), new Promise<null>((r) => setTimeout(() => r(null), 200))]);
    if (chunk && !chunk.done) text += dec.decode(chunk.value);
    if (chunk?.done) break;
  }
  await reader.cancel();
  return text;
}

/** Chiew signed in, and the simulator's key for the webhook it plays. */
const json = (path: string, body: unknown) => fetch(base + path, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${app.ctx.sessions.create("chiew", "simulator").token}`, [SIMULATOR_KEY_HEADER]: TEST_SIMULATOR_KEY }, body: JSON.stringify(body) });

describe("SSE auth", () => {
  it("401s without a token and with a bad token", async () => {
    expect((await fetch(`${base}/v1/events`)).status).toBe(401);
    expect((await fetch(`${base}/v1/events?token=nope`)).status).toBe(401);
  });
});

describe("Phase 2 exit check", () => {
  it("setting chiew available then Nadia's webhook puts chat.assigned on the stream and writes audit", async () => {
    const session = Session.parse(await (await json("/v1/auth/demo", { mode: "simulator" })).json());
    const stream = await fetch(`${base}/v1/events?token=${session.token}&agent=chiew`);
    expect(stream.status).toBe(200);
    expect(stream.headers.get("content-type")).toContain("text/event-stream");
    const reading = readStream(stream, (t) => t.includes("event: chat.assigned"));

    await json("/v1/agents/chiew/status", { status: "available" });
    const hook = await json("/v1/channels/whatsapp/webhook", waPayload(PHONES.nadia, "I’m going to Tokyo next week, will my data work?"));
    expect(hook.status).toBe(200);

    const text = await reading;
    expect(text).toContain("event: hello");
    expect(text).toContain("event: agent.status_changed");
    expect(text).toContain("event: message.received");
    expect(text).toContain(`event: chat.assigned\ndata: {"type":"chat.assigned","chatId":"C-1001","agentId":"chiew","section":"pulse"}`);
    const row = app.ctx.db.select().from(schema.auditEvents).all().find((a) => a.action === "webhook.message_received" && a.target === "C-1001");
    expect(row).toBeTruthy();
  });

  it("filters other agents' events with ?agent=", async () => {
    const session = Session.parse(await (await json("/v1/auth/demo", { mode: "simulator" })).json());
    const stream = await fetch(`${base}/v1/events?token=${session.token}&agent=someone-else`);
    const reading = readStream(stream, () => false, 600);
    await json("/v1/agents/chiew/status", { status: "available" });
    const text = await reading;
    expect(text).toContain("event: hello");
    expect(text).not.toContain("agent.status_changed");
  });

  it("sends heartbeats and cleans up subscribers on disconnect", async () => {
    await app.close();
    app = await makeTestApp({ HEARTBEAT_MS: 50 });
    await app.listen({ port: 0, host: "127.0.0.1" });
    base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
    const session = Session.parse(await (await json("/v1/auth/demo", { mode: "simulator" })).json());
    const before = app.ctx.bus.size; // the step engine is itself a subscriber
    const stream = await fetch(`${base}/v1/events?token=${session.token}`);
    expect(app.ctx.bus.size).toBe(before + 1);
    const text = await readStream(stream, (t) => t.includes("event: heartbeat"));
    expect(text).toContain("event: heartbeat");
    await new Promise((r) => setTimeout(r, 100));
    expect(app.ctx.bus.size).toBe(before);
  });
});
