import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { AdviseDraftResponse, ChatDetail, CheckDraftResponse, DisplaySettings, NextStepDetails, SendMessageResponse } from "@dairis/contracts";
import { loadScenarios, nextStepMissing } from "@dairis/scenarios";
import { schema } from "@dairis/db";
import { bearerFor, makeTestApp, PHONES, waPayload } from "./testing.js";
import { patchState } from "./airis/state.js";
import { nextStepDefault } from "./airis/nextStep.js";
import type { AppEnv } from "./context.js";
import type { App } from "./app.js";

/** No Next Step (docs/next-step-audit-trail.md section 1). NEXT_STEP_CHECK is on here; it is off by default in makeTestApp. */
const MEI = "C-1002";
const S = loadScenarios();
const NS = S.chats.find((c) => c.id === "mei-ling-wifi")!.steps[2].nextStep!;
const FIRST = "You won’t need to repeat anything, Mei Ling. I have your chat, your email and the earlier ticket. I’m running a line check now.";
const COMPLETE = `${NS.demoDraft} ${NS.verified.insert}`;

let app: App;
let n = 0;
const post = (url: string, payload?: unknown) => app.inject({ method: "POST", url, payload: payload as object });
const say = async (phone: string, text: string) => {
  await post("/v1/channels/whatsapp/webhook", waPayload(phone, text, `ns-${++n}`));
  await app.ctx.engine.settled();
};
const audits = (a: string) => app.ctx.db.select().from(schema.auditEvents).all().filter((x) => x.action === a);
const usage = () => app.ctx.db.select().from(schema.aiUsage).all().length;
const agentMsgs = () => app.ctx.db.select().from(schema.messages).where(eq(schema.messages.chatId, MEI)).all().filter((m) => m.sender === "agent");
const send = async (text: string, extra: object = {}) => SendMessageResponse.parse((await post(`/v1/chats/${MEI}/messages`, { text, ...extra })).json());

/** Mei Ling at step 2: her first reply is sent and she has answered. */
async function atStep2(env: AppEnv = { NEXT_STEP_CHECK: "on" }) {
  app = await makeTestApp({ AIRIS_AUTO_DELAY_MS: 0, ...env });
  await post("/v1/agents/chiew/status", { status: "available" });
  await say(PHONES.meiLing, "My home WiFi keeps dropping every evening. I already restarted the router.");
  await say(PHONES.meiLing, "Yes, still here.");
  expect((await post(`/v1/chats/${MEI}/messages`, { text: FIRST })).statusCode).toBe(200);
  await app.ctx.engine.settled();
  await say(PHONES.meiLing, "OK. It happens around 8 pm every night.");
}
afterEach(async () => { await app?.close(); app = undefined as unknown as App; });

describe("the rule", () => {
  it("needs every group to match at least one term, case-blind, as whole words", () => {
    expect(nextStepMissing(NS.demoDraft, NS)).toBe(true);
    expect(nextStepMissing("A TECHNICIAN will come tomorrow.", NS)).toBe(false);
    expect(nextStepMissing("An engineer is booked for 10 AM.", NS)).toBe(false);
    expect(nextStepMissing("Juruteknik datang esok.", NS)).toBe(false);
    expect(nextStepMissing("A technician will come.", NS)).toBe(true);
    expect(nextStepMissing("Technicians come tomorrow.", NS)).toBe(true);
    expect(nextStepMissing("A technician comes on the 10 amazing day.", NS)).toBe(true);
  });
});

describe("send", () => {
  beforeEach(() => atStep2());

  it("stops the demo draft: no message, no step change, no ai_usage row, audit chat.next_step_flagged", async () => {
    const before = { usage: usage(), msgs: agentMsgs().length, step: app.ctx.db.select().from(schema.chats).where(eq(schema.chats.id, MEI)).get()!.step };
    const r = await send(NS.demoDraft);
    expect(r.message).toBeNull();
    expect(r.check).toEqual({ result: "passed" });
    expect(r.nextStep).toMatchObject({ title: "No Next Step", rule: { id: "next_step", version: 1, label: "Next Step Rule" }, canFindDetails: true, caption: "Next Step Rule v1 · Rules only, no AI cost" });
    expect(r.nextStep!.text).toBe("Mei Ling won’t know what happens next. Say what will happen and when, using verified details only.");
    expect(usage()).toBe(before.usage);
    expect(agentMsgs()).toHaveLength(before.msgs);
    expect(app.ctx.db.select().from(schema.chats).where(eq(schema.chats.id, MEI)).get()!.step).toBe(before.step);
    const rows = audits("chat.next_step_flagged");
    expect(rows).toHaveLength(1);
    expect(JSON.parse(rows[0].payload!)).toEqual({ rule: "next_step", ruleVersion: 1, length: NS.demoDraft.length, step: 2 });
    expect(rows[0].payload).not.toContain("signal");
  });

  it("sends the demo draft plus the verified insert, and the response carries no flag", async () => {
    const r = await send(COMPLETE);
    expect(r.message?.text).toBe(COMPLETE);
    expect(r.nextStep).toBeNull();
    expect(audits("chat.next_step_flagged")).toHaveLength(0);
    expect(audits("chat.message_sent")).toHaveLength(2);
  });

  it("Send Anyway skips the rule, sends, and audits chat.next_step_overridden before chat.message_sent", async () => {
    const r = await send(NS.demoDraft, { skipNextStep: true });
    expect(r.message?.text).toBe(NS.demoDraft);
    expect(r.nextStep).toBeNull();
    const all = app.ctx.db.select().from(schema.auditEvents).all().map((a) => a.action);
    const over = all.lastIndexOf("chat.next_step_overridden");
    expect(audits("chat.next_step_overridden")).toHaveLength(1);
    expect(JSON.parse(audits("chat.next_step_overridden")[0].payload!)).toMatchObject({ rule: "next_step", ruleVersion: 1, step: 2 });
    expect(over).toBeGreaterThan(-1);
    expect(over).toBeLessThan(all.lastIndexOf("chat.message_sent"));
  });

  it("Send Anyway on a draft that passes writes no override row", async () => {
    await send(COMPLETE, { skipNextStep: true });
    expect(audits("chat.next_step_overridden")).toHaveLength(0);
  });

  it("never flags Use Rewrite", async () => {
    // A rewrite that would be flagged as a typed draft goes out untouched by this rule.
    patchState(app.ctx.db, MEI, { lastBlock: { original: "I guarantee it.", reason: "unconfirmed_promise", rewrite: NS.demoDraft } });
    const r = await send("ignored", { useRewrite: true });
    expect(r.message?.text).toBe(NS.demoDraft);
    expect(r.nextStep).toBeNull();
    expect(audits("chat.next_step_flagged")).toHaveLength(0);
  });

  it("never flags a greeting-only reply or a waiting note", async () => {
    for (const text of ["Hi Mei Ling, thanks for waiting.", "One moment please, I’m checking."]) {
      const r = await send(text);
      expect(r.nextStep, text).toBeNull();
    }
    expect(audits("chat.next_step_flagged")).toHaveLength(0);
  });
});

describe("steps without a nextStep", () => {
  it("are never flagged", async () => {
    app = await makeTestApp({ AIRIS_AUTO_DELAY_MS: 0, NEXT_STEP_CHECK: "on" });
    await post("/v1/agents/chiew/status", { status: "available" });
    await say(PHONES.meiLing, "My home WiFi keeps dropping every evening. I already restarted the router.");
    await say(PHONES.meiLing, "Yes, still here.");
    const r = await send("Thanks for waiting.");
    expect(r.nextStep).toBeNull();
    await say(PHONES.nadia, "I’m going to Tokyo next week, will my data work?");
    expect(ChatDetail.parse((await app.inject(`/v1/chats/C-1001`)).json()).nextStepDemoDraft).toBeNull();
    const d = await post("/v1/chats/C-1001/next-step/details");
    expect(d.statusCode).toBe(404);
    expect(audits("chat.next_step_details_retrieved")).toHaveLength(0);
  });
});

describe("check and advise", () => {
  beforeEach(() => atStep2());

  it("check always returns the flag and notes it in its one audit row", async () => {
    const r = CheckDraftResponse.parse((await post(`/v1/chats/${MEI}/messages/check`, { text: NS.demoDraft })).json());
    expect(r.nextStep?.title).toBe("No Next Step");
    expect(CheckDraftResponse.parse((await post(`/v1/chats/${MEI}/messages/check`, { text: COMPLETE })).json()).nextStep).toBeNull();
    const rows = audits("chat.draft_checked");
    expect(rows).toHaveLength(2);
    expect(JSON.parse(rows[0].payload!).nextStep).toBe(true);
    expect(JSON.parse(rows[1].payload!).nextStep).toBe(false);
    expect(agentMsgs()).toHaveLength(1);
  });

  it("advise returns the flag only from 40 characters, never sends and never calls a model", async () => {
    const before = usage();
    const short = AdviseDraftResponse.parse((await post(`/v1/chats/${MEI}/messages/advise`, { text: "The line check shows it." })).json());
    expect(short.nextStep).toBeNull();
    expect(NS.demoDraft.length).toBeGreaterThanOrEqual(40);
    const long = AdviseDraftResponse.parse((await post(`/v1/chats/${MEI}/messages/advise`, { text: NS.demoDraft })).json());
    expect(long.nextStep?.rule.id).toBe("next_step");
    expect(AdviseDraftResponse.parse((await post(`/v1/chats/${MEI}/messages/advise`, { text: COMPLETE })).json()).nextStep).toBeNull();
    expect(usage()).toBe(before);
    expect(agentMsgs()).toHaveLength(1);
  });

  it("the chat gives the presenter's incomplete reply for the step", async () => {
    expect(ChatDetail.parse((await app.inject(`/v1/chats/${MEI}`)).json()).nextStepDemoDraft).toBe(NS.demoDraft);
  });
});

describe("details", () => {
  beforeEach(() => atStep2());

  it("returns the scenario's values and audits chat.next_step_details_retrieved", async () => {
    const r = await post(`/v1/chats/${MEI}/next-step/details`);
    expect(r.statusCode).toBe(200);
    expect(NextStepDetails.parse(r.json())).toEqual({ label: "Technician Visit", text: "Booked for tomorrow, 10 am to 12 pm", source: "Case DEMO-103655", insert: "I’ve booked a technician for tomorrow, 10 am to 12 pm." });
    const rows = audits("chat.next_step_details_retrieved");
    expect(rows).toHaveLength(1);
    expect(JSON.parse(rows[0].payload!)).toEqual({ source: "Case DEMO-103655", ruleVersion: 1 });
    expect(rows[0].actor).toBe("chiew");
    expect(rows[0].target).toBe(MEI);
  });
});

describe("the setting", () => {
  it("is on by default, and NEXT_STEP_CHECK=off makes the default false", async () => {
    expect(nextStepDefault({})).toBe(true);
    expect(nextStepDefault({ NEXT_STEP_CHECK: "off" })).toBe(false);
    app = await makeTestApp({ NEXT_STEP_CHECK: "" });
    expect(DisplaySettings.parse((await app.inject("/v1/settings")).json()).nextStepCheck).toBe(true);
    await app.close();
    app = await makeTestApp({ NEXT_STEP_CHECK: "off" });
    expect(DisplaySettings.parse((await app.inject("/v1/settings")).json()).nextStepCheck).toBe(false);
  });

  it("is audited settings.updated when changed, and turning it off stops the flag", async () => {
    await atStep2();
    const rina = await bearerFor(app);
    const put = (p: object) => app.inject({ method: "PUT", url: "/v1/settings", payload: p, headers: rina });
    expect(DisplaySettings.parse((await put({ nextStepCheck: false })).json()).nextStepCheck).toBe(false);
    const rows = audits("settings.updated");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ target: "nextStepCheck" });
    expect(JSON.parse(rows[0].payload!)).toEqual({ area: "display", before: { nextStepCheck: true }, after: { nextStepCheck: false } });
    await put({ nextStepCheck: false });
    expect(audits("settings.updated")).toHaveLength(1);
    expect((await send(NS.demoDraft)).message).not.toBeNull();
    expect(ChatDetail.parse((await app.inject(`/v1/chats/${MEI}`)).json()).nextStepDemoDraft).toBeNull();
  });

  it("can be turned on over an off default", async () => {
    await atStep2({ NEXT_STEP_CHECK: "off" });
    expect((await app.inject({ method: "PUT", url: "/v1/settings", payload: { nextStepCheck: true }, headers: await bearerFor(app) })).statusCode).toBe(200);
    expect((await send(NS.demoDraft)).nextStep).not.toBeNull();
  });
});
