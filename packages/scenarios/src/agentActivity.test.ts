import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { AgentActivityFile, agentActivityIssues, DATA_DIR, fillActivity, isSentenceCase, isTitleCase, loadScenarios, REPORT_COLUMNS } from "./index";

/** agent-activity.yaml (docs/agent-activity.md sections 3, 5 and 8). */
describe("agent-activity.yaml", () => {
  const a = loadScenarios().agentActivity;
  const raw = () => parse(readFileSync(join(DATA_DIR, "agent-activity.yaml"), "utf8"));

  it("holds the tracking and struggle thresholds of the spec, rule version 2 with the wave 1 thresholds kept", () => {
    expect(a.tracking).toMatchObject({ activeWindowSec: 15, staleAfterSec: 75, maxSignalAgeSec: 600 });
    expect(a.struggle.ruleVersion).toBe(2);
    expect(a.struggle.thresholds).toEqual({
      returnsWithoutReply: 3, inactiveFocusSec: 120, composeSec: 180, blockedDrafts: 2, inquiries: 2, customerMessages: 12, internalWaitSec: 300, switches: 8, switchWindowSec: 600, slotsFullWaitSec: 120,
      // docs/behavioral-intelligence.md 5.8
      focusMultiple: 1.5, focusComparables: 3, unresolvedQuestions: 2, unresolvedQuestionAgeSec: 180, knowledgeFlags: 2, articulations: 2, moodSteps: 2, moodReadings: 3,
    });
    expect(a.struggle.focusBaselines.default).toBe(600);
    expect(a.struggle.focusDefaultLabel).toBe("general");
    expect(a.struggle.questionWords).toContain("how");
  });

  it("checks the focus baselines against the Gold Case taxonomy, and the assistance lines are sentence case", () => {
    const ids = new Set(loadScenarios().gold.taxonomy.map((c) => c.id));
    for (const k of Object.keys(a.struggle.focusBaselines)) expect(k === "default" || ids.has(k)).toBe(true);
    for (const t of Object.values(a.struggle.assist.why)) expect(isSentenceCase(t)).toBe(true);
    const f = raw();
    delete f.struggle.focusBaselines.default;
    expect(AgentActivityFile.safeParse(f).success).toBe(false);
  });

  it("gives every signal its spec kind and a Title Case label", () => {
    const kinds = Object.fromEntries(Object.entries(a.struggle.signals).map(([code, s]) => [code, s.kind]));
    expect(kinds).toEqual({
      returns_without_reply: "time", long_inactive_focus: "time", long_compose: "time", blocked_drafts: "quality", critical_wait: "conversation", negative_mood: "conversation", complex_case: "conversation", internal_dependency: "conversation", juggling: "workload",
      excessive_focus: "time", unresolved_questions: "conversation", knowledge_gap: "quality", rising_frustration: "conversation",
    });
    for (const s of Object.values(a.struggle.signals)) expect(isTitleCase(s.label)).toBe(true);
  });

  it("names the four causes and keeps the copy supportive", () => {
    expect(a.struggle.causes).toEqual({ complexity: "Complex Case", process_friction: "Process Friction", workload: "Workload", competency_gap: "Possible Skills Gap" });
    expect(a.struggle.agentNudge.watch).toBe("Airis can help: open the Agent Brief for similar cases, or ask your Team Lead.");
    const copy = [...Object.values(a.struggle.agentNudge), ...Object.values(a.struggle.leadNote), a.struggle.caveat].join(" ");
    expect(copy).not.toMatch(/\b(fail|failing|poor|lazy|slow agent|underperform|bad)\b/i);
  });

  it("carries the dashboard caveat word for word", () => {
    expect(a.monitoring.caveat).toBe("Focus is what was on screen. Active handling is what was done. Airis flags a chat only when two or more signals agree, and never on focus time alone.");
  });

  it("keeps labels in Title Case and text in sentence case", () => {
    expect(isTitleCase("Returns Without Replying")).toBe(true);
    expect(isTitleCase("Effort to Resolution (Sec)")).toBe(true);
    expect(isTitleCase("returns without replying")).toBe(false);
    expect(isSentenceCase("{count} drafts were held back.")).toBe(true);
    expect(isSentenceCase("the customer waited.")).toBe(false);
    for (const t of Object.values(a.monitoring.report.columns)) expect(isTitleCase(t)).toBe(true);
    for (const t of [...Object.values(a.monitoring.feed).filter((v): v is string => typeof v === "string"), ...Object.values(a.monitoring.feed.struggle)]) expect(isSentenceCase(t)).toBe(true);
  });

  it("rejects a lower-case label, a missing placeholder and a wrong kind", () => {
    const bad = (mutate: (f: ReturnType<typeof raw>) => void) => {
      const f = raw();
      mutate(f);
      return AgentActivityFile.safeParse(f).success;
    };
    expect(bad(() => undefined)).toBe(true);
    expect(bad((f) => (f.struggle.signals.long_compose.label = "long compose"))).toBe(false);
    expect(bad((f) => (f.struggle.signals.long_compose.evidence = "Writing a reply with nothing sent yet."))).toBe(false);
    expect(bad((f) => (f.struggle.signals.long_compose.kind = "quality"))).toBe(false);
    expect(bad((f) => (f.monitoring.feed.switched = "{person} switched chats."))).toBe(false);
  });

  it("lists the report columns in order", () => {
    expect(Object.keys(a.monitoring.report.columns)).toEqual([...REPORT_COLUMNS]);
    expect(agentActivityIssues({ ...a, monitoring: { ...a.monitoring, report: { ...a.monitoring.report, columns: { chatId: "Chat" } } } })).toHaveLength(1);
  });

  it("fills placeholders and leaves unknown ones", () => {
    expect(fillActivity(a.monitoring.feed.switched, { person: "Chiew", from: "N•••• A.", to: "Mei Ling T." })).toBe("Chiew switched from N•••• A. to Mei Ling T.");
    expect(fillActivity("{a} and {b}", { a: 1 })).toBe("1 and {b}");
    expect(fillActivity(a.monitoring.feed.replied, { person: "Chiew", customer: "N•••• A." })).toBe("Chiew replied to N•••• A.");
    expect(fillActivity("{n} sent.", { n: 3 })).toBe("3 sent.");
  });
});
