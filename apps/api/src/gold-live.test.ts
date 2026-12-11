import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { AgentBrief, AssistGoldCase, CloseChatResponse, GoldCaseDetail, GoldCaseList, GoldQueue, GoldSourceList, GoldTaxonomy, GoldWorldInfo, GoldWriteResponse, LiveNextResponse, PlaybookDetail, PlaybookList, PlaybookRun, Session } from "@dairis/contracts";
import { schema } from "@dairis/db";
import { hashPassword } from "./auth/livePassword.js";
import { buildApp, type App } from "./app.js";
import type { AppEnv } from "./context.js";
import { freshDb, PHONES, waPayload } from "./testing.js";

/**
 * Gold Cases in Live (docs/live-ewallet.md, section Gold Cases): every Gold Case, playbook, queue item, lookup and Agent Brief source serves the
 * session's world. Live shows Sutera Pay's own seed and closed Live chats; the Simulator never sees them, and Live never sees the Simulator's.
 */

const USER = "demo-owner";
const PASSWORD = "throwaway-test-password-gold";

const ENV: AppEnv = {
  AI_PROVIDER: "mock",
  HEARTBEAT_MS: 15000,
  AIRIS_AUTO_DELAY_MS: 30000,
  CHAT_REMINDERS: "off",
  SEND_PAUSE: "off",
  NEXT_STEP_CHECK: "off",
  REPLY_CONSOLIDATION: "off",
  SMTP_HOST: "",
  MAILPIT_API: "http://127.0.0.1:1",
  LIVE_PRODUCTION_ENABLED: "true",
  LIVE_USERNAME: USER,
  LIVE_PASSWORD_HASH: hashPassword(PASSWORD),
  LIVE_ARRIVAL_MIN_SECONDS: "0",
  LIVE_ARRIVAL_MAX_SECONDS: "0",
};

beforeAll(() => { freshDb(); }, 120_000);

let app: App;
afterEach(async () => {
  await app?.close();
});

async function boot(env: AppEnv = {}): Promise<App> {
  const { sqlite, db } = freshDb();
  app = await buildApp({ db, sqlite, env: { ...ENV, ...env } });
  return app;
}

const post = (url: string, payload: unknown, token?: string) => app.inject({ method: "POST", url, payload: payload as object, headers: token ? { authorization: `Bearer ${token}` } : {} });
const get = (url: string, token?: string) => app.inject({ method: "GET", url, headers: token ? { authorization: `Bearer ${token}` } : {} });
const audits = (action: string, target?: string) => app.ctx.db.select().from(schema.auditEvents).where(target ? and(eq(schema.auditEvents.action, action), eq(schema.auditEvents.target, target)) : eq(schema.auditEvents.action, action)).all();

const liveToken = async () => Session.parse((await post("/v1/auth/live", { username: USER, password: PASSWORD })).json()).token;
const simToken = async (agentId = "chiew") => Session.parse((await post("/v1/auth/demo", { mode: "simulator", agentId })).json()).token;
/** A Live session as another demo person (Switch Demo User inside Live). */
async function liveAs(agentId: string): Promise<string> {
  const r = await post("/v1/auth/live/switch", { agentId }, await liveToken());
  expect(r.statusCode).toBe(200);
  const s = Session.parse(r.json());
  expect(s).toMatchObject({ agentId, world: "ewallet", mode: "production", team: "Sutera Pay Care" });
  return s.token;
}

/** One Live customer of the given persona arrives and is assigned to Chiew. */
async function liveChat(live: string) {
  expect((await post("/v1/agents/chiew/status", { status: "available" }, live)).statusCode).toBe(200);
  const a = LiveNextResponse.parse(await app.ctx.live.next());
  await post("/v1/channels/whatsapp/webhook", waPayload(a.from, a.opener));
  return a;
}

const authored = (o: Record<string, unknown> = {}) => ({
  sourceType: "authored_example",
  sourceRef: null,
  categoryId: "sp-wallet",
  scenarioId: "sp-wallet-limit",
  title: "Raise the Wallet Limit: Verify the Wallet First",
  recommendedHandling: "Explain the Basic and Verified limits.\nGuide the customer through MyKad eKYC in the app.",
  appliesWhen: "A customer on a Basic wallet needs a higher limit.",
  exampleContent: "Customer: I need to pay rent.\nAgent: A Verified wallet has a limit of RM 5,000. You can verify in the app with your MyKad and a selfie.",
  exampleFileName: null,
  highlights: [],
  reviewerNotes: null,
  teamScope: ["Sutera Pay Care"],
  identifiersRemoved: true,
  ...o,
});

describe("Gold Cases in Live: the Sutera Pay seed", () => {
  it("shows Sutera Pay's Gold Cases, playbooks, taxonomy, team and captions in Live, and the Simulator's in the Simulator", async () => {
    await boot();
    const live = await liveToken();
    const sim = await simToken();

    const lList = GoldCaseList.parse((await get("/v1/gold-cases", live)).json());
    expect(lList.items.map((g) => g.id).sort()).toEqual(["GC-SP-001", "GC-SP-002", "GC-SP-003", "GC-SP-004"]);
    expect(lList.items[0]).toMatchObject({ id: "GC-SP-004", status: "pending_review", categoryLabel: "Payments and Transfers", scenarioLabel: "Pending DuitNow Transfer" });
    const sList = GoldCaseList.parse((await get("/v1/gold-cases", sim)).json());
    expect(sList.items.map((g) => g.id).sort()).toEqual(["GC-011", "GC-012", "GC-013", "GC-014", "GC-015", "GC-016", "GC-017", "GC-018", "GC-019", "GC-020"]);

    expect(PlaybookList.parse((await get("/v1/playbooks", live)).json()).items.map((p) => p.id)).toEqual(["PB-SP-002", "PB-SP-001"]);
    expect(PlaybookList.parse((await get("/v1/playbooks", sim)).json()).items.every((p) => !p.id.startsWith("PB-SP-"))).toBe(true);

    const lTax = GoldTaxonomy.parse((await get("/v1/gold-cases/taxonomy", live)).json());
    expect(lTax.teams).toEqual(["Sutera Pay Care"]);
    expect(lTax.categories.map((c) => c.label)).toEqual(["Payments and Transfers", "Fees and Waivers", "Scams and Security", "Wallet and Device"]);
    const sTax = GoldTaxonomy.parse((await get("/v1/gold-cases/taxonomy", sim)).json());
    expect(sTax.teams).toEqual(app.ctx.scenarios.gold.teams);
    expect(sTax.categories.map((c) => c.id)).toEqual(app.ctx.scenarios.gold.taxonomy.map((c) => c.id));

    expect(GoldWorldInfo.parse((await get("/v1/gold-cases/world", live)).json())).toEqual({ world: "ewallet", brand: "Sutera Pay", caption: "Sutera Pay Care · Fictional, for the demo", policyCaption: "Sutera Pay policy · Fictional, for the demo" });
    expect(GoldWorldInfo.parse((await get("/v1/gold-cases/world", sim)).json())).toEqual({ world: "telco", brand: null, caption: null, policyCaption: null });

    // The Live queue holds only Sutera Pay's pending case, assigned to Aisyah.
    const lq = GoldQueue.parse((await get("/v1/gold-cases/queue", live)).json());
    expect(lq.items.map((i) => [i.id, i.assignedReviewer])).toEqual([["GC-SP-004", "Aisyah R."]]);
    expect(GoldQueue.parse((await get("/v1/gold-cases/queue", sim)).json()).items.some((i) => i.id.includes("-SP-"))).toBe(false);

    // A playbook's detail links its own Live Gold Cases and cites Sutera Pay articles.
    const pb = PlaybookDetail.parse((await get("/v1/playbooks/PB-SP-001", live)).json());
    expect(pb.linkedGoldCases.map((g) => [g.id, g.status])).toEqual([["GC-SP-001", "approved"], ["GC-SP-002", "approved"]]);
    expect(pb.live!.content.steps.flatMap((s) => (s.articleId ? [s.articleId] : []))).toEqual(["KB-SP-07", "KB-SP-07"]);
    expect(GoldCaseDetail.parse((await get("/v1/gold-cases/GC-SP-002", live)).json()).sameCategory.map((c) => c.id)).toEqual(["GC-SP-001"]);
  });

  it("people in Live are in the Live team", async () => {
    await boot();
    const users = (await get("/v1/auth/demo-users", await liveToken())).json() as { users: Array<{ id: string; team: string }> };
    expect(users.users.map((u) => [u.id, u.team])).toEqual([["chiew", "Sutera Pay Care"], ["aisyah", "Sutera Pay Care"], ["rina", "Sutera Pay Care"]]);
    const sim = (await get("/v1/auth/demo-users")).json() as { users: Array<{ team: string }> };
    expect(sim.users.every((u) => u.team === "Kirana Care EN")).toBe(true);
  });
});

describe("Gold Cases in Live: world isolation both ways", () => {
  it("is 404 for the other world's Gold Cases and playbooks, on every read and write", async () => {
    await boot();
    const live = await liveAs("aisyah");
    const sim = await simToken("aisyah");
    for (const [token, gc, pb] of [[live, "GC-011", "PB-021"], [sim, "GC-SP-001", "PB-SP-001"]] as const) {
      expect((await get(`/v1/gold-cases/${gc}`, token)).statusCode).toBe(404);
      expect((await get(`/v1/playbooks/${pb}`, token)).statusCode).toBe(404);
      expect((await post(`/v1/gold-cases/${gc}/decision`, { decision: "approve" }, token)).statusCode).toBe(404);
      expect((await post(`/v1/gold-cases/${gc}/withdraw`, { reason: "Not right for this team any more" }, token)).statusCode).toBe(404);
      expect((await post(`/v1/gold-cases/${gc}/revisions`, {}, token)).statusCode).toBe(404);
      expect((await post(`/v1/playbooks/${pb}/withdraw`, { reason: "Not right for this team any more" }, token)).statusCode).toBe(404);
      expect((await post(`/v1/playbooks/${pb}/stp`, { stepId: "s1", candidate: true, note: null }, token)).statusCode).toBe(404);
    }
    // Nothing changed in either world.
    expect(audits("gold_case.withdrawn").map((a) => a.target).filter((t) => t !== "GC-018")).toEqual([]);
  });

  it("will not link, draft from or cite the other world's Gold Cases, categories, teams or articles", async () => {
    await boot();
    const live = await liveAs("aisyah");
    expect((await post("/v1/playbooks/draft", { categoryId: "sp-fees", scenarioId: "sp-fee-waiver", goldCaseIds: ["GC-011"] }, live)).statusCode).toBe(404);
    expect((await post("/v1/playbooks/draft", { categoryId: "roaming", scenarioId: "roaming-activation", goldCaseIds: ["GC-SP-001"] }, live)).statusCode).toBe(400);
    expect((await post("/v1/gold-cases", authored({ teamScope: ["Kirana Care EN"] }), live)).statusCode).toBe(400);
    expect((await post("/v1/gold-cases", authored({ categoryId: "roaming", scenarioId: "roaming-activation" }), live)).statusCode).toBe(400);

    const drafted = (await post("/v1/playbooks/draft", { categoryId: "sp-fees", scenarioId: "sp-fee-waiver", goldCaseIds: ["GC-SP-001", "GC-SP-002"] }, live)).json();
    expect(drafted.draft.verify[0].text).toBe(app.ctx.scenarios.liveGold.playbookDraftDefaults.verifyIdentity);
    expect(drafted.draft.escalateWhen).toBe(app.ctx.scenarios.liveGold.playbookDraftDefaults.escalateWhen);
    const content = { ...drafted.draft, title: "Fee Waiver Check", teamScope: ["Sutera Pay Care"], steps: drafted.draft.steps.map((s: { articleId: string | null }) => ({ ...s, articleId: "KB-3101" })) };
    const bad = await post("/v1/playbooks", content, live);
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toBe("Unknown knowledge article KB-3101");
    const ok = await post("/v1/playbooks", { ...content, steps: drafted.draft.steps.map((s: object) => ({ ...s, articleId: "KB-SP-07" })) }, live);
    expect(ok.statusCode).toBe(201);
    expect(GoldWriteResponse.parse(ok.json())).toMatchObject({ id: "PB-SP-003", assignedReviewer: "Rina K." });
    expect(JSON.parse(audits("playbook.submitted", "PB-SP-003")[0].payload!)).toMatchObject({ world: "ewallet" });
  });
});

describe("Gold Cases in Live: submit and review", () => {
  it("numbers Live submissions after the Live seed, routes them to a second person and audits submit and approve; the Simulator keeps GC-021", async () => {
    await boot();
    const chiew = await liveToken();
    const r = await post("/v1/gold-cases", authored(), chiew);
    expect(r.statusCode).toBe(201);
    const w = GoldWriteResponse.parse(r.json());
    expect(w).toMatchObject({ id: "GC-SP-005", status: "pending_review", assignedReviewer: "Aisyah R." });
    expect(JSON.parse(audits("gold_case.submitted", "GC-SP-005")[0].payload!)).toMatchObject({ world: "ewallet", sourceType: "authored_example", assignedReviewer: "aisyah" });
    expect(app.ctx.db.select().from(schema.goldCases).where(eq(schema.goldCases.id, "GC-SP-005")).get()!.world).toBe("ewallet");

    // Chiew cannot review; Aisyah, switched to inside Live, approves it.
    expect((await post("/v1/gold-cases/GC-SP-005/decision", { decision: "approve" }, chiew)).statusCode).toBe(403);
    const aisyah = await liveAs("aisyah");
    expect(audits("auth.live_switched").map((a) => a.target)).toEqual(["aisyah"]);
    const queue = GoldQueue.parse((await get("/v1/gold-cases/queue", aisyah)).json());
    expect(queue.items.filter((i) => i.assignedToMe).map((i) => i.id)).toEqual(["GC-SP-004", "GC-SP-005"]);
    const ok = await post("/v1/gold-cases/GC-SP-005/decision", { decision: "approve", note: "Matches the wallet tiers article." }, aisyah);
    expect(ok.statusCode).toBe(200);
    expect(JSON.parse(audits("gold_case.approved", "GC-SP-005")[0].payload!)).toMatchObject({ version: 1, world: "ewallet" });
    // Return also audits, with the Live world.
    expect((await post("/v1/gold-cases/GC-SP-004/decision", { decision: "return", reason: "Add the 1 working day promise wording check." }, aisyah)).statusCode).toBe(200);
    expect(JSON.parse(audits("gold_case.returned", "GC-SP-004")[0].payload!)).toMatchObject({ world: "ewallet" });
    const detail = GoldCaseDetail.parse((await get("/v1/gold-cases/GC-SP-005", chiew)).json());
    expect(detail).toMatchObject({ status: "approved", approvedBy: "Aisyah R.", teamScope: ["Sutera Pay Care"] });
    expect(detail.history.map((h) => h.action)).toEqual(["gold_case.submitted", "gold_case.approved"]);

    // The Simulator's next id is unchanged by the Live items, and its audit payloads carry no world.
    const simChiew = await simToken();
    const s = await post("/v1/gold-cases", { ...authored(), categoryId: "plans", scenarioId: "plan-information", title: "Plan Questions: Compare Two Plans", teamScope: ["Kirana Care EN"] }, simChiew);
    expect(s.statusCode).toBe(201);
    expect(s.json().id).toBe("GC-021");
    expect(JSON.parse(audits("gold_case.submitted", "GC-021")[0].payload!)).not.toHaveProperty("world");
    expect(GoldCaseList.parse((await get("/v1/gold-cases", chiew)).json()).items.some((g) => g.id === "GC-021")).toBe(false);
  });

  it("withdrawing a Live Gold Case suspends only the Live playbook that cites it", async () => {
    await boot();
    const aisyah = await liveAs("aisyah");
    expect((await post("/v1/gold-cases/GC-SP-002/withdraw", { reason: "The supervisor route is changing next month." }, aisyah)).statusCode).toBe(200);
    expect(audits("playbook.suspended").map((a) => a.target)).toEqual(["PB-SP-001"]);
    const pb = PlaybookDetail.parse((await get("/v1/playbooks/PB-SP-001", aisyah)).json());
    expect(pb.suspendedReason).toBe("Linked Gold Case GC-SP-002 was withdrawn");
    expect(PlaybookDetail.parse((await get("/v1/playbooks/PB-021", await simToken())).json()).suspended).toBe(false);
  });

  it("Switch Demo User in Live needs a Live session", async () => {
    await boot();
    expect((await post("/v1/auth/live/switch", { agentId: "aisyah" })).statusCode).toBe(401);
    expect((await post("/v1/auth/live/switch", { agentId: "aisyah" }, await simToken())).statusCode).toBe(401);
    expect((await post("/v1/auth/live/switch", { agentId: "nobody" }, await liveToken())).statusCode).toBe(404);
  });
});

describe("Gold Cases in Live: sources come from closed Live chats", () => {
  it("lists a resolved Live chat's case and the seeded Live cases in Live only, prefilled with its Sutera Pay scenario", async () => {
    await boot({ LIVE_PERSONA_ORDER: "waiver_paylater" });
    const live = await liveToken();
    const a = await liveChat(live);
    const closed = CloseChatResponse.parse((await post(`/v1/chats/${a.chatId}/close`, { reason: "resolved" }, live)).json());
    const ticket = closed.ticketId!;
    expect(ticket).toMatch(/^DEMO-\d+$/);

    const lSources = GoldSourceList.parse((await get("/v1/gold-cases/sources?sourceType=resolved_case", live)).json());
    expect(lSources.sources.map((s) => s.ref)).toEqual([ticket, "DEMO-100412", "DEMO-100437"]);
    expect(lSources.sources[0]).toMatchObject({ categoryId: "sp-fees", scenarioId: "sp-fee-waiver", label: `${ticket} · Fees and Waivers › Fee Waiver Request` });
    expect(GoldSourceList.parse((await get("/v1/gold-cases/sources?sourceType=qa_interaction", live)).json()).sources).toEqual([]);
    const pre = (await get(`/v1/gold-cases/prefill?sourceType=resolved_case&sourceRef=${ticket}`, live)).json();
    expect(pre).toMatchObject({ categoryId: "sp-fees", scenarioId: "sp-fee-waiver" });
    expect(pre.sourceLabel).toMatch(new RegExp(`^Resolved Case ${ticket} · Fees and Waivers › Fee Waiver Request · Closed `));

    // The Simulator never offers a Live case, and Live never offers a Simulator one or its QA reviewed call.
    const sim = await simToken();
    const sSources = GoldSourceList.parse((await get("/v1/gold-cases/sources?sourceType=resolved_case", sim)).json());
    expect(sSources.sources.some((s) => s.ref === ticket || s.ref === "DEMO-100412")).toBe(false);
    expect(sSources.sources.some((s) => s.ref === "DEMO-102977")).toBe(true);
    expect((await get(`/v1/gold-cases/prefill?sourceType=resolved_case&sourceRef=${ticket}`, sim)).statusCode).toBe(404);
    expect((await get("/v1/gold-cases/prefill?sourceType=resolved_case&sourceRef=DEMO-102977", live)).statusCode).toBe(404);
    expect((await get("/v1/gold-cases/prefill?sourceType=qa_interaction&sourceRef=EV-88067", live)).statusCode).toBe(404);

    // Nominating the closed Live chat: GC-SP-005, audited.
    const r = await post("/v1/gold-cases", authored({ sourceType: "resolved_case", sourceRef: ticket, categoryId: "sp-fees", scenarioId: "sp-fee-waiver", title: "Travelling Customer: First Late Fee Waived", exampleContent: null }), live);
    expect(r.statusCode).toBe(201);
    expect(r.json().id).toBe("GC-SP-005");
    expect(JSON.parse(audits("gold_case.submitted", "GC-SP-005")[0].payload!)).toMatchObject({ sourceRef: ticket, world: "ewallet" });
  });
});

describe("Gold Cases in Live: Agent Assist", () => {
  it("recommends Sutera Pay's playbook in a Live chat, opens its references, and refuses the Simulator's", async () => {
    await boot({ LIVE_PERSONA_ORDER: "waiver_paylater" });
    const live = await liveToken();
    const a = await liveChat(live);
    const brief = AgentBrief.parse((await get(`/v1/chats/${a.chatId}/airis`, live)).json().brief);
    expect(brief.playbook).toMatchObject({ playbookId: "PB-SP-001", title: "Fee Waiver Request", goldCaseCount: 2 });
    expect(brief.classification).toMatchObject({ categoryId: "sp-fees", scenarioId: "sp-fee-waiver", label: "Fee waiver request" });
    expect(brief.recommendationKey).toBe("PB-SP-001:v1");
    expect(brief.article?.id).toMatch(/^KB-SP-\d\d$/);

    const run = PlaybookRun.parse((await get(`/v1/chats/${a.chatId}/playbooks/PB-SP-001`, live)).json());
    expect(run).toMatchObject({ applies: true, categoryLabel: "Fees and Waivers", notice: "Never promise a waiver before checking eligibility." });
    expect(run.items.find((i) => i.id === "s1")?.article).toMatchObject({ id: "KB-SP-07", title: "Fee Waivers" });
    expect(run.references.map((r) => r.goldCaseId)).toEqual(["GC-SP-001", "GC-SP-002"]);
    const gc = AssistGoldCase.parse((await get(`/v1/chats/${a.chatId}/gold-cases/GC-SP-001`, live)).json());
    expect(gc.policyNote).toBe("Use the current approved article for policy and pricing: Fee Waivers.");
    expect(JSON.parse(audits("gold_case.viewed", "GC-SP-001")[0].payload!)).toMatchObject({ chatId: a.chatId, world: "ewallet" });

    // The Simulator's playbook and Gold Case are not available in a Live chat.
    expect((await get(`/v1/chats/${a.chatId}/playbooks/PB-021`, live)).statusCode).toBe(404);
    expect((await get(`/v1/chats/${a.chatId}/gold-cases/GC-011`, live)).statusCode).toBe(404);
  });

  it("a Simulator chat never opens a Live playbook or Gold Case", async () => {
    await boot();
    const sim = await simToken();
    await post("/v1/agents/chiew/status", { status: "available" }, sim);
    const r = await post("/v1/channels/whatsapp/webhook", waPayload(PHONES.nadia, "Hi, I am travelling soon and need roaming."));
    const chatId = r.json().results[0].chatId as string;
    const brief = AgentBrief.parse((await get(`/v1/chats/${chatId}/airis`, sim)).json().brief);
    expect(brief.playbook?.playbookId).toBe("PB-021");
    expect((await get(`/v1/chats/${chatId}/playbooks/PB-SP-001`, sim)).statusCode).toBe(404);
    expect((await get(`/v1/chats/${chatId}/gold-cases/GC-SP-001`, sim)).statusCode).toBe(404);
  });
});
