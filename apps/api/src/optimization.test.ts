import { afterEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { ReplyConsolidationSettings, SendMessageResponse, WaOverview, WhatsAppRateSettings } from "@dairis/contracts";
import { schema } from "@dairis/db";
import { loadScenarios } from "@dairis/scenarios";
import { CHANNEL_ROUTES } from "../../simulator/src/simulator.js";
import { patchState } from "./airis/state.js";
import { preservedItems } from "./replies/optimize.js";
import { signIn } from "./gold.helpers.js";
import { makeTestApp, PHONES, waPayload, ANONYMOUS } from "./testing.js";
import { bearerFor } from "./testing.js";
import { HttpError, type AppEnv } from "./context.js";
import type { App } from "./app.js";

/** Message optimization, recommend mode (docs/behavioral-intelligence.md 5.7), and the WhatsApp rates behind its savings. */
const ID = "C-1001";
const OPT = loadScenarios().validation.optimization;
const SUGGESTION = "Asia Roam is RM 38 for 7 days with 5 GB of data, so your data will work in Tokyo.";

let app: App;
let n = 0;
afterEach(async () => {
  await app?.close();
  app = undefined as unknown as App;
});

async function boot(env: AppEnv = {}) {
  app = await makeTestApp({ AIRIS_AUTO_DELAY_MS: 0, REPLY_CONSOLIDATION: "on", ...env });
  await app.inject({ method: "POST", url: "/v1/agents/chiew/status", payload: { status: "available" } });
  await app.inject({ method: "POST", url: "/v1/channels/whatsapp/webhook", payload: waPayload(PHONES.nadia, "I’m going to Tokyo next week, will my data work?", `op-${++n}`) });
  await app.ctx.engine.settled();
  // Airis' suggested reply for this chat (the recommendation builds on it).
  patchState(app.ctx.db, ID, { suggestion: SUGGESTION });
}
const send = async (body: Record<string, unknown>, now?: Date, id = ID) => SendMessageResponse.parse(await app.ctx.engine.send(id, body as { text: string }, "chiew", now));
const refused = async (body: Record<string, unknown>) => {
  const err = await app.ctx.engine.send(ID, body as { text: string }, "chiew").then(() => null, (e: unknown) => e as HttpError);
  expect(err?.statusCode).toBe(409);
  return err!;
};
const rows = (id = ID) => app.ctx.db.select().from(schema.replyInterventions).where(eq(schema.replyInterventions.chatId, id)).all();
const audits = (action: string) => app.ctx.db.select().from(schema.auditEvents).all().filter((a) => a.action === action).map((a) => JSON.parse(a.payload ?? "{}"));
const agentTexts = (id = ID) => app.ctx.db.select().from(schema.messages).where(and(eq(schema.messages.chatId, id), eq(schema.messages.sender, "agent"))).all().map((m) => m.text);
const rina = async () => (await signIn(app, "rina")).token;
const putRates = async (payload: unknown, token?: string) => app.inject({ method: "PUT", url: "/v1/settings/whatsapp-rates", payload: payload as object, headers: token ? { authorization: `Bearer ${token}` } : ANONYMOUS });

describe("advice before transmission", () => {
  it("greeting only: nothing is sent; the recommendation adds the suggested reply, kept with the original in reply_interventions", async () => {
    await boot();
    const r = await send({ text: "Hi Nadia!" });
    expect(r.message).toBeNull();
    expect(r.check).toEqual({ result: "passed" });
    expect(r.optimization).toMatchObject({ kind: "greeting_only", title: "Greeting Only", text: OPT.advice.greeting_only.text, original: "Hi Nadia!", recommendation: `Hi Nadia! ${SUGGESTION}`, substantive: true, estimatedSavingRm: 0.0564 });
    expect(r.optimization!.preserved).toEqual([]);
    expect(agentTexts()).toEqual([]);
    const [row] = rows();
    expect(row).toMatchObject({ id: r.optimization!.adviceId, adviceId: r.optimization!.adviceId, kind: "optimization_advised", rule: "greeting_only", originals: JSON.stringify(["Hi Nadia!"]), recommendation: `Hi Nadia! ${SUGGESTION}`, finalText: null, outcome: null, messagesAvoided: 0 });
    expect(audits("chat.optimization_advised")).toEqual([{ adviceId: r.optimization!.adviceId, kind: "greeting_only", substantive: true, recommended: true, preserved: 0, length: 9 }]);
  });

  it("Send Recommended sends the recommendation and records the approval (a confirmed avoidance)", async () => {
    await boot();
    const advice = (await send({ text: "Hi Nadia!" })).optimization!;
    const r = await send({ text: "Hi Nadia!", advice: { adviceId: advice.adviceId, choice: "recommended" } });
    expect(r.message?.text).toBe(`Hi Nadia! ${SUGGESTION}`);
    expect(r.consolidation).toMatchObject({ status: "sent", rule: "greeting_only" });
    const decision = rows().find((x) => x.kind === "recommendation_sent")!;
    expect(decision).toMatchObject({ adviceId: advice.adviceId, rule: "greeting_only", finalText: `Hi Nadia! ${SUGGESTION}`, outcome: "confirmed", messagesAvoided: 1, approvedBy: "chiew" });
    expect(decision.approvedAt).not.toBeNull();
    expect(rows()).toHaveLength(2); // append-only: the advice row is untouched
    expect(audits("chat.optimization_decided")).toEqual([{ adviceId: advice.adviceId, kind: "greeting_only", choice: "recommended", outcome: "confirmed", approved: true, messageId: r.message!.id }]);
    // The advice is used up.
    await refused({ text: "Hi Nadia!", advice: { adviceId: advice.adviceId, choice: "recommended" } });
  });

  it("a waiting note: Send as Written sends the draft (an estimated opportunity), no approval", async () => {
    await boot();
    const advice = (await send({ text: "One moment please." })).optimization!;
    expect(advice).toMatchObject({ kind: "waiting_note", title: "Waiting Note", recommendation: SUGGESTION, substantive: true });
    const r = await send({ text: "One moment please.", advice: { adviceId: advice.adviceId, choice: "original" } });
    expect(r.message?.text).toBe("One moment please.");
    expect(rows().find((x) => x.kind === "sent_as_written")).toMatchObject({ outcome: "estimated", messagesAvoided: 0, approvedBy: null, approvedAt: null, finalText: "One moment please." });
  });

  it("a short fragment: Keep Writing, then one complete reply is a confirmed avoidance (combined)", async () => {
    await boot();
    const advice = (await send({ text: "Let me see" })).optimization!;
    expect(advice).toMatchObject({ kind: "fragment", title: "Short Fragment", text: OPT.advice.fragment.text, recommendation: null, substantive: false });
    await refused({ text: "Let me see", advice: { adviceId: advice.adviceId, choice: "recommended" } });
    const r = await send({ text: SUGGESTION, advice: { adviceId: advice.adviceId, choice: "combined" } });
    expect(r.message?.text).toBe(SUGGESTION);
    expect(rows().find((x) => x.kind === "combined_reply_sent")).toMatchObject({ outcome: "confirmed", messagesAvoided: 1, finalText: SUGGESTION, approvedBy: null });
  });

  it("a quick follow-up to the agent's own unanswered message, within 20 s", async () => {
    await boot();
    await send({ text: SUGGESTION });
    const sentAt = Date.parse(app.ctx.db.select().from(schema.messages).all().filter((m) => m.chatId === ID && m.sender === "agent").at(-1)!.sentAt);
    const advice = (await send({ text: "You’re only charged once Asia Roam starts." }, new Date(sentAt + 12_000))).optimization!;
    expect(advice).toMatchObject({ kind: "follow_up", title: "Quick Follow-Up", text: "You sent a message 12 seconds ago and the customer has not replied yet. Put everything in one reply, or keep writing.", recommendation: null });
    // After 20 s it is not a quick follow-up any more.
    expect((await send({ text: "You’re only charged once Asia Roam starts." }, new Date(sentAt + 21_000))).message).not.toBeNull();
  });

  it("preservation: a recommendation that would drop a commitment, date or figure is never offered (Keep Writing)", async () => {
    await boot();
    const advice = (await send({ text: "Thanks for waiting, I'll check." })).optimization!;
    expect(advice.kind).toBe("waiting_note");
    expect(advice.recommendation).toBeNull();
    expect(advice.text).toBe(OPT.keepWriting);
    expect(advice.preserved).toEqual([{ text: "i'll", kept: false }]);
    expect(advice.substantive).toBe(false);
    await refused({ text: "x", advice: { adviceId: advice.adviceId, choice: "recommended" } });
    // What preservation looks for: figures, dates, condition words and commitments.
    expect(preservedItems(app.ctx, "If you agree, I'll add Asia Roam at RM 38 from 14 Dec, within 2 days.").sort()).toEqual(["14 Dec", "2 days", "RM 38", "i'll", "if", "within"].sort());
  });

  it("drafts carrying an exception are never advised; a stale advice id is refused; greeting block refuses Send as Written", async () => {
    await boot();
    expect((await send({ text: "Details: https://example.test/roam" })).message).not.toBeNull();
    await refused({ text: "Hi", advice: { adviceId: "wai-live-unknown", choice: "original" } });
    expect((await app.inject({ method: "PUT", url: "/v1/settings/reply-consolidation", headers: await bearerFor(app, "rina"), payload: { greetingMode: "block" } })).statusCode).toBe(200);
    const advice = (await send({ text: "Hi Nadia!" }, new Date(Date.now() + 60_000))).optimization!;
    const err = await refused({ text: "Hi Nadia!", advice: { adviceId: advice.adviceId, choice: "original" } });
    expect(err.message).toMatch(/Greeting-only replies are blocked/);
  });

  it("Live Chat gets advice too, but no WhatsApp rows and no saving", async () => {
    await boot();
    await app.inject({ method: "POST", url: CHANNEL_ROUTES.live_chat, payload: { sessionId: "op-session", messageId: "op-lc-1", customer: { phone: PHONES.priya, name: "Test" }, text: "Hi, I want to compare Postpaid 69 and Postpaid 89." } });
    await app.ctx.engine.settled();
    const advice = (await send({ text: "Hello!" }, undefined, "C-1004")).optimization!;
    expect(advice).toMatchObject({ kind: "greeting_only", estimatedSavingRm: 0 });
    expect(advice.adviceId).toMatch(/^adv-/);
    expect(rows("C-1004")).toEqual([]);
    // With no reply_interventions rows, the audit rows keep the original, the recommendation and the final text.
    expect(audits("chat.optimization_advised").at(-1)).toMatchObject({ adviceId: advice.adviceId, original: "Hello!", recommendation: advice.recommendation });
    const r = await send({ text: "Hello!", advice: { adviceId: advice.adviceId, choice: "original" } }, undefined, "C-1004");
    expect(audits("chat.optimization_decided").at(-1)).toEqual({ adviceId: advice.adviceId, kind: "greeting_only", choice: "original", outcome: "estimated", approved: false, messageId: r.message!.id, original: "Hello!", recommendation: advice.recommendation, finalText: "Hello!" });
    expect(rows("C-1004")).toEqual([]);
  });

  it("the composer advisory for a waiting note says nothing is held in recommend mode", async () => {
    await boot();
    const a = (await app.inject({ method: "POST", url: `/v1/chats/${ID}/messages/advise`, payload: { text: "One moment please." } })).json();
    expect(a.advisories.waitingNote).toEqual({ title: OPT.advice.waiting_note.title, text: OPT.advice.waiting_note.text });
  });

  it("hold mode keeps the automatic hold: no advice", async () => {
    await boot({ REPLY_CONSOLIDATION_MODE: "hold" });
    const r = await send({ text: "Hi Nadia!" });
    expect(r.optimization).toBeNull();
    expect(r.consolidation?.status).toBe("greeting_warning");
  });

  it("the mode is a reply consolidation setting: PUT stores it and audits the change", async () => {
    await boot();
    expect(ReplyConsolidationSettings.parse((await app.inject("/v1/settings/reply-consolidation")).json()).mode).toBe("recommend");
    const r = await app.inject({ method: "PUT", url: "/v1/settings/reply-consolidation", headers: await bearerFor(app, "rina"), payload: { mode: "hold" } });
    expect(r.json().mode).toBe("hold");
    expect(audits("settings.updated").at(-1)).toEqual({ area: "reply-consolidation", before: { mode: "recommend" }, after: { mode: "hold" } });
    expect((await send({ text: "Hi Nadia!" })).consolidation?.status).toBe("greeting_warning");
  });
});

describe("savings and WhatsApp rates", () => {
  it("the WhatsApp Cost overview splits confirmed from estimated savings at the configured rates", async () => {
    await boot();
    const token = await rina();
    expect((await putRates({ ratePerMessageRm: 0.1, freePerNumberPerMonth: 0 }, token)).statusCode).toBe(200);
    const greet = (await send({ text: "Hi Nadia!" })).optimization!;
    expect(greet.estimatedSavingRm).toBe(0.1);
    await send({ text: "Hi Nadia!", advice: { adviceId: greet.adviceId, choice: "recommended" } });
    const later = new Date(Date.now() + 60_000);
    const note = (await send({ text: "One moment please." }, later)).optimization!;
    await send({ text: "One moment please.", advice: { adviceId: note.adviceId, choice: "original" } }, later);
    const frag = (await send({ text: "Let me see" }, new Date(later.getTime() + 60_000))).optimization!;
    await send({ text: "You’re only charged once Asia Roam starts.", advice: { adviceId: frag.adviceId, choice: "combined" } }, new Date(later.getTime() + 60_000));
    const o = WaOverview.parse((await app.inject("/v1/whatsapp-cost/overview")).json());
    expect(o.savings).toEqual({ confirmedMessages: 2, confirmedRm: 0.2, estimatedMessages: 1, estimatedRm: 0.1, ratePerMessageRm: 0.1, freePerNumberPerMonth: 0 });
    // Another queue's figures hold none of them.
    const other = WaOverview.parse((await app.inject(`/v1/whatsapp-cost/overview?queue=${encodeURIComponent("Kirana Business Care")}`)).json());
    expect(other.savings).toMatchObject({ confirmedMessages: 0, estimatedMessages: 0, confirmedRm: 0, estimatedRm: 0 });
  });

  it("GET and PUT /v1/settings/whatsapp-rates: YAML defaults, settings.manage to change, validated and audited", async () => {
    await boot();
    expect(WhatsAppRateSettings.parse((await app.inject("/v1/settings/whatsapp-rates")).json())).toEqual({ ratePerMessageRm: 0.0564, freePerNumberPerMonth: 1000 });
    expect((await putRates({ ratePerMessageRm: 0.06 })).statusCode).toBe(401);
    const chiew = await signIn(app, "chiew");
    expect((await putRates({ ratePerMessageRm: 0.06 }, chiew.token)).statusCode).toBe(403);
    const token = await rina();
    expect((await putRates({ ratePerMessageRm: -1 }, token)).statusCode).toBe(400);
    expect((await putRates({ freePerNumberPerMonth: 1.5 }, token)).statusCode).toBe(400);
    expect(audits("settings.updated")).toEqual([]);
    const ok = await putRates({ ratePerMessageRm: 0.06 }, token);
    expect(ok.json()).toEqual({ ratePerMessageRm: 0.06, freePerNumberPerMonth: 1000 });
    expect(audits("settings.updated")).toEqual([{ area: "whatsapp_rates", changed: ["ratePerMessageRm"], before: { ratePerMessageRm: 0.0564, freePerNumberPerMonth: 1000 }, after: { ratePerMessageRm: 0.06, freePerNumberPerMonth: 1000 } }]);
    await putRates({ ratePerMessageRm: 0.06 }, token);
    expect(audits("settings.updated")).toHaveLength(1);
  });
});
