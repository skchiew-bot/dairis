import { describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { ArticulatorCheck, ArticulatorQuality, SimulatorArticulatorTurn } from "@dairis/contracts";
import { loadScenarios, findAll, wholeWord } from "@dairis/scenarios";
import { schema } from "@dairis/db";
import { AiService } from "./ai/service.js";
import type { AirisModel } from "./ai/types.js";
import { draftHash, hardWordsIn, hintFor, lowerLevel, noteFor, readerName, ruleCheck, simplerText, verdictOf, type ReaderCtx } from "./articulator/rules.js";
import { makeTestApp, PHONES, waPayload, ANONYMOUS, TEST_SIMULATOR_KEY } from "./testing.js";
import { createSimulator } from "../../simulator/src/simulator.js";
import { hashPassword } from "./auth/livePassword.js";
import { useWorkbenchApp } from "./workbench.helpers.js";

const MEI = "C-1002";
const S = loadScenarios();
const FILE = S.articulator;
const MEI_SC = S.chats.find((c) => c.id === "mei-ling-wifi")!;
const DEMO = MEI_SC.articulator!.demoDraft!;
const reader = (over: Partial<ReaderCtx> = {}): ReaderCtx => ({ name: "Mei Ling", masked: false, level: "everyday", emotion: "Frustrated", ...over });
const PRONOUNS = [" her ", " she ", " his ", " he ", " him ", " their "];
const noPronoun = (text: string) => {
  const padded = ` ${text.toLowerCase().replace(/[.,;:!?“”"]/g, " ")} `.replace(/\s+/g, " ");
  for (const p of PRONOUNS) expect(padded, `"${text}" uses${p}`).not.toContain(p);
};

describe("glossary matching", () => {
  it("matches whole words, case-blind, as written", () => {
    expect(findAll("The ONT is fine, ontology is not, and the ont light is on.", ["ONT"]).map((f) => f.written)).toEqual(["ONT"]);
    expect(wholeWord("ONT").test("FONT")).toBe(false);
    expect(wholeWord("ONT").test("ont.")).toBe(true);
    expect(findAll("We moved you to 5 GHz and then 5GHz", ["5 GHz"]).map((f) => f.written)).toEqual(["5 GHz"]);
    expect(findAll("Your port-out is done. Optical  Attenuation is high.", ["port-out", "optical attenuation"]).map((f) => f.written)).toEqual(["port-out", "Optical  Attenuation"]);
  });

  it("flags nothing at the technical level, and each term once", () => {
    expect(hardWordsIn("ONT and ont and PPPoE", "technical", FILE)).toEqual([]);
    expect(hardWordsIn("ONT and ont and PPPoE", "everyday", FILE).map((h) => h.written)).toEqual(["ONT", "PPPoE"]);
  });
});

describe("the reader name", () => {
  it("drops the last initial, and a masked name gives the Customer", () => {
    expect(readerName("Mei Ling T.", "the Customer")).toEqual({ name: "Mei Ling", masked: false });
    expect(readerName("Nadia A.", "the Customer").name).toBe("Nadia");
    expect(readerName("Mei L••• T.", "the Customer")).toEqual({ name: "the Customer", masked: true });
    expect(readerName("•••", "the Customer").masked).toBe(true);
  });
});

describe("fit, notes and labels", () => {
  const check = (text: string, r = reader()) => ruleCheck(text, FILE, r, MEI_SC.articulator).check;

  it("is hard at two hard words, a bit technical at one or for a long draft, else easy", () => {
    expect(check("Your ONT and PPPoE need a reset.").fit).toBe("hard");
    expect(check("Your ONT needs a reset.").fit).toBe("bit_technical");
    const long = `${"We have looked at everything we can see on your line today and ".repeat(2)}we think a technician should visit.`;
    expect(check(long)).toMatchObject({ fit: "bit_technical", hardWords: [] });
    expect(check("A technician will visit tomorrow.")).toMatchObject({ fit: "easy", versions: [], recommended: null });
    expect(check("Your ONT and PPPoE need a reset.", reader({ level: "technical" })).fit).toBe("easy");
  });

  it("titles the pill in Title Case and writes the note in sentence case", () => {
    expect(check("Your ONT and PPPoE need a reset.")).toMatchObject({
      label: "Hard to Follow for Mei Ling",
      note: "“ONT” and “PPPoE” may confuse Mei Ling. Mei Ling writes in everyday words and is frustrated, so start with a sorry.",
    });
    expect(check("Your ONT needs a reset.").label).toBe("A Bit Technical for Mei Ling");
    expect(check("It will be fine.")).toMatchObject({ label: "Easy for Mei Ling", note: "Plain words, short and warm. Matches how Mei Ling writes." });
    expect(check("It will be fine.", reader({ name: "the Customer", masked: true })).label).toBe("Easy for the Customer");
    const long = check(`${"We have looked at everything we can see on your line today and ".repeat(2)}we think a technician should visit.`);
    expect(long.note).toBe("Long sentences are hard to follow on WhatsApp. Try two short ones.");
  });

  it("leaves out the mood clause when the mood does not call for it", () => {
    expect(check("Your ONT needs a reset.", reader({ emotion: "Pleased" })).note).toBe("“ONT” may confuse Mei Ling.");
    expect(check("Your ONT needs a reset.", reader({ emotion: null })).note).toBe("“ONT” may confuse Mei Ling.");
    expect(check("Your ONT needs a reset.", reader({ emotion: "Concerned" })).note).toBe("“ONT” may confuse Mei Ling. Mei Ling writes in everyday words and is concerned, so reassure first.");
  });

  it("never uses a pronoun for the customer in any note, label, hint or explain text", () => {
    const drafts = [DEMO, "Your ONT needs a reset.", "Your ONT and PPPoE need a reset.", "It will be fine.", "Please be informed that your FUP is over. Your latency is high. Your DNS is set. Your APN is wrong."];
    const emotions = [null, ...Object.keys(FILE.moodAdvice)];
    for (const name of ["Mei Ling", "the Customer"]) for (const level of ["very_simple", "everyday", "technical"] as const) for (const emotion of emotions) {
      const r = reader({ name, masked: name !== "Mei Ling", level, emotion });
      for (const d of drafts) {
        const c = ruleCheck(d, FILE, r, MEI_SC.articulator).check;
        noPronoun(c.note);
        noPronoun(c.label);
        const h = hintFor(d, "what is a ONT? huh", FILE, r, MEI_SC.articulator);
        noPronoun(h.text);
        // the canned explain and the rule-written one speak to the customer as "you", never about them
        if (!MEI_SC.articulator!.confusion!.terms.some((t) => h.term && t.toLowerCase() === h.term.toLowerCase())) noPronoun(h.explain);
      }
      noPronoun(noteFor(FILE, r, ["ONT"], false, "bit_technical"));
    }
    noPronoun(FILE.copy.notes.lowered.replace("{name}", "Mei Ling"));
  });
});

describe("versions and the recommendation", () => {
  const run = (text: string, r = reader(), art = MEI_SC.articulator) => ruleCheck(text, FILE, r, art).check;

  it("uses the canned versions for the demo draft, in order, with spaces and quote marks normalised", () => {
    const c = run(DEMO);
    expect(c.versions.map((v) => v.style)).toEqual(["simpler", "warmer", "shorter", "bm"]);
    expect(c.versions[0].text).toBe(MEI_SC.articulator!.versions!.simpler);
    expect(c.recommended).toBe("simpler");
    expect(run(`  ${DEMO.replace(/’/g, "'")}  `).versions).toHaveLength(4);
    expect(run(DEMO.replace("OLT", "SSID")).versions.map((v) => v.style)).not.toContain("bm");
  });

  it("simpler replaces terms with plain words, splits long sentences, and adds the opener only when the mood calls for it", () => {
    expect(simplerText("The ONT is slow.", FILE, reader(), false)).toBe("The white fibre box is slow.");
    expect(simplerText("Your PPPoE is wrong. Reset your PPPoE.", FILE, reader(), false)).toBe("Your internet login is wrong. Reset your internet login.");
    expect(simplerText("ONT lights are red.", FILE, reader(), false)).toBe("The white fibre box lights are red.");
    expect(simplerText("The ONT is slow.", FILE, reader())).toBe("Sorry about this, Mei Ling. The white fibre box is slow.");
    expect(simplerText("Sorry, the ONT is slow.", FILE, reader())).toBe("Sorry, the white fibre box is slow.");
    expect(simplerText("The ONT is slow.", FILE, reader({ emotion: "Neutral" }))).toBe("The white fibre box is slow.");
    const long = "Our team has checked your line carefully this morning and the results are in, so a visit is needed; we will book it for you today.";
    expect(simplerText(long, FILE, reader({ emotion: "Neutral" }), false)).toBe("Our team has checked your line carefully this morning and the results are in. So a visit is needed. We will book it for you today.");
    expect(simplerText("The ONT is slow.", FILE, reader({ name: "the Customer", masked: true }))).toBe("Sorry about this. The white fibre box is slow.");
  });

  it("warmer adds the opener unless the draft already opens warmly; shorter keeps two sentences or drops fillers; neither equals the draft", () => {
    const c = run("Your latency is high. A visit is booked. It is for tomorrow. Please wait.");
    expect(c.versions.find((v) => v.style === "warmer")!.text).toBe("Sorry about this, Mei Ling. Your latency is high. A visit is booked. It is for tomorrow. Please wait.");
    expect(c.versions.find((v) => v.style === "shorter")!.text).toBe("Your latency is high. A visit is booked.");
    expect(run("Thanks for waiting. Your ONT is slow.").versions.map((v) => v.style)).toEqual(["simpler"]);
    expect(run("Kindly note that your ONT is slow.").versions.find((v) => v.style === "shorter")!.text).toBe("Your ONT is slow.");
    for (const v of c.versions) expect(v.text).not.toBe("Your latency is high. A visit is booked. It is for tomorrow. Please wait.");
    expect(c.versions.map((v) => v.style)).not.toContain("bm");
  });

  it("recommends simpler for hard words, else shorter for a long draft, else warmer; and nothing for an easy draft", () => {
    expect(run("Your ONT is slow. A visit is booked. It is for tomorrow.").recommended).toBe("simpler");
    const long = `${"We have looked at everything we can see on your line today and ".repeat(2)}we think a technician should visit tomorrow.`;
    expect(run(long).recommended).toBe("simpler");
    const longThree = `${long} ${long} ${long}`;
    expect(run(longThree).recommended).toBe("shorter");
    expect(run("A visit is booked for tomorrow.").recommended).toBeNull();
    expect(run("A visit is booked for tomorrow.").versions).toEqual([]);
  });

  it("writes only the rule-based style when the scenario has no articulator block", () => {
    const c = ruleCheck("Your ONT needs a reset.", FILE, reader(), undefined).check;
    expect(c.versions.map((v) => v.style)).toEqual(["simpler", "warmer"]);
    expect(ArticulatorCheck.safeParse(c).success).toBe(true);
  });
});

describe("verdicts and hints", () => {
  it("reads confusion before understood, on whole words", () => {
    expect(verdictOf("Sorry, what is an ONT? I don’t understand.", FILE)).toBe("not_understood");
    expect(verdictOf("OK. It happens around 8 pm every night.", FILE)).toBe("understood");
    expect(verdictOf("Finally. Thank you for not making me explain it all again.", FILE)).toBe("understood");
    expect(verdictOf("ok but what is this?", FILE)).toBe("not_understood");
    expect(verdictOf("Tak faham la", FILE)).toBe("not_understood");
    expect(verdictOf("It is token ring", FILE)).toBeNull();
    expect(verdictOf("My phone is broken", FILE)).toBeNull();
  });

  it("names the term the customer asked about, else the first one, else none; the scenario's explain text wins for its own terms", () => {
    const art = MEI_SC.articulator;
    const agent = "Your PPPoE failed at the OLT, so I booked a visit.";
    expect(hintFor(agent, "what is OLT?", FILE, reader(), art)).toMatchObject({ term: "OLT", text: "Airis: Mei Ling didn’t follow “OLT”", explain: art!.confusion!.explain });
    const other = hintFor(agent, "what is PPPoE?", FILE, reader(), undefined);
    expect(other.term).toBe("PPPoE");
    expect(other.explain).toBe("Sorry, my mistake. PPPoE means your internet login. Your internet login failed at our fibre exchange, so I booked a visit.");
    expect(hintFor(agent, "huh", FILE, reader(), undefined).term).toBe("PPPoE");
    const none = hintFor("A visit is booked.", "huh", FILE, reader(), undefined);
    expect(none).toMatchObject({ term: null, text: "Airis: Mei Ling didn’t follow the last reply" });
    expect(none.explain).toBe("Sorry, my mistake. A visit is booked.");
  });

  it("lowers one step at a time and stops at very simple", () => {
    expect(lowerLevel(FILE, "technical")).toBe("everyday");
    expect(lowerLevel(FILE, "everyday")).toBe("very_simple");
    expect(lowerLevel(FILE, "very_simple")).toBe("very_simple");
  });
});

const h = useWorkbenchApp();
const { post, say } = h;
const check = async (text: string, id = MEI) => (await h.check(id, text)).json();
const messages = async () => (await h.chat(MEI)).messages;
const aiRows = () => h.app.ctx.db.select().from(schema.aiUsage).all();

/** Mei Ling at the step where the agent answers after "OK. It happens around 8 pm every night." (step 2 complete). */
async function atTechnicalReply() {
  await h.online();
  await say(PHONES.meiLing, "My home WiFi keeps dropping every evening. I already restarted the router.");
  await say(PHONES.meiLing, "Yes, still here.");
  const first = await post(`/v1/chats/${MEI}/messages`, { text: "You won’t need to repeat anything, Mei Ling. I have your chat, your email and the earlier ticket. I’m running a line check now." });
  expect(first.statusCode).toBe(200);
  await h.app.ctx.engine.settled();
  await say(PHONES.meiLing, "OK. It happens around 8 pm every night.");
}

describe("the draft check", () => {
  it("returns the articulator block with the canned versions for the demo draft, and audits the flag once per draft", async () => {
    await atTechnicalReply();
    const r = await check(DEMO);
    const a = ArticulatorCheck.parse(r.articulator);
    expect(a).toMatchObject({ fit: "hard", label: "Hard to Follow for Mei Ling", recommended: "simpler", hardWords: ["OLT", "optical attenuation", "ONT", "FTTH", "field engineer"] });
    expect(a.versions[0]).toEqual({ style: "simpler", text: MEI_SC.articulator!.versions!.simpler });
    await check(DEMO);
    await check(`${DEMO} `.replace("tomorrow", "Friday"));
    expect(h.audits("articulator.draft_flagged")).toHaveLength(2);
    expect(JSON.stringify(h.audits("articulator.draft_flagged").map((x) => x.payload))).not.toContain("OLT");
    expect((await check("A technician will visit tomorrow.")).articulator).toMatchObject({ fit: "easy", versions: [], recommended: null });
    expect(h.audits("articulator.draft_flagged")).toHaveLength(2);
  });

  it("makes no model call for the articulator on the Mock provider (no articulate rows; the message check is the only call)", async () => {
    await atTechnicalReply();
    const before = aiRows().length;
    await check(DEMO);
    await check("Your PPPoE and DNS are wrong, so I will reset them.");
    const rows = aiRows().slice(before);
    expect(rows.map((x) => x.task)).toEqual(["message_check", "message_check"]);
    expect(aiRows().some((x) => x.task === "articulate")).toBe(false);
    expect(h.app.ctx.ai.provider).toBe("mock");
  });

  it("answers on the advise route while the agent types, from the rules alone: no model call, even on the real provider", async () => {
    await atTechnicalReply();
    const calls: string[] = [];
    const model: AirisModel = {
      provider: "anthropic",
      model: "stub-model",
      async run(task, _input, schema) {
        calls.push(task);
        return { output: schema.parse({ versions: [] }), confidence: 0.95, model: "stub-model", tokensIn: 1, tokensOut: 1, costRm: 0.001, latencyMs: 1 };
      },
    };
    h.app.ctx.ai = new AiService(h.app.ctx.db, { primary: model, reference: model }, 0.8);
    const before = aiRows().length;
    const advise = async (text: string) => {
      const res = await post(`/v1/chats/${MEI}/messages/advise`, { text });
      expect(res.statusCode).toBe(200);
      return res.json();
    };
    const demo = ArticulatorCheck.parse((await advise(DEMO)).articulator);
    expect(demo).toMatchObject({ fit: "hard", recommended: "simpler" });
    expect(demo.versions[0]).toEqual({ style: "simpler", text: MEI_SC.articulator!.versions!.simpler });
    const own = ArticulatorCheck.parse((await advise("Your PPPoE and DNS are wrong, so I will reset them.")).articulator);
    expect(own.versions.map((v) => v.style)).toContain("simpler");
    expect((await advise("A technician will visit tomorrow.")).articulator).toMatchObject({ fit: "easy", versions: [] });
    expect(calls).toEqual([]);
    expect(aiRows().length).toBe(before);
    expect(h.audits("articulator.draft_flagged")).toHaveLength(2);
    await advise(DEMO);
    expect(h.audits("articulator.draft_flagged")).toHaveLength(2);
  });

  it("works with Wi-Fi off", async () => {
    await atTechnicalReply();
    const real = globalThis.fetch;
    globalThis.fetch = (() => Promise.reject(new Error("offline"))) as typeof fetch;
    try {
      expect((await check(DEMO)).articulator.fit).toBe("hard");
    } finally {
      globalThis.fetch = real;
    }
  });

  it("is null when the chat has no scenario reader", async () => {
    await h.online();
    await post("/v1/channels/whatsapp/webhook", waPayload(PHONES.priya, "Hello"));
    await h.app.ctx.engine.settled();
    expect((await check("Your ONT is slow.", "C-1004")).articulator).toMatchObject({ fit: "bit_technical", label: "A Bit Technical for the Customer" });
    h.app.ctx.db.update(schema.chats).set({ scenarioId: "adhoc" }).run();
    expect((await check("Your ONT is slow.", "C-1004")).articulator).toBeNull();
  });
});

describe("the Mei Ling flow, by inject", () => {
  it("runs from the technical draft to the explanation, step by step, with every audit written", async () => {
    await atTechnicalReply();
    const stepBefore = h.chatRow(MEI).step;
    // the earlier agent message was followed
    expect((await messages()).find((m) => m.sender === "agent")!.readerVerdict).toBe("understood");

    // 1. the demo draft checks as hard, with a canned simpler version
    const c = ArticulatorCheck.parse((await check(DEMO)).articulator);
    expect(c.fit).toBe("hard");
    expect(c.versions.find((v) => v.style === "simpler")!.text).toBe(MEI_SC.articulator!.versions!.simpler);
    expect((await post(`/v1/chats/${MEI}/articulator/keep`, { draftHash: c.draftHash })).json()).toEqual({ ok: true });

    // 2. sending it does not advance the step
    const sent = await post(`/v1/chats/${MEI}/messages`, { text: DEMO });
    expect(sent.statusCode).toBe(200);
    await h.app.ctx.engine.settled();
    expect(h.chatRow(MEI).step).toBe(stepBefore);
    expect(sent.json().message.tag).toBe("Passed by Airis");
    expect(JSON.parse(h.chatRow(MEI).state).articulator.pendingConfusion).toMatchObject({ messageId: sent.json().message.id });

    // 3. articulator-turn gives the confused reply, and changes nothing
    const turn = SimulatorArticulatorTurn.parse((await h.app.inject(`/v1/simulator/chats/${MEI}/articulator-turn`)).json());
    expect(turn).toEqual({ action: "confused", text: "Sorry, what is an ONT? I don’t understand." });
    expect(SimulatorArticulatorTurn.parse((await h.app.inject(`/v1/simulator/chats/${MEI}/articulator-turn`)).json()).action).toBe("confused");

    // 4. posting that reply: not understood, the hint with the explain text, and the level lowered to very simple
    expect((await h.panel(MEI)).reader!.words).toMatchObject({ level: "everyday", lowered: null });
    await say(PHONES.meiLing, turn.action === "confused" ? turn.text : "");
    const msgs = await messages();
    const confusedAgent = msgs.find((m) => m.id === sent.json().message.id)!;
    expect(confusedAgent.readerVerdict).toBe("not_understood");
    const customer = msgs.at(-1)!;
    expect(customer.articulatorHint).toEqual({ term: "ONT", text: "Airis: Mei Ling didn’t follow “ONT”", explain: MEI_SC.articulator!.confusion!.explain });
    const panel = await h.panel(MEI);
    expect(panel.reader).toMatchObject({
      name: "Mei Ling",
      words: { level: "very_simple", label: "Very simple", advice: "No tech words at all", lowered: { note: "Mei Ling asked “Sorry, what is an ONT?”, so Airis now flags any tech word." } },
      mood: { label: "Neutral", advice: "Keep it friendly" },
      language: "English",
      understood: { yes: 1, of: 2 },
    });
    expect(panel.reader!.length).toEqual({ label: "Short", advice: "One step at a time" });
    expect(SimulatorArticulatorTurn.parse((await h.app.inject(`/v1/simulator/chats/${MEI}/articulator-turn`)).json())).toEqual({ action: "none" });
    expect(h.chatRow(MEI).step).toBe(stepBefore);

    // 5. Airis never flags its own Explain Simply text, though it names the ONT; the same words in another draft are still flagged
    const explain = customer.articulatorHint!.explain;
    const flaggedBefore = h.audits("articulator.draft_flagged").length;
    expect((await check(explain)).articulator).toMatchObject({ fit: "easy", hardWords: [], versions: [], recommended: null });
    expect((await check(`${explain} Thanks.`)).articulator).toMatchObject({ fit: "bit_technical", hardWords: ["ONT"] });
    expect(h.audits("articulator.draft_flagged")).toHaveLength(flaggedBefore + 1);

    // 6. sending the explain text with `articulated`: tagged, and the step advances
    const second = await post(`/v1/chats/${MEI}/messages`, { text: explain, articulated: { style: "explain" } });
    expect(second.statusCode).toBe(200);
    await h.app.ctx.engine.settled();
    expect(second.json().message.tag).toBe("Adjusted by Articulator AI");
    expect(h.chatRow(MEI).step).toBe(stepBefore + 1);
    expect(h.audits("articulator.version_used").map((a) => JSON.parse(a.payload!).style)).toEqual(["explain"]);

    // 7. the scripted reply makes it understood
    await say(PHONES.meiLing, "Finally. Thank you for not making me explain it all again.");
    const after = await messages();
    expect(after.find((m) => m.id === second.json().message.id)!.readerVerdict).toBe("understood");
    expect((await h.panel(MEI)).reader!.understood).toEqual({ yes: 2, of: 3 });

    // 8. every audit is written (two flags: the technical draft and the explain text with a word added)
    for (const [action, n] of [["articulator.draft_flagged", 2], ["articulator.version_used", 1], ["articulator.version_kept", 1], ["articulator.reply_understood", 2], ["articulator.reply_not_understood", 1], ["articulator.level_lowered", 1]] as const) expect([action, h.audits(action).length]).toEqual([action, n]);
    expect(JSON.parse(h.audits("articulator.level_lowered")[0].payload!)).toEqual({ from: "everyday", to: "very_simple" });
    const q = ArticulatorQuality.parse((await h.app.inject("/v1/quality/articulator")).json());
    expect(q).toMatchObject({ flagged: 2, used: 1, kept: 1, understood: 2, notUnderstood: 1, explained: 1 });
  });

  it("is confused once only: a second technical reply advances the step as normal", async () => {
    await atTechnicalReply();
    const step = h.chatRow(MEI).step;
    await post(`/v1/chats/${MEI}/messages`, { text: DEMO });
    await say(PHONES.meiLing, "Sorry, what is an ONT? I don’t understand.");
    await post(`/v1/chats/${MEI}/messages`, { text: "The ONT will be checked tomorrow." });
    await h.app.ctx.engine.settled();
    expect(h.chatRow(MEI).step).toBe(step + 1);
    expect(JSON.parse(h.chatRow(MEI).state).articulator.pendingConfusion).toBeNull();
  });

  it("tags only an offered version or the explain text; any other text is a normal reply with no audit", async () => {
    await atTechnicalReply();
    const c = ArticulatorCheck.parse((await check("Your PPPoE and DNS are wrong, so I will reset them.")).articulator);
    const v = c.versions.find((x) => x.style === "simpler")!;
    const edited = await post(`/v1/chats/${MEI}/messages`, { text: `${v.text} Edited.`, articulated: { style: "simpler" } });
    expect(edited.json().message.tag).toBe("Passed by Airis");
    expect(h.audits("articulator.version_used")).toHaveLength(0);
    const used = await post(`/v1/chats/${MEI}/messages`, { text: v.text, articulated: { style: "simpler" } });
    expect(used.json().message.tag).toBe("Adjusted by Articulator AI");
    const noFlag = await post(`/v1/chats/${MEI}/messages`, { text: v.text });
    expect(noFlag.json().message.tag).not.toBe("Adjusted by Articulator AI");
    expect(h.audits("articulator.version_used").map((a) => JSON.parse(a.payload!).style)).toEqual(["simpler"]);
  });
});

describe("the feedback rules", () => {
  it("skips identity answers, a message with a verdict already, and a chat with no agent message before", async () => {
    await h.online();
    await say(PHONES.meiLing, "Hello, OK");
    expect(h.audits("articulator.reply_understood")).toHaveLength(0);
    await say(PHONES.meiLing, "Yes, still here.");
    await post(`/v1/chats/${MEI}/messages`, { text: "I am checking your line now." });
    await say(PHONES.meiLing, "[Answer: ok]");
    expect(h.audits("articulator.reply_understood")).toHaveLength(0);
    await say(PHONES.meiLing, "Got it, thanks");
    await say(PHONES.meiLing, "Huh? what does that mean");
    expect(h.audits("articulator.reply_understood")).toHaveLength(1);
    expect(h.audits("articulator.reply_not_understood")).toHaveLength(0);
    expect((await messages()).filter((m) => m.readerVerdict)).toHaveLength(1);
  });

  it("lowers the level one step per confusion and never below very simple; the hint falls back when no term is named", async () => {
    await h.online();
    await say(PHONES.meiLing, "Hello");
    await say(PHONES.meiLing, "Yes, still here.");
    await post(`/v1/chats/${MEI}/messages`, { text: "I am checking your line now." });
    await say(PHONES.meiLing, "huh? " + "x".repeat(120));
    let m = (await messages()).at(-1)!;
    expect(m.articulatorHint).toMatchObject({ term: null, text: "Airis: Mei Ling didn’t follow the last reply" });
    expect((await h.panel(MEI)).reader!.words.level).toBe("very_simple");
    const quote = JSON.parse(h.chatRow(MEI).state).articulator.lowered[0].quote as string;
    expect(quote).toHaveLength(80);
    await post(`/v1/chats/${MEI}/messages`, { text: "I have checked your line again." });
    await say(PHONES.meiLing, "huh again");
    m = (await messages()).at(-1)!;
    expect(m.articulatorHint).not.toBeNull();
    expect(h.audits("articulator.reply_not_understood")).toHaveLength(2);
    expect(h.audits("articulator.level_lowered")).toHaveLength(1);
    expect((await h.panel(MEI)).reader!.words.level).toBe("very_simple");
  });

  it("reader card counts customer messages without identity answers, and has no mood row without advice", async () => {
    await h.online();
    await say(PHONES.meiLing, "Hello there");
    await say(PHONES.meiLing, "[Answer: postcode]");
    const r = (await h.panel(MEI)).reader!;
    expect(r.fromMessages).toBe(1);
    expect(r.understood).toEqual({ yes: 0, of: 0 });
    h.app.ctx.db.update(schema.chats).set({ emotion: "Happy" }).run();
    expect((await h.panel(MEI)).reader!.mood).toBeNull();
  });

  it("a masked name reads as the Customer, and nothing masked is revealed", async () => {
    await h.online();
    await say(PHONES.meiLing, "Hello there");
    h.app.ctx.db.update(schema.customers).set({ nameMasked: "M••• T." }).run();
    const r = (await h.panel(MEI)).reader!;
    expect(r.name).toBe("the Customer");
    expect(JSON.stringify(r)).not.toContain("Tan");
    expect((await check("Your ONT is slow.")).articulator.label).toBe("A Bit Technical for the Customer");
  });
});

describe("Keep Mine, the demo draft and the 403", () => {
  it("keep audits version_kept and refuses an ended chat; the chat detail carries the demo draft only where the scenario has one", async () => {
    await atTechnicalReply();
    expect((await h.chat(MEI)).articulatorDemoDraft).toBe(DEMO);
    expect((await post(`/v1/chats/${MEI}/articulator/keep`, { draftHash: draftHash(DEMO) })).statusCode).toBe(200);
    expect((await post(`/v1/chats/${MEI}/articulator/keep`, {})).statusCode).toBe(400);
    expect(h.audits("articulator.version_kept")).toHaveLength(1);
    await post("/v1/channels/whatsapp/webhook", waPayload(PHONES.nadia, "Hello", "nd-1"));
    expect((await h.app.inject({ method: "GET", url: "/v1/chats/C-1001" })).json().articulatorDemoDraft).toBeNull();
  });

  it("blocks the articulator-turn route in Live Production, with or without a session", async () => {
    const app = await makeTestApp({ LIVE_PRODUCTION_ENABLED: "true", AIRIS_AUTO_DELAY_MS: 0 });
    try {
      await app.inject({ method: "POST", url: "/v1/agents/chiew/status", payload: { status: "available" } });
      await app.inject({ method: "POST", url: "/v1/channels/whatsapp/webhook", payload: waPayload(PHONES.meiLing, "Hello", "lp-1") });
      await app.ctx.engine.settled();
      const token = app.ctx.sessions.create("chiew", "production", "ewallet").token;
      const url = `/v1/simulator/chats/${MEI}/articulator-turn`;
      expect((await app.inject({ url, headers: ANONYMOUS })).statusCode).toBe(401);
      expect((await app.inject({ method: "GET", url, headers: { ...ANONYMOUS, authorization: `Bearer ${token}` } })).statusCode).toBe(403);
    } finally {
      await app.close();
    }
  });

  it("answers none for an unknown chat with 404", async () => {
    expect((await h.app.inject("/v1/simulator/chats/C-9999/articulator-turn")).statusCode).toBe(404);
  });
});

describe("the real provider's articulate task", () => {
  it("is metered and cached by analysis version and draft hash, falls back to the rules on a failed call, and skips canned drafts", async () => {
    await atTechnicalReply();
    const calls: unknown[] = [];
    let ok = true;
    const model: AirisModel = {
      provider: "anthropic",
      model: "stub-model",
      async run(task, input, schema) {
        calls.push([task, input]);
        if (task === "message_check") return { output: schema.parse({ result: "passed" }), confidence: 0.98, model: "stub-model", tokensIn: 10, tokensOut: 2, costRm: 0, latencyMs: 1 };
        const output = ok ? { versions: [{ style: "simpler", text: "Your internet login needs a reset, so I will do it now." }, { style: "bm", text: "Log masuk internet anda perlu ditetapkan semula." }, { style: "shorter", text: "Your PPPoE and DNS are wrong, so I will reset them." }] } : { versions: [] };
        return { output: schema.parse(output), confidence: ok ? 0.95 : 0, model: "stub-model", tokensIn: 100, tokensOut: 40, costRm: 0.001, latencyMs: 5 };
      },
    };
    h.app.ctx.ai = new AiService(h.app.ctx.db, { primary: model, reference: model }, 0.8);
    const draft = "Your PPPoE and DNS are wrong, so I will reset them.";
    const res = await check(draft);
    const first = ArticulatorCheck.parse(res.articulator);
    expect(first.versions.map((v) => v.style)).toEqual(["simpler", "bm"]);
    expect(first.recommended).toBe("simpler");
    expect(calls.map((c) => (c as unknown[])[0])).toEqual(["message_check", "articulate"]);
    expect(JSON.stringify(calls[1])).not.toContain("Tan");
    const second = ArticulatorCheck.parse((await check(draft)).articulator);
    expect(second.versions).toEqual(first.versions);
    expect(calls.filter((c) => (c as unknown[])[0] === "articulate")).toHaveLength(1);
    expect(h.audits("ai.cache_hit").filter((a) => JSON.parse(a.payload!).task === "articulate")).toHaveLength(1);
    expect(aiRows().filter((r) => r.task === "articulate").map((r) => r.cacheHit)).toEqual([false, true]);
    // the canned demo draft never asks the model
    await check(DEMO);
    expect(calls.filter((c) => (c as unknown[])[0] === "articulate")).toHaveLength(1);
    // a failed call: the rules answer
    ok = false;
    const fallback = ArticulatorCheck.parse((await check("Your FUP and MNP are done, so I will confirm.")).articulator);
    expect(fallback.versions.map((v) => v.style)).toContain("simpler");
  });
});

describe("state and old rows", () => {
  it("reads a chat whose state predates the articulator", async () => {
    await h.online();
    await say(PHONES.meiLing, "Hello");
    const row = h.chatRow(MEI);
    const old = JSON.parse(row.state);
    delete old.articulator;
    h.app.ctx.db.update(schema.chats).set({ state: JSON.stringify(old) }).run();
    expect((await h.panel(MEI)).reader!.fromMessages).toBe(1);
    expect(h.app.ctx.db.select({ n: sql<number>`count(*)` }).from(schema.chats).get()!.n).toBeGreaterThan(0);
  });
});

describe("the simulator process and a confused customer", () => {
  it("says it did not follow once, holds the scripted line, and answers the explanation with the scripted reply", async () => {
    await h.online();
    await h.app.listen({ port: 0, host: "127.0.0.1" });
    const base = `http://127.0.0.1:${(h.app.server.address() as { port: number }).port}`;
    const sim = createSimulator({ apiUrl: base, key: () => TEST_SIMULATOR_KEY, timings: { arrivalMs: 100000, replyMinMs: 30, replyMaxMs: 30, gapMs: 5, reconnectMs: 50 } });
    await sim.start();
    await say(PHONES.meiLing, "My home WiFi keeps dropping every evening. I already restarted the router.");
    const until = async (cond: () => boolean | Promise<boolean>, label: string) => {
      const end = Date.now() + 8000;
      while (Date.now() < end) {
        if (await cond()) return;
        await new Promise((r) => setTimeout(r, 20));
      }
      throw new Error(`timed out waiting for ${label}`);
    };
    const customerLines = async () => (await messages()).filter((m) => m.sender === "customer").map((m) => m.text);
    try {
      await until(async () => (await customerLines()).includes("Yes, still here."), "the pulse check reply");
      await post(`/v1/chats/${MEI}/messages`, { text: "You won’t need to repeat anything, Mei Ling. I have your chat, your email and the earlier ticket. I’m running a line check now." });
      await until(async () => (await customerLines()).includes("OK. It happens around 8 pm every night."), "the step 2 reply");
      await post(`/v1/chats/${MEI}/messages`, { text: DEMO });
      await until(async () => (await customerLines()).includes("Sorry, what is an ONT? I don’t understand."), "the confused reply");
      await new Promise((r) => setTimeout(r, 300));
      expect(await customerLines()).not.toContain("Finally. Thank you for not making me explain it all again.");
      const hint = (await messages()).at(-1)!.articulatorHint!;
      await post(`/v1/chats/${MEI}/messages`, { text: hint.explain, articulated: { style: "explain" } });
      await until(async () => (await customerLines()).includes("Finally. Thank you for not making me explain it all again."), "the scripted reply");
      expect((await customerLines()).filter((t) => t.startsWith("Sorry, what is an ONT"))).toHaveLength(1);
      await until(async () => (await h.panel(MEI)).reader!.understood.yes === 2, "the verdicts");
    } finally {
      sim.stop();
    }
  }, 30000);
});

describe("the simulator process with Live Production switched on", () => {
  it("still plays the confused customer: the simulator's key opens the demo controls, and nobody gets 401", async () => {
    const app = await makeTestApp({ AIRIS_AUTO_DELAY_MS: 0, LIVE_PRODUCTION_ENABLED: "true", LIVE_USERNAME: "demo-owner", LIVE_PASSWORD_HASH: hashPassword("test-throwaway-password") });
    try {
      // A request with neither the simulator's key nor a session is refused before the route runs.
      expect((await app.inject({ url: `/v1/simulator/chats/${MEI}/articulator-turn`, headers: ANONYMOUS })).statusCode).toBe(401);
      const token = (await app.inject({ method: "POST", url: "/v1/auth/demo", payload: { mode: "simulator" } })).json().token as string;
      const headers = { authorization: `Bearer ${token}` };
      const p = (url: string, payload?: object) => app.inject({ method: "POST", url, payload, headers });
      const lines = async () => ((await app.inject({ url: `/v1/chats/${MEI}`, headers })).json().messages as Array<{ sender: string; text: string }>).filter((m) => m.sender === "customer").map((m) => m.text);
      const until = async (text: string) => {
        const end = Date.now() + 8000;
        while (Date.now() < end) {
          if ((await lines()).includes(text)) return;
          await new Promise((r) => setTimeout(r, 20));
        }
        throw new Error(`timed out waiting for “${text}”`);
      };
      await p("/v1/agents/chiew/status", { status: "available" });
      await app.listen({ port: 0, host: "127.0.0.1" });
      const base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
      const sim = createSimulator({ apiUrl: base, key: () => TEST_SIMULATOR_KEY, timings: { arrivalMs: 100000, replyMinMs: 30, replyMaxMs: 30, gapMs: 5, reconnectMs: 50 } });
      await sim.start();
      try {
        await p("/v1/channels/whatsapp/webhook", waPayload(PHONES.meiLing, "My home WiFi keeps dropping every evening. I already restarted the router."));
        await until("Yes, still here.");
        await p(`/v1/chats/${MEI}/messages`, { text: "You won’t need to repeat anything, Mei Ling. I have your chat, your email and the earlier ticket. I’m running a line check now." });
        await until("OK. It happens around 8 pm every night.");
        await p(`/v1/chats/${MEI}/messages`, { text: DEMO });
        await until("Sorry, what is an ONT? I don’t understand.");
      } finally {
        sim.stop();
      }
    } finally {
      await app.close();
    }
  }, 30000);
});

describe("a held reply keeps the Articulator AI tag when it was sent as an offered version", () => {
  it("tags a single held part, but a merged delivery keeps its Replies Sent as 1 tag", async () => {
    const app = await makeTestApp({ AIRIS_AUTO_DELAY_MS: 0, REPLY_CONSOLIDATION: "on", REPLY_CONSOLIDATION_MODE: "hold" });
    try {
      const p = (url: string, payload?: object) => app.inject({ method: "POST", url, payload });
      await p("/v1/agents/chiew/status", { status: "available" });
      await p("/v1/channels/whatsapp/webhook", waPayload(PHONES.meiLing, "My home WiFi keeps dropping every evening.", "hh-1"));
      await app.ctx.engine.settled();
      const c = ArticulatorCheck.parse((await p(`/v1/chats/${MEI}/messages/check`, { text: "Your PPPoE and DNS are wrong, so I will reset them." })).json().articulator);
      const v = c.versions.find((x) => x.style === "simpler")!;
      const held = await p(`/v1/chats/${MEI}/messages`, { text: v.text, articulated: { style: "simpler" } });
      expect(held.json().consolidation.status).toBe("held");
      const sent = await p(`/v1/chats/${MEI}/hold/send`);
      expect(sent.json().message.tag).toBe("Adjusted by Articulator AI");

      const c2 = ArticulatorCheck.parse((await p(`/v1/chats/${MEI}/messages/check`, { text: "Your FUP and MNP are done, so I will confirm it." })).json().articulator);
      // Fair usage and number transfer are off this WiFi case: response validation warns on relevance, so the agent acknowledges it.
      await p(`/v1/chats/${MEI}/messages`, { text: c2.versions.find((x) => x.style === "simpler")!.text, articulated: { style: "simpler" }, acknowledgeWarnings: true });
      await p(`/v1/chats/${MEI}/messages`, { text: "Does 10 am to 12 pm work for you?" });
      const merged = await p(`/v1/chats/${MEI}/hold/send`);
      expect(merged.json().message.tag).toMatch(/2 Replies Sent as 1/);
    } finally {
      await app.close();
    }
  });
});
