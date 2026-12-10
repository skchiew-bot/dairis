import { describe, expect, it } from "vitest";
import { DemoSetsFile, demoChatId, demoEventRule, demoSetsIssues, isPulseCheckStep, loadScenarios, playedScenario } from "./index";

describe("demo-sets.yaml", () => {
  const s = loadScenarios();
  const set = (id: string) => s.demo.sets.find((x) => x.id === id)!;
  const lineup = (id: string) => set(id).scenarios.map((e) => [e.scenarioId, e.channel]);

  it("has the four sets of the spec, in order, with the right customers on the right channels", () => {
    expect(s.demo.sets.map((x) => x.id)).toEqual(["email", "live_chat", "whatsapp", "complex"]);
    expect(lineup("email")).toEqual([
      ["mei-ling-wifi", "email"],
      ["priya-plan", "email"],
      ["arjun-itemised-bill", "email"],
    ]);
    expect(lineup("live_chat")).toEqual([
      ["nadia-roaming", "live_chat"],
      ["mei-ling-wifi", "live_chat"],
      ["jason-sim-abuse", "live_chat"],
      ["priya-plan", "live_chat"],
    ]);
    // Set C is today's scripted run: every scripted scenario on its own channel, in arrival order.
    expect(lineup("whatsapp")).toEqual(s.chats.filter((c) => c.arrival === "scripted").map((c) => [c.id, c.channel]));
    expect(lineup("complex")).toEqual([["mei-ling-wifi", "whatsapp"]]);
  });

  it("writes titles in Title Case and everything else in sentence case", () => {
    for (const x of s.demo.sets) {
      expect(x.title).toMatch(/^Scenario [A-D] · [A-Z]/);
      for (const t of [x.description, ...x.showcases, ...x.steps, ...x.scenarios.map((e) => e.story)]) expect(t).toMatch(/^[A-Z]/);
    }
    for (const r of s.demo.events.rules) expect(r.summary).toMatch(/^[A-Z]/);
  });

  it("gives every customer sent by email a subject and an email greeting where the scenario is not an email one", () => {
    for (const x of s.demo.sets)
      for (const e of x.scenarios.filter((e) => e.channel === "email")) {
        const sc = s.chats.find((c) => c.id === e.scenarioId)!;
        expect(sc.email?.subject, sc.id).toBeTruthy();
        if (sc.channel !== "email") expect(sc.greetingByChannel?.email?.length, sc.id).toBe(sc.steps[0].customerReplies?.length);
      }
  });

  it("reports unknown scenarios, repeats and a missing subject", () => {
    const bad = DemoSetsFile.parse({
      ...s.demo,
      sets: s.demo.sets.map((x, i) =>
        i === 0 ? { ...x, scenarios: [...x.scenarios, x.scenarios[0], { scenarioId: "nobody", channel: "email", story: "Nobody." }] } : i === 1 ? { ...x, scenarios: [{ scenarioId: "nadia-roaming", channel: "email", story: "No subject." }] } : x,
      ),
    });
    const issues = demoSetsIssues(bad, s.chats);
    expect(issues).toContain("email: mei-ling-wifi appears twice");
    expect(issues).toContain("email: unknown scenario nobody");
    expect(issues).toContain("live_chat: nadia-roaming arrives by email but has no email.subject");
    expect(demoSetsIssues(s.demo, s.chats)).toEqual([]);
  });

  it("refuses a set title that is not Title Case and a summary that is not sentence case", () => {
    expect(() => DemoSetsFile.parse({ ...s.demo, sets: s.demo.sets.map((x, i) => (i === 0 ? { ...x, title: "scenario a" } : x)) })).toThrow();
    expect(() => DemoSetsFile.parse({ ...s.demo, events: { ...s.demo.events, rules: [{ match: "x.y", category: "system", summary: "lower case" }] } })).toThrow();
  });
});

describe("event rules", () => {
  const { rules } = loadScenarios().demo.events;

  it("prefers an exact match, then the longest prefix", () => {
    expect(demoEventRule(rules, "chat.message_sent")?.category).toBe("agent");
    expect(demoEventRule(rules, "chat.action.pulse_check")?.category).toBe("airis");
    expect(demoEventRule(rules, "chat.action.something_new")?.match).toBe("chat.action.");
    expect(demoEventRule(rules, "chat.something_new")?.match).toBe("chat.");
    expect(demoEventRule(rules, "airis.something_new")?.match).toBe("airis.");
    expect(demoEventRule(rules, "unknown.thing")).toBeNull();
  });

  it("puts the channel, behaviour and governance actions in their categories", () => {
    expect(demoEventRule(rules, "webhook.message_received")?.category).toBe("channel");
    expect(demoEventRule(rules, "demo.customer_message")?.category).toBe("channel");
    expect(demoEventRule(rules, "activity.signals_recorded")?.category).toBe("behaviour");
    expect(demoEventRule(rules, "chat.waiting_set")?.category).toBe("behaviour");
    expect(demoEventRule(rules, "settings.updated")?.category).toBe("governance");
    expect(demoEventRule(rules, "demo.reset")?.category).toBe("system");
  });
});

describe("demo runs", () => {
  const s = loadScenarios();
  const mei = s.chats.find((c) => c.id === "mei-ling-wifi")!;
  const arjun = s.chats.find((c) => c.id === "arjun-itemised-bill")!;

  it("keeps the scripted chat ids on run 0 and moves every later run to fresh ids", () => {
    expect(demoChatId("C-1002", 0)).toBe("C-1002");
    expect(demoChatId("C-1002", 1)).toBe("C-1102");
    expect(demoChatId("C-1005", 3)).toBe("C-1305");
    expect(demoChatId("X-7", 2)).toBe("X-7-R2");
    const ids = [0, 1, 2].flatMap((r) => s.chats.map((c) => demoChatId(c.chatId, r)));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("plays a scenario on the set's channel with that channel's greeting, and drops the Pulse Check reply where there is none", () => {
    expect(isPulseCheckStep(mei, 1)).toBe(true);
    expect(isPulseCheckStep(arjun, 1)).toBe(false);
    const byEmail = playedScenario(mei, "email", "C-1102", { pulseCheck: false });
    expect(byEmail.channel).toBe("email");
    expect(byEmail.chatId).toBe("C-1102");
    expect(byEmail.steps[0].customerReplies?.[0].text).toMatch(/keeps dropping every evening.*Regards, Mei Ling$/);
    expect(byEmail.steps[1].customerReplies).toEqual([]);
    expect(byEmail.steps[2]).toBe(mei.steps[2]);
    // A channel with no greeting override keeps the scripted lines; Pulse Check stays where the channel has one.
    const byLiveChat = playedScenario(mei, "live_chat", "C-1202");
    expect(byLiveChat.steps[0].customerReplies).toEqual(mei.steps[0].customerReplies);
    expect(byLiveChat.steps[1].customerReplies).toEqual(mei.steps[1].customerReplies);
    // The scenario itself is not changed.
    expect(mei.channel).toBe("whatsapp");
    expect(mei.chatId).toBe("C-1002");
  });
});
