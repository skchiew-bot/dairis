import { describe, expect, it } from "vitest";
import { DemoUsers, Session } from "@dairis/contracts";
import { eq } from "drizzle-orm";
import { schema } from "@dairis/db";
import { applyCaseAction } from "./airis/cases.js";
import { PHONES } from "./workbench.helpers.js";
import { signIn, useGoldApp } from "./gold.helpers.js";
import { ANONYMOUS } from "./testing.js";

describe("Gold Cases: people, sign-in and access", () => {
  const g = useGoldApp();

  it("signs in as Chiew by default and as any seeded person, with role, team and permissions", async () => {
    const def = Session.parse((await g.post("/v1/auth/demo", { mode: "simulator" })).json());
    expect(def).toMatchObject({ agentId: "chiew", agentName: "Chiew", role: "Agent", team: "Kirana Care EN", permissions: ["gold_case.submit", "demo.control"] });
    const a = Session.parse((await g.post("/v1/auth/demo", { mode: "simulator", agentId: "aisyah" })).json());
    expect(a).toMatchObject({ agentId: "aisyah", agentName: "Aisyah R.", role: "QA Reviewer", permissions: ["gold_case.submit", "gold_case.review"] });
    expect(g.audits("auth.demo_signed_in").map((r) => JSON.parse(r.payload!))).toEqual([{ mode: "simulator", agentId: "chiew" }, { mode: "simulator", agentId: "aisyah" }]);
  });

  it("returns 404 for an unknown person and keeps Live Production closed", async () => {
    expect((await g.post("/v1/auth/demo", { mode: "simulator", agentId: "nobody" })).statusCode).toBe(404);
    expect((await g.post("/v1/auth/demo", { mode: "production", agentId: "aisyah" })).statusCode).toBe(403);
  });

  it("lists the demo people in routing order", async () => {
    const users = DemoUsers.parse((await g.app.inject("/v1/auth/demo-users")).json()).users;
    expect(users.map((u) => u.id)).toEqual(["chiew", "aisyah", "rina"]);
    expect(users[2]).toMatchObject({ name: "Rina K.", role: "Team Lead", team: "Kirana Care EN" });
  });

  it("needs a session on every gold-cases and playbooks route (401 Sign in first)", async () => {
    for (const url of ["/v1/gold-cases", "/v1/gold-cases/taxonomy", "/v1/gold-cases/queue", "/v1/gold-cases/GC-011", "/v1/playbooks", "/v1/playbooks/PB-021"]) {
      const r = await g.app.inject({ url: url, headers: ANONYMOUS });
      expect([url, r.statusCode, r.json()]).toEqual([url, 401, { error: "Sign in first" }]);
    }
    for (const url of ["/v1/gold-cases", "/v1/playbooks", "/v1/playbooks/draft"]) expect((await g.app.inject({ method: "POST", url, payload: {}, headers: ANONYMOUS })).statusCode).toBe(401);
  });

  it("never gives a chat to a reviewer with no slots, even when they go available", async () => {
    await g.post("/v1/agents/aisyah/status", { status: "available" });
    await g.post("/v1/agents/rina/status", { status: "available" });
    const r = await g.say(PHONES.nadia, "I’m going to Tokyo next week, will my data work?");
    expect(r.json().results[0].assignedTo).toBeNull();
    await g.online();
    expect(g.chatRow("C-1001").agentId).toBe("chiew");
  });

  it("generated ticket ids do not depend on the seeded historical tickets", async () => {
    const total = g.app.ctx.db.select().from(schema.tickets).all().length;
    expect(total).toBe(11);
    const out = applyCaseAction(g.app.ctx, { customerId: "cus-nadia", agentId: "chiew" }, { action: "new", reasons: [], confidence: 0.9, verdict: "New Case", tone: "ok" }, null, "open", new Date().toISOString());
    expect(out.ticketId).toBe("DEMO-104306");
    expect(g.app.ctx.db.select().from(schema.tickets).where(eq(schema.tickets.id, "DEMO-104306")).get()).toBeTruthy();
  });

  it("signs sessions per person", async () => {
    const aisyah = await signIn(g.app, "aisyah");
    expect((await aisyah.get("/v1/gold-cases")).statusCode).toBe(200);
  });
});
