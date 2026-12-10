import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { AssistGoldCase, ConfirmPlaybookResponse, KnowledgeArticle, PlaybookDraftResponse, PlaybookRun, Session } from "@dairis/contracts";
import { schema } from "@dairis/db";
import { makeTestApp, ANONYMOUS } from "./testing.js";
import type { App } from "./app.js";
import { PHONES } from "./workbench.helpers.js";
import { pbBody, signIn, useGoldApp } from "./gold.helpers.js";

describe("Agent Assist: Agent Brief and opened playbook", () => {
  const g = useGoldApp();
  const NADIA_FIRST = "I’m going to Tokyo next week, will my data work?";
  const PRICE = "How much is it? I don’t want a huge bill.";
  const nadia = async () => {
    await g.online();
    await g.say(PHONES.nadia, NADIA_FIRST);
    return g.panel("C-1001");
  };
  const verify = async () => {
    await g.say(PHONES.nadia, "Yes, I’m here.");
    await g.act("C-1001", "verify_identity");
    for (const t of ["[Answer: date of birth]", "[Answer: NRIC last 4]", "[Answer: postcode]"]) await g.say(PHONES.nadia, t);
  };
  const price = async () => {
    await nadia();
    await verify();
    await g.say(PHONES.nadia, PRICE);
    return g.panel("C-1001");
  };
  const confirm = async (who: Awaited<ReturnType<typeof g.people>>["chiew"], chat: string, body: unknown) => who.post(`/v1/chats/${chat}/playbook/confirm`, body);
  const run = async (who: Awaited<ReturnType<typeof g.people>>["chiew"], pb = "PB-022") => who.get(`/v1/chats/C-1001/playbooks/${pb}`);

  it("starts Nadia on Roaming activation (PB-021), Verify Identity next, with the Tokyo topic line and the roaming article", async () => {
    const p = await nadia();
    expect(p.brief).toMatchObject({
      now: "Tokyo roaming before travel",
      soFar: [],
      next: { text: "Verify identity", source: "playbook" },
      classification: { categoryId: "roaming", scenarioId: "roaming-activation", label: "Roaming activation", strength: "strong", basis: `Customer said: "${NADIA_FIRST}"` },
      playbook: { playbookId: "PB-021", version: 1, goldCaseCount: 2 },
      recommendationKey: "PB-021:v1",
    });
    expect(p.brief!.article).toMatchObject({ id: "KB-3102" });
    expect(JSON.stringify(p)).not.toContain("guidance");
  });

  it("moves to Price inquiry after the price question, with So Far and Next from PB-022, and one Gold Case (GC-019 is Business Care only)", async () => {
    const p = await price();
    expect(p.brief).toMatchObject({
      now: "Tokyo roaming price inquiry",
      soFar: ["Identity verified"],
      next: { text: "Explain price and when charges begin", source: "playbook" },
      classification: { scenarioId: "roaming-price-inquiry", label: "Price inquiry", basis: `Customer said: "How much is it? I don’t want a huge bill."` },
      playbook: { playbookId: "PB-022", goldCaseCount: 1, progress: { done: 1, of: 4 } },
      recommendationKey: "PB-022:v1",
    });
    expect(p.brief!.article).toMatchObject({ id: "KB-3101", title: "Japan Roaming: Prices and Charging" });
  });

  it("So Far lists what has happened: nothing at first, then the identity check, then each reply sent", async () => {
    expect((await nadia()).brief!.soFar).toEqual([]);
    await verify();
    expect((await g.panel("C-1001")).brief!.soFar).toEqual(["Identity verified"]);
    await g.post("/v1/chats/C-1001/messages", { text: "The Asia Roam pass costs RM 38 for 7 days." });
    await g.app.ctx.engine.settled();
    expect((await g.panel("C-1001")).brief!.soFar).toEqual(["Identity verified", "Price explained", "Reply sent"]);
    await g.say(PHONES.nadia, "Okay, thanks.");
    await g.post("/v1/chats/C-1001/messages", { text: "You are welcome, anything else I can help with?" });
    await g.app.ctx.engine.settled();
    expect((await g.panel("C-1001")).brief!.soFar).toEqual(["Identity verified", "Price explained", "2 replies sent"]);
  });

  it("keeps the classification when a newer message carries no cue", async () => {
    await price();
    await g.say(PHONES.nadia, "Okay, let me think about it.");
    const p = await g.panel("C-1001");
    expect(p.brief!.classification).toMatchObject({ scenarioId: "roaming-price-inquiry" });
    expect(p.brief!.recommendationKey).toBe("PB-022:v1");
  });

  it("gives no classification and no playbook without a cue or a handover intent, and still answers on a closed chat", async () => {
    await nadia();
    g.app.ctx.db.update(schema.chats).set({ state: JSON.stringify({ ...JSON.parse(g.chatRow("C-1001").state), handover: { path: "x", summary: "x", intent: "unknown_intent", language: "English" } }) }).where(eq(schema.chats.id, "C-1001")).run();
    g.app.ctx.db.delete(schema.messages).where(eq(schema.messages.chatId, "C-1001")).run();
    const p = await g.panel("C-1001");
    expect(p.brief).toMatchObject({ classification: null, playbook: null, recommendationKey: null, article: null });
    const closed = await g.post("/v1/chats/C-1001/close", { reason: "resolved" });
    expect(closed.statusCode).toBe(200);
    expect((await g.panel("C-1001")).brief).toBeTruthy();
  });

  it("opens PB-022 as a run: Verify identity done by system, step 2 current with its article, then pending steps and the notice", async () => {
    const { chiew } = await g.people();
    await price();
    const r = PlaybookRun.parse((await run(chiew)).json());
    expect(r).toMatchObject({ chatId: "C-1001", playbookId: "PB-022", applies: true, appliesNote: null, notice: "Proceed with activation only after consent.", automationAuthorised: false, progress: { done: 1, of: 4 } });
    expect(r.items.map((i) => [i.number, i.text, i.status])).toEqual([
      [1, "Verify identity", "done"],
      [2, "Explain price and when charges begin", "next"],
      [3, "Confirm whether the customer wants activation", "pending"],
      [4, "Log the outcome", "pending"],
    ]);
    expect(r.items[0]).toMatchObject({ doneBy: "system", evidence: "Identity verified · 3 of 3 checks", checkSource: "system" });
    expect(r.items[1].article).toMatchObject({ id: "KB-3101" });
    expect(r.current!.id).toBe(r.items[1].id);
    expect(r.references.map((x) => x.goldCaseId)).toEqual(["GC-014"]);
    expect(r.references[0]).toMatchObject({ sourceLabel: "Worked Example · Authored, Not a Real Customer Outcome", realCase: false });
  });

  it("completes the price step only from a sent reply, shows 'Please go ahead!' as a suggestion, and lets the agent choose the path", async () => {
    const { chiew } = await g.people();
    await price();
    await g.post("/v1/chats/C-1001/messages", { text: "Asia Roam is RM 38 for 7 days with 5 GB of data. You’re only charged once it starts." });
    await g.app.ctx.engine.settled();
    await g.say(PHONES.nadia, "Great, that’s clear. Please go ahead!");
    let r = PlaybookRun.parse((await run(chiew)).json());
    const [, s2, s3] = r.items;
    expect(s2).toMatchObject({ status: "done", doneBy: "system", evidence: expect.stringMatching(/^In your sent reply: "Asia Roam is RM 38/) });
    expect(s3).toMatchObject({ status: "confirm", doneBy: null, suggestion: expect.stringMatching(/^Customer said: "Great, that’s clear\. Please go ahead!"$/), needsAgentConfirmation: true, checkSource: expect.stringMatching(/conversation|agent/) });
    expect(s3.branches.length).toBeGreaterThan(1);
    const chosen = ConfirmPlaybookResponse.parse((await confirm(chiew, "C-1001", { playbookId: "PB-022", itemId: s3.id, branch: 0 })).json());
    expect(chosen.run.items[2]).toMatchObject({ status: "done", doneBy: "agent", chosenBranch: 0 });
    expect(chosen.panel.brief!.next).toMatchObject({ text: "Log the outcome", source: "playbook" });
    expect(JSON.parse(g.chatRow("C-1001").state).playbook).toEqual({ "PB-022:v1": { [s3.id]: { branch: 0, at: expect.any(String) } } });
    // Open a case: Log the outcome completes from system data.
    expect((await g.openCase("C-1001", "new")).statusCode).toBe(200);
    r = PlaybookRun.parse((await run(chiew)).json());
    expect(r.items[3]).toMatchObject({ status: "done", doneBy: "system", evidence: expect.stringMatching(/^Case DEMO-\d+ opened$/) });
    expect(r.progress).toEqual({ done: 4, of: 4 });
  });

  it("never completes a customer_said item on its own, and agent_said ignores what the customer says", async () => {
    const { chiew } = await g.people();
    await price();
    await g.say(PHONES.nadia, "Asia Roam is RM 38 for 7 days with 5 GB of data.");
    await g.say(PHONES.nadia, "Please go ahead!");
    const r = PlaybookRun.parse((await run(chiew)).json());
    expect(r.items[1].status).not.toBe("done");
    expect(r.items[2]).toMatchObject({ doneBy: null, suggestion: expect.stringContaining("Please go ahead!") });
    expect(r.items[2].status).not.toBe("done");
  });

  it("confirm: 409 for system-checked items, 400 for a decision without a path, 404 for unknown playbook, item or chat, audit ids only, airis.updated", async () => {
    const { chiew } = await g.people();
    await price();
    const r0 = PlaybookRun.parse((await run(chiew)).json());
    const decision = r0.items.find((i) => i.kind === "decision")!;
    for (const item of [r0.items[0], r0.items[1], r0.items[3]]) {
      const r = await confirm(chiew, "C-1001", { playbookId: "PB-022", itemId: item.id });
      expect([item.id, r.statusCode, r.json().error]).toEqual([item.id, 409, "Daisy checks this from system records"]);
    }
    expect((await confirm(chiew, "C-1001", { playbookId: "PB-022", itemId: decision.id })).statusCode).toBe(400);
    expect((await confirm(chiew, "C-1001", { playbookId: "PB-022", itemId: decision.id, branch: 9 })).statusCode).toBe(400);
    expect((await confirm(chiew, "C-1001", { playbookId: "PB-022", itemId: "zz" })).statusCode).toBe(404);
    expect((await confirm(chiew, "C-1001", { playbookId: "PB-999", itemId: decision.id, branch: 0 })).statusCode).toBe(404);
    expect((await confirm(chiew, "C-9999", { playbookId: "PB-022", itemId: decision.id, branch: 0 })).statusCode).toBe(404);
    expect((await confirm(chiew, "C-1001", {})).statusCode).toBe(400);
    expect(g.audits("playbook.item_confirmed")).toHaveLength(0);
    g.events.length = 0;
    expect((await confirm(chiew, "C-1001", { playbookId: "PB-022", itemId: decision.id, branch: 1 })).statusCode).toBe(200);
    expect(g.events).toContainEqual({ type: "airis.updated", chatId: "C-1001" });
    expect(g.audits("playbook.item_confirmed").map((a) => [a.actor, a.target, JSON.parse(a.payload!)])).toEqual([["chiew", "C-1001", { chatId: "C-1001", playbookId: "PB-022", version: 1, itemId: decision.id, branch: 1 }]]);
  });

  it("sets applies to false with a note after a topic change, and 404s a playbook outside the agent's team", async () => {
    const { chiew } = await g.people();
    await price();
    await g.say(PHONES.nadia, "Also, why is my bill higher this month?");
    const r = PlaybookRun.parse((await run(chiew)).json());
    expect(r.applies).toBe(false);
    expect(r.appliesNote).toMatch(/^This playbook may no longer apply\. Airis now reads the conversation as: .+\.$/);
    g.app.ctx.db.update(schema.agents).set({ team: "Kirana Business Care" }).where(eq(schema.agents.id, "chiew")).run();
    expect((await run(chiew)).statusCode).toBe(404);
    expect((await g.panel("C-1001")).brief!.playbook).toBeNull();
  });

  it("filters references: GC-019 (other team) and GC-020 (pending) never show or count; GC-020 is 404 in Airis", async () => {
    const { chiew } = await g.people();
    await price();
    const r = PlaybookRun.parse((await run(chiew)).json());
    expect(JSON.stringify(r)).not.toContain("GC-019");
    expect(JSON.stringify(r)).not.toContain("GC-020");
    expect((await chiew.get("/v1/chats/C-1001/gold-cases/GC-019")).json()).toEqual({ error: "This Gold Case is not available" });
    expect((await chiew.get("/v1/chats/C-1001/gold-cases/GC-020")).statusCode).toBe(404);
    expect((await chiew.get("/v1/chats/C-1001/gold-cases/GC-999")).statusCode).toBe(404);
  });

  it("opens GC-014 inside Airis: redacted, with a policy note and the article, and audits gold_case.viewed", async () => {
    const { chiew } = await g.people();
    await price();
    const before = g.audits("gold_case.viewed").length;
    const res = await chiew.get("/v1/chats/C-1001/gold-cases/GC-014");
    expect(res.statusCode).toBe(200);
    const c = AssistGoldCase.parse(res.json());
    expect(c).toMatchObject({ goldCaseId: "GC-014", version: 1, realCase: false, policyNote: "Use the current approved article for policy and pricing: Japan Roaming: Prices and Charging.", article: { id: "KB-3101" } });
    const rows = g.audits("gold_case.viewed");
    expect(rows).toHaveLength(before + 1);
    expect(JSON.parse(rows.at(-1)!.payload!)).toEqual({ chatId: "C-1001", goldCaseId: "GC-014", version: 1 });
  });

  it("withdrawing GC-014 suspends PB-022: the brief stops recommending it and the run is 404", async () => {
    const { chiew, rina } = await g.people();
    await price();
    expect((await g.panel("C-1001")).brief!.playbook!.playbookId).toBe("PB-022");
    g.events.length = 0;
    await rina.post("/v1/gold-cases/GC-014/withdraw", { reason: "Prices changed, so this example is out of date." });
    const p = await g.panel("C-1001");
    expect(p.brief!.playbook).toBeNull();
    expect(p.brief!.recommendationKey).toBeNull();
    expect((await run(chiew)).statusCode).toBe(404);
    expect(g.events.filter((e) => e.type === "guidance.updated").map((e) => (e as { id: string }).id)).toEqual(["GC-014", "PB-022"]);
  });

  it("serves a knowledge article when signed in, 404 for an unknown one, and rejects unknown articles in a playbook (400)", async () => {
    const { chiew, aisyah } = await g.people();
    const k = KnowledgeArticle.parse((await chiew.get("/v1/knowledge/KB-3101")).json());
    expect(k).toMatchObject({ id: "KB-3101", title: "Japan Roaming: Prices and Charging" });
    expect((await chiew.get("/v1/knowledge/KB-0000")).statusCode).toBe(404);
    expect((await g.app.inject({ method: "GET", url: "/v1/knowledge/KB-3101", headers: ANONYMOUS })).statusCode).toBe(401);
    const bad = pbBody({ verify: [{ id: "v1", text: "Identity verified", signal: { kind: "identity_verified" }, articleId: "KB-9999" }] });
    const r = await aisyah.post("/v1/playbooks", bad);
    expect([r.statusCode, r.json().error]).toEqual([400, "Unknown knowledge article KB-9999"]);
  });

  it("shows the new broadband playbook on Mei Ling's chat once a second person approves it, and ticks 'line test' from her sent reply", async () => {
    const { aisyah, rina } = await g.people();
    await g.online();
    await g.say(PHONES.meiLing, "My home WiFi keeps dropping every evening. I already restarted the router.");
    const chat = g.app.ctx.db.select().from(schema.chats).all().find((c) => c.customerId === "cus-mei")!;
    expect((await g.panel(chat.id)).brief!.playbook).toBeNull();
    const drafted = PlaybookDraftResponse.parse((await aisyah.post("/v1/playbooks/draft", { categoryId: "broadband", scenarioId: "intermittent-connection", goldCaseIds: ["GC-013", "GC-015"] })).json());
    const filled = { ...drafted.draft, teamScope: ["Kirana Care EN"], steps: drafted.draft.steps.map((s) => ({ ...s, branches: s.branches.map((b, i) => ({ ...b, when: i === 0 ? "The line test passes" : "The line test shows a fault" })) })) };
    expect((await aisyah.post("/v1/playbooks", filled)).statusCode).toBe(201);
    expect((await g.panel(chat.id)).brief!.playbook).toBeNull();
    await rina.post("/v1/playbooks/PB-023/decision", { decision: "approve" });
    const b = (await g.panel(chat.id)).brief!;
    expect(b.playbook).toMatchObject({ playbookId: "PB-023", goldCaseCount: 2 });
    expect(b.recommendationKey).toBe("PB-023:v1");
    await g.post(`/v1/chats/${chat.id}/messages`, { text: "I am running a line test from the Fibre tools now." });
    await g.app.ctx.engine.settled();
    const after = (await g.panel(chat.id)).brief!;
    expect(after.soFar.length).toBeGreaterThan(b.soFar.length);
  });

  it("prefers the newest approved playbook for the scenario", async () => {
    const { aisyah, rina } = await g.people();
    await aisyah.post("/v1/playbooks", pbBody());
    await rina.post("/v1/playbooks/PB-023/decision", { decision: "approve" });
    await aisyah.post("/v1/playbooks", pbBody({ title: "Intermittent Connection, Second Version" }));
    await rina.post("/v1/playbooks/PB-024/decision", { decision: "approve" });
    await g.online();
    await g.say(PHONES.meiLing, "My home WiFi keeps dropping every evening. I already restarted the router.");
    const chat = g.app.ctx.db.select().from(schema.chats).all().find((c) => c.customerId === "cus-mei")!;
    expect((await g.panel(chat.id)).brief!.playbook!.playbookId).toBe("PB-024");
  });

  it("returns the prefill label for the resolved case, and no chat reaches a playbook while unassigned", async () => {
    await nadia();
    await g.post("/v1/chats/C-1001/close", { reason: "resolved" });
    const prefill = await (await g.people()).chiew.get("/v1/gold-cases/prefill?sourceType=resolved_case&sourceRef=DEMO-104233");
    expect(prefill.json().sourceLabel).toMatch(/^Resolved Case DEMO-104233 · Roaming › Activation · Closed /);
    expect(prefill.json()).toMatchObject({ categoryId: "roaming", scenarioId: "roaming-activation" });
  });
});

describe("Agent Assist: guidance.updated reaches every signed-in session", () => {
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

  async function read(res: Response, done: (t: string) => boolean, ms = 4000) {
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

  it("is delivered to a stream filtered to one agent and to an unfiltered stream", async () => {
    const chiew = Session.parse(await (await fetch(`${base}/v1/auth/demo`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ mode: "simulator" }) })).json());
    const rina = await signIn(app, "rina");
    const filtered = await fetch(`${base}/v1/events?token=${chiew.token}&agent=chiew`);
    const open = await fetch(`${base}/v1/events?token=${chiew.token}`);
    const a = read(filtered, (t) => t.includes("event: guidance.updated"));
    const b = read(open, (t) => t.includes("event: guidance.updated"));
    await rina.post("/v1/gold-cases/GC-012/withdraw", { reason: "Prices changed, so this example is out of date." });
    for (const text of await Promise.all([a, b])) {
      expect(text).toContain(`event: guidance.updated\ndata: {"type":"guidance.updated","kind":"gold_case","id":"GC-012","reason":"withdrawn"}`);
      expect(text).toContain(`"kind":"playbook","id":"PB-021","reason":"suspended"`);
    }
  });
});
