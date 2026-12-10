import { afterEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { z } from "zod";
import { ArticulateResponse, ArticulatorCheck, ArticulatorQuality, LiveNextResponse, Session, type ArticulateOptions } from "@dairis/contracts";
import { ARTICULATE_LANGUAGES, ARTICULATE_LEVELS, ARTICULATE_TONES, hasHan, loadScenarios } from "@dairis/scenarios";
import { schema } from "@dairis/db";
import { buildApp, type App } from "./app.js";
import { AiService, type Models } from "./ai/service.js";
import type { AirisModel, AirisRunResult, AirisTask } from "./ai/types.js";
import { hashPassword } from "./auth/livePassword.js";
import { applyLevel, applyTone, defaultsFor, detectLanguage, hintFor, labelFor, languageIdOf, offlineRewrite, removeHedges, titleFor, type ArticulateReader } from "./articulator/articulate.js";
import { freshDb, PHONES, waPayload, TEST_SIMULATOR_KEY } from "./testing.js";
import { SIMULATOR_KEY_HEADER } from "./auth/simulatorKey.js";
import { useWorkbenchApp } from "./workbench.helpers.js";

/** Articulate: rewrite a reply on demand (docs/articulate-button.md section 7). Simulated data only, no network. */

const S = loadScenarios();
const F = { file: S.articulate, articulator: S.articulator };
const MEI = "C-1002";
const MEI_SC = S.chats.find((c) => c.id === "mei-ling-wifi")!;
const DEMO = MEI_SC.articulator!.demoDraft!;
const LINE = S.articulate.lines.find((l) => l.id === "mei-ling-technical-draft")!;
const reader = (over: Partial<ArticulateReader> = {}): ArticulateReader => ({ name: "Mei Ling", masked: false, level: "everyday", emotion: "Frustrated", language: "English", ...over });
const tone = (id: string) => S.articulate.tones.find((t) => t.id === id)!;
const count = (hay: string, needle: string) => hay.split(needle).length - 1;
const PRONOUNS = [" her ", " she ", " his ", " he ", " him ", " their "];
const noPronoun = (text: string) => {
  const padded = ` ${text.toLowerCase().replace(/[.,;:!?“”"]/g, " ")} `.replace(/\s+/g, " ");
  for (const p of PRONOUNS) expect(padded, `"${text}" uses${p}`).not.toContain(p);
};
const combos: ArticulateOptions[] = ARTICULATE_LANGUAGES.flatMap((language) => ARTICULATE_TONES.flatMap((t) => ARTICULATE_LEVELS.map((level) => ({ language, tone: t, level }))));

describe("the draft's language and Airis's first choices", () => {
  it("finds Mandarin by its characters, Bahasa Malaysia by two markers, else English", () => {
    expect(detectLanguage(DEMO, S.articulate)).toBe("en");
    expect(detectLanguage(LINE.technical.bm, S.articulate)).toBe("bm");
    expect(detectLanguage(LINE.technical.zh, S.articulate)).toBe("zh");
    expect(detectLanguage("Saya akan semak esok.", S.articulate)).toBe("bm");
    expect(detectLanguage("I will check it, saya.", S.articulate)).toBe("en");
  });

  it("names the language from the reader's language line", () => {
    expect(languageIdOf(S.articulate, "English")).toBe("en");
    expect(languageIdOf(S.articulate, "Bahasa Malaysia")).toBe("bm");
    expect(languageIdOf(S.articulate, "malay")).toBe("bm");
    expect(languageIdOf(S.articulate, "Mandarin")).toBe("zh");
    expect(languageIdOf(S.articulate, "Tamil")).toBeNull();
  });

  it("picks the tone by mood and the level by the reader", () => {
    expect(defaultsFor(S.articulate, reader())).toEqual({ language: "en", tone: "empathetic", level: "everyday" });
    expect(defaultsFor(S.articulate, reader({ emotion: "Angry" })).tone).toBe("empathetic");
    expect(defaultsFor(S.articulate, reader({ emotion: "Concerned" })).tone).toBe("supportive");
    expect(defaultsFor(S.articulate, reader({ emotion: "Pleased" })).tone).toBe("supportive");
    expect(defaultsFor(S.articulate, reader({ emotion: null })).tone).toBe("supportive");
    expect(defaultsFor(S.articulate, reader({ level: "very_simple" })).level).toBe("very_simple");
    expect(defaultsFor(S.articulate, reader({ level: "technical", language: "Mandarin" }))).toMatchObject({ language: "zh", level: "technical" });
    expect(defaultsFor(S.articulate, reader({ language: "Tamil" })).language).toBe("en");
  });

  it("writes the label, title and hint in the right case, with no pronoun for the customer", () => {
    const o: ArticulateOptions = { language: "zh", tone: "empathetic", level: "very_simple" };
    expect(labelFor(S.articulate, o)).toBe("Mandarin · Empathetic · Non-Technical");
    expect(titleFor(S.articulate, reader())).toBe("Rewrite this reply for Mei Ling.");
    expect(hintFor(S.articulate, o, reader())).toBe("Empathetic: says sorry first and shows Mei Ling you understand. Non-Technical: plain words only, short sentences.");
    expect(titleFor(S.articulate, reader({ name: "the Customer", masked: true }))).toBe("Rewrite this reply for the Customer.");
    for (const c of combos) noPronoun(hintFor(S.articulate, c, reader()));
  });
});

describe("the offline rewrite of Mei Ling's technical draft", () => {
  it("gives a text in the chosen language for all 27 choices, with each tone line once and the level's own words", () => {
    for (const o of combos) {
      const out = offlineRewrite(F, DEMO, o, reader());
      const where = JSON.stringify(o);
      expect(out.text, where).toBeTruthy();
      const text = out.text!;
      expect(out.from).toBe("en");
      expect(detectLanguage(text, S.articulate), where).toBe(o.language);
      expect(text, where).toContain(LINE[o.level]![o.language]);
      const lines = tone(o.tone)[o.language];
      if (lines.open) expect(count(text, lines.open.replace("{name}", "Mei Ling")), where).toBe(1);
      if (lines.close) expect(count(text, lines.close), where).toBe(1);
      if (o.level === "very_simple") for (const g of ["ONT", "OLT", "FTTH", "optical attenuation", "field engineer"]) expect(text, where).not.toContain(g);
      if (o.language !== "zh") noPronoun(text);
    }
  });

  it("keeps the times exactly", () => {
    for (const o of combos) {
      const text = offlineRewrite(F, DEMO, o, reader()).text!;
      if (o.language === "en") expect(text).toContain("10 am to 12 pm");
      if (o.language === "bm") expect(text).toContain("10 pagi hingga 12 tengah hari");
      if (o.language === "zh") expect(text).toContain("上午10点到中午12点");
    }
  });

  it("can rewrite a rewrite: the tone lines go first, so a Mandarin version goes back to the English draft", () => {
    const zh = offlineRewrite(F, DEMO, { language: "zh", tone: "empathetic", level: "very_simple" }, reader()).text!;
    const back = offlineRewrite(F, zh, { language: "en", tone: "assertive", level: "technical" }, reader()).text!;
    expect(back).toBe(`To be clear, Mei Ling: ${DEMO}`);
    // The strip's own versions are found too, opener and all.
    expect(offlineRewrite(F, MEI_SC.articulator!.versions!.simpler!, { language: "zh", tone: "supportive", level: "very_simple" }, reader()).text).toContain(LINE.very_simple!.zh);
    expect(offlineRewrite(F, MEI_SC.articulator!.versions!.bm!, { language: "en", tone: "supportive", level: "very_simple" }, reader()).text).toContain(LINE.very_simple!.en);
  });

  it("drops the name and its comma for a masked reader", () => {
    const masked = reader({ name: "the Customer", masked: true });
    expect(offlineRewrite(F, DEMO, { language: "en", tone: "empathetic", level: "very_simple" }, masked).text).toMatch(/^I’m really sorry about this\. Our test/);
    expect(offlineRewrite(F, DEMO, { language: "zh", tone: "supportive", level: "very_simple" }, masked).text).toMatch(/^我在这里帮您。/);
    expect(offlineRewrite(F, DEMO, { language: "bm", tone: "assertive", level: "very_simple" }, masked).text).toMatch(/^Biar saya jelaskan: Ujian/);
    for (const o of combos) expect(offlineRewrite(F, DEMO, o, masked).text).not.toMatch(/\{name\}|the Customer/);
  });
});

describe("the phrase book, the level rule and the tone", () => {
  it("translates every sentence it holds, in any direction", () => {
    const en = "Your SIM was dispatched on 3 Dec and is with the courier. I’m sending you the tracking link now.";
    const zh = offlineRewrite(F, en, { language: "zh", tone: "supportive", level: "technical" }, reader()).text!;
    expect(zh).toContain("您的 SIM 卡已于 12 月 3 日寄出，目前在快递员手上。我现在就把追踪链接发给您。");
    const bm = offlineRewrite(F, zh, { language: "bm", tone: "supportive", level: "technical" }, reader()).text!;
    expect(bm).toContain("SIM anda telah dihantar pada 3 Dis dan kini berada dengan kurier. Saya sedang menghantar pautan penjejakan kepada anda sekarang.");
    for (const a of S.kb.articles) expect(offlineRewrite(F, a.agentAnswer, { language: "zh", tone: "supportive", level: "everyday" }, reader()).text, a.id).toBeTruthy();
  });

  it("rewrites any text in its own language, and says so when it cannot translate one", () => {
    const own = "Your ONT needs a quick reset tonight.";
    expect(offlineRewrite(F, own, { language: "en", tone: "supportive", level: "everyday" }, reader()).text).toBe("I’m here to help, Mei Ling. Your ONT (the white fibre box) needs a quick reset tonight. If anything is unclear, tell me and I’ll guide you step by step.");
    expect(offlineRewrite(F, own, { language: "zh", tone: "supportive", level: "everyday" }, reader()).text).toBeNull();
    expect(S.articulate.copy.offline).toBe("Offline mode translates the demo lines only. Turn on the AI model to translate any message.");
  });

  it("applies the level rule in all three languages", () => {
    expect(applyLevel(F, "Your ONT and PPPoE need a reset.", "very_simple", "en")).toBe("The white fibre box and your internet login need a reset.");
    expect(applyLevel(F, "Your ONT and PPPoE need a reset.", "everyday", "en")).toBe("Your ONT (the white fibre box) and PPPoE (your internet login) need a reset.");
    expect(applyLevel(F, "Your ONT and PPPoE need a reset.", "technical", "en")).toBe("Your ONT and PPPoE need a reset.");
    expect(applyLevel(F, "ONT anda perlu ditetapkan semula.", "very_simple", "bm")).toBe("kotak fiber putih anda perlu ditetapkan semula.");
    expect(applyLevel(F, "ONT anda perlu ditetapkan semula.", "everyday", "bm")).toBe("ONT (kotak fiber putih) anda perlu ditetapkan semula.");
    expect(applyLevel(F, "您的ONT需要重启。", "very_simple", "zh")).toBe("您的白色光纤盒需要重启。");
    expect(applyLevel(F, "您的ONT需要重启。", "everyday", "zh")).toBe("您的ONT（白色光纤盒）需要重启。");
    // A term already explained in brackets is not explained twice.
    expect(applyLevel(F, "Your ONT (the white fibre box) is fine.", "everyday", "en")).toBe("Your ONT (the white fibre box) is fine.");
  });

  it("Assertive removes the hedges and keeps a capital at the start", () => {
    expect(removeHedges(S.articulate, "I think maybe you can just restart it. Perhaps it works.", "en")).toBe("You can restart it. It works.");
    expect(removeHedges(S.articulate, "Saya rasa juruteknik akan datang esok.", "bm")).toBe("Juruteknik akan datang esok.");
    expect(removeHedges(S.articulate, "我觉得技术人员明天会来。", "zh")).toBe("技术人员明天会来。");
    // "as soon as possible" in Bahasa Malaysia keeps its "mungkin".
    expect(removeHedges(S.articulate, "Sila hubungi 997 secepat mungkin.", "bm")).toBe("Sila hubungi 997 secepat mungkin.");
  });

  it("adds no second sorry, and keeps a greeting first", () => {
    const sorry = "Sorry, my mistake, Mei Ling. The ONT is the white fibre box where your internet comes in. Our test shows its signal gets weak every evening, so I’ve booked a technician for tomorrow, 10 am to 12 pm.";
    const out = applyTone(S.articulate, sorry, "empathetic", "en", reader());
    expect(out.startsWith("Sorry, my mistake")).toBe(true);
    expect(out.endsWith("I understand how frustrating this has been.")).toBe(true);
    const hi = applyTone(S.articulate, "Hi, thanks for waiting. DuitNow transfers are normally instant.", "supportive", "en", reader({ name: "Aina" }));
    expect(hi).toBe("Hi, thanks for waiting. I’m here to help, Aina. DuitNow transfers are normally instant. If anything is unclear, tell me and I’ll guide you step by step.");
  });
});

// ---------- the route ----------

const h = useWorkbenchApp();
const { post, say } = h;
const articulate = async (body: Record<string, unknown>, id = MEI) => {
  const r = await post(`/v1/chats/${id}/articulator/articulate`, body);
  expect(r.statusCode, r.body).toBe(200);
  return ArticulateResponse.parse(r.json());
};
const aiRows = () => h.app.ctx.db.select().from(schema.aiUsage).all();

async function meiLingAssigned() {
  await h.online();
  await say(PHONES.meiLing, "My home WiFi keeps dropping every evening. I already restarted the router.");
  await say(PHONES.meiLing, "Yes, still here.");
}

/** A fake real provider: records every call and answers articulate_custom with a fixed text (or nothing). */
function fakeModel(text: string | null, confidence = 0.95) {
  const calls: Array<{ task: AirisTask; input: Record<string, any> }> = [];
  const model: AirisModel = {
    provider: "anthropic",
    model: "fake-articulate-1",
    async run<T>(task: AirisTask, input: unknown, schema: z.ZodType<T>): Promise<AirisRunResult<T>> {
      calls.push({ task, input: input as Record<string, any> });
      const canned: Partial<Record<AirisTask, unknown>> = {
        articulate_custom: { text: text ?? "" },
        articulate: { versions: [] },
        message_check: { result: "passed" },
        emotion: { emotion: "Neutral" },
        abuse_detect: { abusive: false, severity: "none" },
        play_customer: { text: "Hi, my DuitNow transfer is still pending." },
        handover_summary: { path: "Wallet › Support", summary: "Customer asks about a pending transfer", intent: "pending_transfer", language: "English" },
        case_check: { action: "new", reasons: ["No open case"], confidence: 0.9, verdict: "New Case", tone: "ok" },
        suggest_reply: { reply: "A fake suggested reply." },
        context_analysis: { summary: "Pending transfer", intent: "pending_transfer", language: "English" },
      };
      const out = canned[task] ?? {};
      return { output: schema.parse(out), confidence: task === "articulate_custom" ? confidence : 0.95, model: "fake-articulate-1", tokensIn: 50, tokensOut: 20, costRm: 0.002, latencyMs: 1 };
    },
  };
  return { calls, model };
}

describe("POST /v1/chats/:id/articulator/articulate on the Mock provider", () => {
  it("opens with Airis's first choices for Mei Ling, from the rules, and audits the choices without the text", async () => {
    await meiLingAssigned();
    const r = await articulate({ text: DEMO });
    expect(r).toMatchObject({
      chatId: MEI,
      defaults: { language: "en", tone: "empathetic", level: "everyday" },
      options: { language: "en", tone: "empathetic", level: "everyday" },
      from: "en",
      label: "English · Empathetic · Everyday",
      title: "Rewrite this reply for Mei Ling.",
      by: "rules",
      note: null,
    });
    expect(r.text).toBe(`I’m really sorry about this, Mei Ling. ${LINE.everyday!.en} I understand how frustrating this has been.`);
    expect(r.choices.language.map((c) => c.label)).toEqual(["English", "Bahasa Malaysia", "Mandarin"]);
    expect(r.choices.tone.map((c) => c.label)).toEqual(["Empathetic", "Supportive", "Assertive"]);
    expect(r.choices.level.map((c) => c.label)).toEqual(["Non-Technical", "Everyday", "Technical"]);
    const audit = h.audits("articulator.articulated");
    expect(audit).toHaveLength(1);
    expect(JSON.parse(audit[0].payload ?? "{}")).toEqual({ language: "en", tone: "empathetic", level: "everyday", by: "rules", translated: false, ok: true, draftHash: r.draftHash });
    expect(audit[0].payload).not.toContain("OLT");
    expect(aiRows().some((x) => x.task === "articulate_custom")).toBe(false);
  });

  it("translates on a chip, and the version sent is tagged and audited with its choices", async () => {
    await meiLingAssigned();
    const r = await articulate({ text: DEMO, language: "zh", tone: "empathetic", level: "very_simple" });
    expect(hasHan(r.text!)).toBe(true);
    expect(r.label).toBe("Mandarin · Empathetic · Non-Technical");
    // The strip reads Airis's own rewrite as easy.
    const adv = ArticulatorCheck.parse((await post(`/v1/chats/${MEI}/messages/advise`, { text: r.text })).json().articulator);
    expect(adv.fit).toBe("easy");
    const sent = await post(`/v1/chats/${MEI}/messages`, { text: r.text, articulated: { style: "articulate" } });
    expect(sent.statusCode).toBe(200);
    expect(sent.json().message.tag).toBe("Adjusted by Articulator AI");
    const used = h.audits("articulator.version_used").map((a) => JSON.parse(a.payload ?? "{}"));
    expect(used).toEqual([{ style: "articulate", draftHash: expect.any(String), language: "zh", tone: "empathetic", level: "very_simple" }]);
    const trail = (await h.app.inject(`/v1/chats/${MEI}/audit`)).json() as { rows: Array<{ decision: string; outcome: string }> };
    expect(trail.rows.map((r) => r.decision)).toEqual(expect.arrayContaining(["Reply Rewritten", "Articulate Version Used"]));
    expect(trail.rows.find((r) => r.decision === "Articulate Version Used")!.outcome).toBe("Sent as rewritten");
  });

  it("sends a text that was not offered as a normal reply", async () => {
    await meiLingAssigned();
    await articulate({ text: DEMO, language: "bm" });
    const sent = await post(`/v1/chats/${MEI}/messages`, { text: "A technician will visit tomorrow.", articulated: { style: "articulate" } });
    expect(sent.json().message.tag).not.toBe("Adjusted by Articulator AI");
    expect(h.audits("articulator.version_used")).toHaveLength(0);
  });

  it("gives the offline note when it cannot translate, and still audits the request", async () => {
    await meiLingAssigned();
    const r = await articulate({ text: "Your router light is blinking orange tonight.", language: "zh" });
    expect(r).toMatchObject({ text: null, note: S.articulate.copy.offline, by: "rules" });
    expect(JSON.parse(h.audits("articulator.articulated")[0].payload ?? "{}")).toMatchObject({ ok: false, translated: true });
  });

  it("keeps a rewritten promise a promise: the Airis check still blocks it in Bahasa Malaysia and Mandarin", async () => {
    await meiLingAssigned();
    for (const language of ["bm", "zh"] as const) {
      const r = await articulate({ text: "I guarantee you won’t pay anything extra.", language, tone: "supportive", level: "technical" });
      expect(r.text).toBeTruthy();
      expect((await h.check(MEI, r.text!)).json().check.result, language).toBe("blocked");
    }
  });

  it("refuses bad choices, a chat with no agent and an unknown chat", async () => {
    await meiLingAssigned();
    expect((await post(`/v1/chats/${MEI}/articulator/articulate`, { text: DEMO, language: "fr" })).statusCode).toBe(400);
    expect((await post(`/v1/chats/${MEI}/articulator/articulate`, { text: "" })).statusCode).toBe(400);
    expect((await post(`/v1/chats/C-9999/articulator/articulate`, { text: DEMO })).statusCode).toBe(404);
    h.app.ctx.db.update(schema.chats).set({ agentId: null }).where(eq(schema.chats.id, MEI)).run();
    expect((await post(`/v1/chats/${MEI}/articulator/articulate`, { text: DEMO })).statusCode).toBe(409);
  });

  it("works with Wi-Fi off and counts the requests on Quality and ROI", async () => {
    await meiLingAssigned();
    const real = globalThis.fetch;
    globalThis.fetch = (() => Promise.reject(new Error("offline"))) as typeof fetch;
    try {
      expect((await articulate({ text: DEMO, language: "bm" })).text).toContain(LINE.everyday!.bm);
    } finally {
      globalThis.fetch = real;
    }
    await articulate({ text: DEMO, language: "zh" });
    const q = ArticulatorQuality.parse((await h.app.inject("/v1/quality/articulator")).json());
    expect(q.articulated).toBe(2);
  });
});

describe("POST /v1/chats/:id/articulator/articulate on a real provider", () => {
  it("uses the model's text, meters it, sends only redacted text and the choices, and serves a repeat from the cache", async () => {
    await meiLingAssigned();
    const fake = fakeModel("这是模型写的版本。");
    h.app.ctx.ai = new AiService(h.app.ctx.db, { primary: fake.model, reference: fake.model }, 0.8);
    const draft = `${DEMO} Your NRIC 950611-19-5084 is on file.`;
    const r = await articulate({ text: draft, language: "zh", tone: "assertive", level: "very_simple" });
    expect(r).toMatchObject({ text: "这是模型写的版本。", by: "model" });
    const call = fake.calls.find((c) => c.task === "articulate_custom")!;
    expect(call.input.draft).not.toContain("950611-19-5084");
    expect(call.input.target).toMatchObject({ language: "Mandarin in Simplified Chinese, as written in Malaysia", tone: "assertive", level: "very_simple" });
    expect(call.input.target.toneGuide).toContain("direct");
    expect(call.input.hardWords).toContainEqual({ term: "ONT", plain: "白色光纤盒" });
    expect(call.input.reader).toMatchObject({ name: "Mei Ling", language: "English" });
    expect(aiRows().filter((x) => x.task === "articulate_custom")).toHaveLength(1);

    const again = await articulate({ text: draft, language: "zh", tone: "assertive", level: "very_simple" });
    expect(again).toMatchObject({ text: "这是模型写的版本。", by: "model" });
    expect(fake.calls.filter((c) => c.task === "articulate_custom")).toHaveLength(1);
    expect(h.audits("ai.cache_hit").map((a) => JSON.parse(a.payload ?? "{}").task)).toContain("articulate_custom");

    const sent = await post(`/v1/chats/${MEI}/messages`, { text: again.text, articulated: { style: "articulate" } });
    expect(sent.json().message.tag).toBe("Adjusted by Articulator AI");
  });

  it("falls back to the rules when the model gives no usable answer", async () => {
    await meiLingAssigned();
    const fake = fakeModel(null, 0);
    h.app.ctx.ai = new AiService(h.app.ctx.db, { primary: fake.model, reference: fake.model }, 0.8);
    const r = await articulate({ text: DEMO, language: "bm", tone: "supportive", level: "very_simple" });
    expect(r.by).toBe("rules");
    expect(r.text).toContain(LINE.very_simple!.bm);
  });
});

// ---------- Live mode ----------

// Booting Live (sign-in, an arrival, the webhook) is slower than a Simulator chat under a full parallel run.
// The persona is pinned: an abusive one makes Airis wait AIRIS_AUTO_DELAY_MS (30 s) before it acts, past this timeout.
describe("Articulate in Live mode (Sutera Pay)", { timeout: 20_000 }, () => {
  const PASSWORD = "throwaway-articulate-password-1";
  const HASH = hashPassword(PASSWORD);
  let app: App;
  afterEach(async () => { await app?.close(); });
  const boot = async (liveModels?: Models) => {
    const { sqlite, db } = freshDb();
    app = await buildApp({ db, sqlite, liveModels, env: { SIMULATOR_KEY: TEST_SIMULATOR_KEY, AI_PROVIDER: "mock", HEARTBEAT_MS: 15000, AIRIS_AUTO_DELAY_MS: 30000, CHAT_REMINDERS: "off", SEND_PAUSE: "off", NEXT_STEP_CHECK: "off", REPLY_CONSOLIDATION: "off", SMTP_HOST: "", MAILPIT_API: "http://127.0.0.1:1", LIVE_PRODUCTION_ENABLED: "true", LIVE_USERNAME: "demo-owner", LIVE_PASSWORD_HASH: HASH, LIVE_ARRIVAL_MIN_SECONDS: "0", LIVE_ARRIVAL_MAX_SECONDS: "0", LIVE_PERSONA_ORDER: "inquiry_limit" } });
    // No token: the simulator posting the channel webhook, with its key.
    const auth = (token?: string) => (token ? { authorization: `Bearer ${token}` } : { [SIMULATOR_KEY_HEADER]: TEST_SIMULATOR_KEY });
    const send = (url: string, payload: unknown, token?: string) => app.inject({ method: "POST", url, payload: payload as object, headers: auth(token) });
    const token = Session.parse((await send("/v1/auth/live", { username: "demo-owner", password: PASSWORD })).json()).token;
    expect((await send("/v1/agents/chiew/status", { status: "available" }, token)).statusCode).toBe(200);
    const arrival = LiveNextResponse.parse(await app.ctx.live.next());
    expect((await send("/v1/channels/whatsapp/webhook", waPayload(arrival.from, arrival.opener))).statusCode).toBe(200);
    await app.ctx.engine.settled();
    return { send, token, chatId: arrival.chatId };
  };

  it("translates a Sutera Pay answer offline when Live runs on the Mock provider", async () => {
    const { send, token, chatId } = await boot();
    const answer = S.kb.articles.find((a) => a.id)!.agentAnswer;
    const r = await send(`/v1/chats/${chatId}/articulator/articulate`, { text: answer, language: "bm", tone: "supportive", level: "everyday" }, token);
    expect(r.statusCode, r.body).toBe(200);
    const body = ArticulateResponse.parse(r.json());
    expect(body).toMatchObject({ by: "rules", options: { language: "bm" } });
    expect(detectLanguage(body.text!, S.articulate)).toBe("bm");
    // A Simulator chat id is 404 for a Live session, as for every chat route.
    expect((await send(`/v1/chats/${MEI}/articulator/articulate`, { text: answer }, token)).statusCode).toBe(404);
  });

  it("uses the live provider for e-wallet chats, with the Sutera Pay world", async () => {
    const fake = fakeModel("Hai, ini versi daripada model.");
    const { send, token, chatId } = await boot({ primary: fake.model, reference: fake.model, info: { requested: "anthropic", active: "anthropic", ready: true } });
    const r = ArticulateResponse.parse((await send(`/v1/chats/${chatId}/articulator/articulate`, { text: "Hi, thanks for waiting. DuitNow transfers are normally instant.", language: "bm" }, token)).json());
    expect(r).toMatchObject({ text: "Hai, ini versi daripada model.", by: "model" });
    const call = fake.calls.find((c) => c.task === "articulate_custom")!;
    expect(call.input.world).toBe("ewallet");
    const rows = app.ctx.db.select().from(schema.aiUsage).where(eq(schema.aiUsage.chatId, chatId)).all().filter((u) => u.task === "articulate_custom");
    expect(rows.map((u) => u.provider)).toEqual(["anthropic"]);
  });
});
