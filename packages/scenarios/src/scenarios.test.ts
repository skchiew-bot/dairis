import { describe, expect, it } from "vitest";
import { ArticulateFile, ARTICULATE_LANGUAGES, articulateIssues, findText, scriptedAgentTexts, splitSentences, stripWrap, wrapTemplates, ArticulatorFile, ScenarioArticulator, articulatorIssues, findAll, hasPhrase, AccountsFile, airisTextIssues, nextStepMissing, ChatScenario, loadScenarios, reminderNameLeaks, RemindersFile, replyListsOf } from "./index";

describe("scenarios", () => {
  const s = loadScenarios();

  it("loads the four scripted chat scenarios in arrival order, then the on-demand email", () => {
    expect(s.chats.map((c) => c.customer.fullName)).toEqual(["Nadia Aziz", "Tan Mei Ling", "Jason Lim", "Priya Nair", "Arjun Menon"]);
    expect(s.chats.filter((c) => c.arrival === "scripted").map((c) => c.id)).toEqual(["nadia-roaming", "mei-ling-wifi", "jason-sim-abuse", "priya-plan"]);
  });

  it("puts each scenario on its channel: Priya on Live Chat, Arjun by email on demand, the rest on WhatsApp by default", () => {
    expect(s.chats.map((c) => [c.id, c.channel, c.arrival])).toEqual([
      ["nadia-roaming", "whatsapp", "scripted"],
      ["mei-ling-wifi", "whatsapp", "scripted"],
      ["jason-sim-abuse", "whatsapp", "scripted"],
      ["priya-plan", "live_chat", "scripted"],
      ["arjun-itemised-bill", "email", "on_demand"],
    ]);
    const arjun = s.chats.find((c) => c.channel === "email")!;
    expect(arjun.email?.subject).toBe("Itemised bill for November");
    expect(arjun.customer.email).toMatch(/@example\.com$/);
    expect(arjun.customer.nricFull).toMatch(/^\d{6}-(18|19|20)-\d{4}$/);
    expect(arjun.customer.phoneFull).toMatch(/-000 /);
    // No Pulse Check on email, and the thread ends resolved.
    expect(arjun.steps.flatMap((st) => st.messages ?? []).some((m) => /Pulse Check/.test(m.tag ?? ""))).toBe(false);
    expect(arjun.closeLabel).toBe("Chat Closed · Resolved");
    const { channel: _c, arrival: _a, ...rest } = ChatScenario.parse({ ...s.chats[0] });
    expect(ChatScenario.parse(rest)).toMatchObject({ channel: "whatsapp", arrival: "scripted" });
    expect(() => ChatScenario.parse({ ...rest, channel: "facebook" })).toThrow();
  });

  it("sets each customer's reply pace, defaulting to normal, and rejects an unknown pace", () => {
    expect(s.chats.map((c) => [c.customer.fullName, c.customer.replyPace])).toEqual([["Nadia Aziz", "fast"], ["Tan Mei Ling", "normal"], ["Jason Lim", "fast"], ["Priya Nair", "slow"], ["Arjun Menon", "normal"]]);
    const { replyPace: _drop, ...rest } = s.chats[0].customer;
    expect(ChatScenario.shape.customer.parse(rest).replyPace).toBe("normal");
    expect(() => ChatScenario.shape.customer.parse({ ...rest, replyPace: "instant" })).toThrow();
  });

  it("covers new, reopened and follow-up case verdicts", () => {
    expect(s.chats.map((c) => c.caseCheck.verdict)).toEqual(["New Case", "Reopened Case", "Follow-Up on Open Case", "New Case", "New Case"]);
  });

  it("includes the two-warning abuse closure", () => {
    const jason = s.chats.find((c) => c.id === "jason-sim-abuse")!;
    const tags = jason.steps.flatMap((st) => st.messages ?? []).map((m) => m.tag ?? "");
    expect(tags).toContain("Airis to Customer · Respectful Warning 1 of 2");
    expect(tags).toContain("Airis to Customer · Respectful Warning 2 of 2");
    expect(tags).toContain("Airis to Customer · Polite Closure Under Policy");
  });

  it("holds surveys while a case is open and evaluates low scores", () => {
    expect(s.surveys.surveys.filter((x) => x.status === "held")).toHaveLength(2);
    expect(s.surveys.surveys.filter((x) => x.evaluation)).toHaveLength(3);
  });

  it("names every Pulse Check greeting after the signed-in agent, Chiew", () => {
    const greetings = s.chats.flatMap((c) => c.steps.flatMap((st) => st.messages ?? [])).filter((m) => m.tag?.includes("Pulse Check"));
    expect(greetings).toHaveLength(4);
    for (const g of greetings) expect(g.text).toContain("I’m Chiew");
  });
});

describe("gold-cases.yaml", () => {
  const g = loadScenarios().gold;

  it("loads the three people in routing order, with reviewers who take no chats", () => {
    expect(g.staff.map((p) => [p.id, p.permissions.includes("gold_case.review")])).toEqual([["chiew", false], ["aisyah", true], ["rina", true]]);
  });

  it("seeds ten Gold Cases and two playbooks that cite only known Gold Cases", () => {
    expect(g.goldCases.map((c) => c.id)).toEqual(["GC-011", "GC-012", "GC-013", "GC-014", "GC-015", "GC-016", "GC-017", "GC-018", "GC-019", "GC-020"]);
    const ids = new Set(g.goldCases.map((c) => c.id));
    for (const pb of g.playbooks) for (const v of pb.versions) for (const id of v.goldCaseIds) expect(ids.has(id)).toBe(true);
  });

  it("every article a scenario, check or step names exists, and every chat topic is a scenario", () => {
    const articles = new Set(g.knowledgeArticles.map((k) => k.id));
    const scenarios = g.taxonomy.flatMap((c) => c.scenarios);
    for (const s of scenarios) if (s.articleId) expect(articles.has(s.articleId)).toBe(true);
    for (const pb of g.playbooks) for (const v of pb.versions) for (const i of [...v.verify, ...v.steps]) if (i.articleId) expect(articles.has(i.articleId)).toBe(true);
    for (const chat of loadScenarios().chats) for (const id of Object.keys(chat.briefTopics ?? {})) expect(scenarios.some((s) => s.id === id)).toBe(true);
    expect(loadScenarios().chats.find((c) => c.id === "nadia-roaming")?.briefTopics?.["roaming-price-inquiry"]).toBe("Tokyo roaming price inquiry");
  });

  it("uses only taxonomy categories, scenarios and teams", () => {
    const scenarios = new Map(g.taxonomy.flatMap((c) => c.scenarios.map((s) => [s.id, c.id] as const)));
    for (const c of g.goldCases)
      for (const v of c.versions) {
        expect(scenarios.get(v.scenarioId)).toBe(v.categoryId);
        for (const t of v.teamScope) expect(g.teams).toContain(t);
      }
  });

  it("every chat's handover intent maps to one taxonomy scenario", () => {
    const intents = g.taxonomy.flatMap((c) => c.scenarios.flatMap((s) => s.intents));
    for (const chat of loadScenarios().chats) expect(intents).toContain(/Intent: (\S+)/.exec(chat.handoverSummary)![1]);
  });

  it("keeps the historical tickets numbered below the generated ones", () => {
    for (const t of g.historicalTickets) expect(Number(t.id.slice(5))).toBeLessThan(104300);
  });

  describe("reminders.yaml", () => {
    const s = loadScenarios();
    const r = s.reminders;
    it("has at least two regular lines, a final line with {closeIn} and a tag with {number}, {of} and {agent}", () => {
      expect(r.regular.length).toBeGreaterThanOrEqual(2);
      expect(r.final).toContain("{closeIn}");
      for (const p of ["{number}", "{of}", "{agent}"]) expect(r.tag).toContain(p);
    });
    it("never names a scenario customer", () => {
      expect(reminderNameLeaks(r, s.chats)).toEqual([]);
      expect(reminderNameLeaks({ ...r, regular: ["Hi Priya, still there?", r.regular[1]] }, s.chats)).toHaveLength(1);
      expect(reminderNameLeaks({ ...r, closed: "Closed, Nadia Aziz." }, s.chats)).toHaveLength(1);
    });
    it("rejects wording that breaks the rules", () => {
      expect(RemindersFile.safeParse({ ...r, regular: [r.regular[0]] }).success).toBe(false);
      expect(RemindersFile.safeParse({ ...r, final: "No placeholder" }).success).toBe(false);
      expect(RemindersFile.safeParse({ ...r, tag: "Reminder {number}" }).success).toBe(false);
    });
  });

  it("uses only the 9-mood scale in scenario emotions", () => {
    const s = loadScenarios();
    const moods = new Set(["Angry", "Frustrated", "Disappointed", "Concerned", "Neutral", "Reassured", "Satisfied", "Pleased", "Happy"]);
    const used = s.chats.flatMap((c) => c.steps.map((st) => (st.airis as { emotion?: string } | undefined)?.emotion)).filter(Boolean) as string[];
    expect(used.length).toBeGreaterThan(0);
    for (const m of used) expect(moods.has(m)).toBe(true);
  });
});

describe("whatsapp-cost.yaml and the Airis text rules (FR7)", () => {
  const s = loadScenarios();
  const lists = replyListsOf(s.waCost);

  it("loads rates, two numbers, three queues and four periods", () => {
    expect(s.waCost.rateRm).toBe(0.0564);
    expect(s.waCost.businessNumbers.map((n) => n.id)).toEqual(["KM-CARE", "KM-BIZ"]);
    expect(s.waCost.periods.map((p) => p.month)).toEqual(["2026-09", "2026-10", "2026-11", "2026-12"]);
  });

  it("gives Mei Ling and Jason 2 to 3 bundled questions on a step where the agent speaks", () => {
    for (const id of ["mei-ling-wifi", "jason-sim-abuse"]) {
      const sc = s.chats.find((c) => c.id === id)!;
      const withQ = sc.steps.filter((st) => st.bundledQuestions);
      expect(withQ).toHaveLength(1);
      expect(withQ[0].bundledQuestions!.length).toBeGreaterThanOrEqual(2);
      expect(withQ[0].nextAgentAction).toBeTruthy();
    }
  });

  it("gives every scenario open tickets and a last conversation line (FR1)", () => {
    expect(s.chats.map((c) => c.handoverContext.openTickets.map((t) => t.id))).toEqual([[], ["DEMO-103655"], ["DEMO-103402"], [], []]);
    for (const c of s.chats) expect(c.handoverContext.lastConversation.length).toBeGreaterThan(5);
  });

  it("accepts the shipped Airis texts", () => {
    expect(airisTextIssues(s.chats, s.reminders, lists, s.waCost.exceptions)).toEqual([]);
  });

  it("rejects a greeting-only Airis text and a back-to-back Airis pair, but not a pair that carries a link", () => {
    const base = structuredClone(s.chats[0]);
    const step = base.steps.find((st) => (st.messages ?? []).some((m) => m.from === "airis"))!;
    const own = step.messages!.find((m) => m.from === "airis")!;
    step.messages = [{ from: "airis", text: "Hi Nadia, thanks for waiting!" }, own];
    const issues = airisTextIssues([base], s.reminders, lists, s.waCost.exceptions);
    expect(issues.some((i) => i.includes("greeting-only"))).toBe(true);
    expect(issues.some((i) => i.includes("would be merged"))).toBe(true);
    step.messages = [{ from: "airis", text: "Here is the form: https://example.test/form" }, own];
    expect(airisTextIssues([base], s.reminders, lists, s.waCost.exceptions)).toEqual([]);
  });
});

describe("accounts and inquiries (docs/multi-inquiry.md section 2)", () => {
  const s = loadScenarios();
  const everyone = [...s.chats.map((c) => c.customer), ...s.accounts.directory];

  it("gives every account a simulated phone, NRIC, account number and email, and every passport the K0000 form", () => {
    for (const a of everyone) {
      expect(a.phoneFull).toMatch(/-000 /);
      expect(a.nricFull).toMatch(/^\d{6}-(18|19|20)-\d{4}$/);
      expect(a.accountNo).toMatch(/^KM-\d{8}$/);
      expect(a.email).toMatch(/@example\.com$/);
      if (a.passportFull) expect(a.passportFull).toMatch(/^[A-Z]0000\d{4}$/);
    }
    expect(everyone.some((a) => a.passportFull)).toBe(true);
  });

  it("holds the three required directory accounts, with Mei Ling's other line on her own NRIC and Faizal on a different one", () => {
    const by = (no: string) => s.accounts.directory.find((a) => a.accountNo === no)!;
    const meiLing = s.chats.find((c) => c.id === "mei-ling-wifi")!.customer;
    expect(by("KM-30004411")).toMatchObject({ accountName: "Kirana Postpaid 98", phoneFull: "+60 12-000 4411", nricFull: meiLing.nricFull, fullName: "Tan Mei Ling" });
    expect(by("KM-30005521")).toMatchObject({ accountName: "Kirana Postpaid 68", phoneFull: "+60 16-000 5521", nricFull: "870214-18-6621" });
  });

  it("gives every chat an inquiry topic, and Mei Ling and Nadia their another-account line", () => {
    for (const c of s.chats) expect(c.inquiryTopic.length).toBeGreaterThan(0);
    expect(s.chats.find((c) => c.id === "mei-ling-wifi")!.anotherAccount!.text).toContain("012-000 4411");
    expect(s.chats.find((c) => c.id === "nadia-roaming")!.anotherAccount!.text).toContain("016-000 5521");
  });

  it("keeps account numbers, phones and emails unique across chats and the directory", () => {
    for (const key of ["accountNo", "phoneFull", "email"] as const) expect(new Set(everyone.map((a) => a[key])).size).toBe(everyone.length);
  });

  it("names the five topics and cites only known approved articles, Bill Query on the new bill article", () => {
    expect(s.accounts.topics.map((t) => t.name)).toEqual(["Bill Query", "Network", "Roaming", "Plan Change", "Other"]);
    const known = new Set(s.gold.knowledgeArticles.map((k) => k.id));
    for (const t of s.accounts.topics) if (t.articleId) expect(known.has(t.articleId)).toBe(true);
    const bill = s.gold.knowledgeArticles.find((k) => k.id === s.accounts.topics[0].articleId)!;
    expect(bill.title).toBe("Reading Your Postpaid Bill");
    expect(s.accounts.simulatorAnswers).toHaveLength(3);
  });

  it("rejects values that break the simulated-data rules", () => {
    const first = structuredClone(s.accounts);
    const bad = (patch: Partial<(typeof first.directory)[number]>) => AccountsFile.safeParse({ ...first, directory: [{ ...first.directory[0], ...patch }, ...first.directory.slice(1)] }).success;
    expect(bad({})).toBe(true);
    expect(bad({ phoneFull: "+60 12-345 4411" })).toBe(false);
    expect(bad({ nricFull: "950611-14-5084" })).toBe(false);
    expect(bad({ passportFull: "K12344120" })).toBe(false);
    expect(bad({ email: "a@gmail.com" })).toBe(false);
    expect(bad({ accountNo: "KM-123" })).toBe(false);
    expect(AccountsFile.safeParse({ ...first, simulatorAnswers: ["one", "two", "three"] }).success).toBe(false);
    expect(AccountsFile.safeParse({ ...first, verifyQuestion: "No placeholders" }).success).toBe(false);
    const customer = s.chats[0].customer;
    for (const patch of [{ accountNo: "30004411" }, { email: "x@example.org" }, { passportFull: "K9999" }]) expect(ChatScenario.shape.customer.safeParse({ ...customer, ...patch }).success).toBe(false);
  });
});

describe("articulator.yaml (docs/articulator.md section 2)", () => {
  const s = loadScenarios();
  const a = s.articulator;

  it("holds the three levels low to high, the three length bands and a mood line for every emotion a scenario uses", () => {
    expect(a.levels.map((l) => [l.id, l.label, l.advice])).toEqual([["very_simple", "Very simple", "No tech words at all"], ["everyday", "Everyday", "No tech terms"], ["technical", "Technical", "Tech terms are fine"]]);
    expect(a.lengthBands.map((b) => [b.upTo ?? null, b.label, b.advice])).toEqual([[12, "Short", "One step at a time"], [30, "Medium", "Two or three steps"], [null, "Detailed", "Full detail is fine"]]);
    const used = new Set(s.chats.flatMap((c) => c.steps.map((st) => (st.airis as { emotion?: string } | undefined)?.emotion)).filter(Boolean));
    for (const e of used) expect(a.moodAdvice[e as string], e as string).toBeTruthy();
    expect(a.moodAdvice.Frustrated).toBe("Start with a sorry");
  });

  it("holds about twenty glossary terms with plain words, matched on whole words", () => {
    expect(a.glossary).toHaveLength(20);
    expect(a.glossary.find((g) => g.term === "ONT")!.plain).toBe("the white fibre box");
    expect(findAll("Reset the ONT and the FONT", a.glossary.map((g) => g.term)).map((f) => f.term)).toEqual(["ONT"]);
    expect(hasPhrase("Sorry, what is an ONT?", a.confusionPhrases)).toBe(true);
    expect(hasPhrase("Finally. Thank you", a.understoodPhrases)).toBe(true);
  });

  it("opens by emotion, with a default, and keeps the fit thresholds", () => {
    expect(a.warmOpeners.Angry).toBe("Sorry about this, {name}.");
    expect(a.warmOpeners.default).toBe("Thanks for waiting, {name}.");
    expect(a.fit).toEqual({ hardAt: 2, longSentenceWords: 25 });
    expect(a.fillers).toContain("for your information,");
  });

  it("rejects a file with a missing default opener or too few glossary terms", () => {
    const { default: _d, ...openers } = a.warmOpeners;
    expect(() => ArticulatorFile.parse({ ...a, warmOpeners: openers })).toThrow();
    expect(() => ArticulatorFile.parse({ ...a, glossary: a.glossary.slice(0, 3) })).toThrow();
  });

  it("Mei Ling's block validates, and a chat without one still loads", () => {
    const mei = s.chats.find((c) => c.id === "mei-ling-wifi")!.articulator!;
    expect(mei.reader).toEqual({ words: "everyday", language: "English" });
    expect(Object.keys(mei.versions!)).toEqual(["simpler", "warmer", "shorter", "bm"]);
    expect(mei.confusion!.terms).toEqual(["ONT", "OLT", "optical attenuation", "FTTH"]);
    expect(mei.demoDraft).toContain("I’ve raised");
    expect(s.chats.filter((c) => !c.articulator)).toHaveLength(4);
  });

  it("validates the block: versions differ from the draft and each other, terms are in the draft, the reply is a confusion phrase", () => {
    const mei = s.chats.find((c) => c.id === "mei-ling-wifi")!.articulator!;
    expect(() => ScenarioArticulator.parse({ ...mei, versions: { ...mei.versions, simpler: mei.demoDraft } })).toThrow(/equals the demoDraft/);
    expect(() => ScenarioArticulator.parse({ ...mei, versions: { ...mei.versions, simpler: mei.demoDraft!.replace(/’/g, "'") } })).toThrow(/equals the demoDraft/);
    expect(() => ScenarioArticulator.parse({ ...mei, versions: { ...mei.versions, shorter: mei.versions!.warmer } })).toThrow(/equals versions/);
    expect(() => ScenarioArticulator.parse({ ...mei, confusion: { ...mei.confusion!, terms: ["PPPoE"] } })).toThrow(/not in the demoDraft/);
    expect(() => ScenarioArticulator.parse({ reader: { words: "everyday" }, versions: mei.versions })).toThrow(/need a demoDraft/);
    expect(() => ScenarioArticulator.parse({ ...mei, reader: { words: "expert" } })).toThrow();
    const bad = { id: "x", articulator: { ...mei, confusion: { ...mei.confusion!, reply: "Thanks, fine." } } };
    expect(articulatorIssues([bad], a)).toEqual(["x: articulator.confusion.reply does not match a confusion phrase"]);
    expect(articulatorIssues([{ id: "mei", articulator: mei }], a)).toEqual([]);
  });

  it("writes the sentences it needs about a reader with no pronoun for the customer", () => {
    const texts = [...Object.values(a.copy.fitLabels), ...Object.values(a.copy.notes), ...Object.values(a.copy.hint), ...Object.values(a.copy.explain), a.copy.adjustedTag];
    for (const t of texts) for (const p of [" her ", " she ", " his ", " he ", " him ", " their "]) expect(` ${t.toLowerCase()} `).not.toContain(p);
  });
});

describe("next-step.yaml and the step nextStep (docs/next-step-audit-trail.md section 1)", () => {
  const s = loadScenarios();
  const withNs = s.chats.flatMap((c) => c.steps.filter((st) => st.nextStep).map((st) => ({ c, st, ns: st.nextStep! })));

  it("loads the rule and its copy", () => {
    expect(s.nextStep.rule).toEqual({ id: "next_step", version: 1, label: "Next Step Rule" });
    expect(s.nextStep.copy.title).toBe("No Next Step");
  });

  it("is on Mei Ling step 2 and Jason step 2 only", () => {
    expect(withNs.map(({ c, st }) => `${c.id}:${st.step}`)).toEqual(["mei-ling-wifi:2", "jason-sim-abuse:2"]);
  });

  it("makes demoDraft plus the verified insert equal the scripted agentDraft, and the demoDraft fails the rule", () => {
    for (const { st, ns } of withNs) {
      expect(`${ns.demoDraft} ${ns.verified.insert}`).toBe(st.agentDraft);
      expect(nextStepMissing(ns.demoDraft, ns)).toBe(true);
      expect(nextStepMissing(st.agentDraft!, ns)).toBe(false);
    }
  });

  it("passes the rule on every Articulator version and the Explain Simply text of those steps", () => {
    for (const { c, ns } of withNs) {
      const a = c.articulator;
      if (!a) continue;
      for (const text of [a.demoDraft, ...Object.values(a.versions ?? {}), a.confusion?.explain]) if (text) expect(nextStepMissing(text, ns)).toBe(false);
    }
  });

  it("invents no delivery date or time: every date and time in the verified text is already in the scenario", () => {
    for (const { c, ns } of withNs) {
      const own = JSON.stringify(c);
      for (const m of `${ns.verified.text} ${ns.verified.insert}`.match(/\b\d{1,2}(?::\d{2})?\s?(?:am|pm)\b|\b\d{1,2} (?:Dec|Jan)\b/gi) ?? []) expect(own.replace(JSON.stringify(ns), "")).toContain(m);
    }
  });

  it("matches whole words, case-blind, and needs every group", () => {
    const ns = { mustMention: [["technician", "engineer"], ["tomorrow", "10 am"]] };
    expect(nextStepMissing("A Technician will come tomorrow.", ns)).toBe(false);
    expect(nextStepMissing("An engineer is booked for 10 AM.", ns)).toBe(false);
    expect(nextStepMissing("A technician will come.", ns)).toBe(true);
    expect(nextStepMissing("Technicians come tomorrow.", ns)).toBe(true);
  });

  it("labels every audit action with a decision, an outcome and a tone", () => {
    expect(Object.keys(s.auditTrail.actions)).toEqual(expect.arrayContaining(["chat.message_sent", "chat.next_step_flagged", "chat.field_revealed", "chat.closed"]));
    expect(s.auditTrail.actions["ai.call"]).toBeUndefined();
  });
});

describe("articulate.yaml (docs/articulate-button.md section 2)", () => {
  const s = loadScenarios();
  const a = s.articulate;
  const texts = [...scriptedAgentTexts(s.chats), ...s.kb.articles.map((k) => ({ where: `kb ${k.id}`, text: k.agentAnswer }))];

  it("has three languages, three tones and three levels, each tone in all three languages", () => {
    expect(a.languages.map((l) => [l.id, l.label])).toEqual([["en", "English"], ["bm", "Bahasa Malaysia"], ["zh", "Mandarin"]]);
    expect(a.tones.map((t) => t.label)).toEqual(["Empathetic", "Supportive", "Assertive"]);
    expect(a.levels.map((l) => l.label)).toEqual(["Non-Technical", "Everyday", "Technical"]);
    for (const t of a.tones) for (const l of ARTICULATE_LANGUAGES) expect(t[l].open || t[l].close, `${t.id} ${l}`).toBeTruthy();
  });

  it("gives Bahasa Malaysia and Mandarin plain words for every glossary term", () => {
    for (const g of s.articulator.glossary) expect(a.glossary[g.term], g.term).toMatchObject({ bm: expect.any(String), zh: expect.any(String) });
  });

  it("holds every scripted agent sentence and every Sutera Pay answer, so the offline demo translates them all", () => {
    expect(texts.length).toBeGreaterThan(20);
    expect(articulateIssues(a, s.articulator, texts)).toEqual([]);
    const templates = wrapTemplates(a, s.articulator);
    for (const t of texts) expect(findText(a, stripWrap(t.text, templates)), t.where).not.toBeNull();
  });

  it("makes Mei Ling's technical draft a line with every level", () => {
    const line = a.lines.find((l) => l.technical.en === s.chats.find((c) => c.id === "mei-ling-wifi")!.articulator!.demoDraft);
    expect(line?.everyday && line.very_simple).toBeTruthy();
  });

  it("reports a missing sentence, a missing glossary term and a sentence written twice", () => {
    const fewer = ArticulateFile.parse({ ...structuredClone(a), sentences: a.sentences.filter((e) => e.en !== "I’m running a line check now.") });
    expect(articulateIssues(fewer, s.articulator, texts).join(" | ")).toContain("is not in the phrase book");
    const glossary = { ...a.glossary };
    delete glossary.ONT;
    expect(articulateIssues({ ...a, glossary }, s.articulator, texts)).toContain('glossary term "ONT" has no bm and zh plain words');
    expect(() => ArticulateFile.parse({ ...structuredClone(a), sentences: [...a.sentences, a.sentences[0]] })).toThrow(/twice/);
    expect(() => ArticulateFile.parse({ ...structuredClone(a), tones: a.tones.slice(0, 2) })).toThrow(/tones must be exactly/);
  });

  it("splits sentences in English and Mandarin, and strips tone lines with any name", () => {
    expect(splitSentences("One. Two? Three!")).toEqual(["One.", "Two?", "Three!"]);
    expect(splitSentences("RM 0.50 is the minimum. Done.")).toEqual(["RM 0.50 is the minimum.", "Done."]);
    expect(splitSentences("您好。谢谢！好吗？")).toEqual(["您好。", "谢谢！", "好吗？"]);
    const templates = wrapTemplates(a, s.articulator);
    expect(stripWrap("I’m here to help, Aina. Your SIM is on its way. If anything is unclear, tell me and I’ll guide you step by step.", templates)).toBe("Your SIM is on its way.");
    expect(stripWrap("Sorry about this, Mei Ling. Your SIM is on its way.", templates)).toBe("Your SIM is on its way.");
    expect(stripWrap("Aina，我直接跟您说明：您的 SIM 卡在路上。", templates)).toBe("您的 SIM 卡在路上。");
    expect(stripWrap("I’m here to help.", templates)).toBe("I’m here to help.");
  });
});
