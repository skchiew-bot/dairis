import { readFileSync } from "node:fs";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { MEI, NADIA, PRIYA, T, action, composer, dbRowsFrom, inbox, select, switchUser, thread } from "./helpers";
import { EVIDENCE, bearerFor, blockedBy, startStack, type Stack } from "./wave2-stack";

/**
 * Agent Monitoring (docs/behavioral-intelligence.md sections 6 and 7), on its own stack (wave2-stack.ts, "monitoring") with the Mock
 * provider and focus tracking on (the default). Chiew works two chats in the Workbench, switching between them, and replies in one.
 * In Agent Monitoring he sees his own figures only. Switched to Rina K. (Team Lead, monitoring.view_team), the same screen shows the
 * team: Chiew's figures reflect that work, the interaction's Effort to Resolution and focus timeline open, and Download Report gives
 * a CSV (audited). The browser may ask only this machine.
 */
let stack: Stack;
let page: Page;
const external: string[] = [];
const pageErrors: string[] = [];
let meiId = "";
let nadiaId = "";

test.describe.configure({ mode: "serial" });
test.setTimeout(240_000);

const nav = () => page.getByRole("navigation", { name: "Screens" });
const region = (name: string) => page.getByRole("region", { name, exact: true });
const cell = (row: Locator, column: number) => row.locator("td").nth(column - 1);
/** "1:06" or "1:02:03" in seconds. */
const clock = (text: string | null) => (text ?? "").trim().split(":").map(Number).reduce((a, n) => a * 60 + n, 0);
/** The parts of GET /v1/monitoring/overview (packages/contracts MonitoringOverview) these tests read. */
type Overview = {
  scope: "team" | "self";
  agents: { agentId: string; today: { focusSec: number; sessions: number; switches: number; switchesPerHour: number; responses: number } }[];
  interactions: { chatId: string; customerName: string; agentName: string | null }[];
};
const auth: Partial<Record<"chiew" | "rina", { authorization: string }>> = {};
const authFor = async (who: "chiew" | "rina") => (auth[who] ??= await bearerFor(stack.api, who));
async function overviewAs(who: "chiew" | "rina"): Promise<Overview> {
  const r = await fetch(`${stack.api}/v1/monitoring/overview`, { headers: await authFor(who) });
  expect(r.status).toBe(200);
  return (await r.json()) as Overview;
}
const chiewToday = async () => (await overviewAs("chiew")).agents.find((a) => a.agentId === "chiew")!.today;

test.beforeAll(async ({ browser }) => {
  stack = await startStack("monitoring");
  const ctx = await browser.newContext({ baseURL: stack.web, viewport: { width: 1366, height: 768 }, deviceScaleFactor: 1, acceptDownloads: true });
  page = await ctx.newPage();
  page.on("request", (r) => { const u = r.url(); if (/^(data|blob|about):/.test(u)) return; const h = new URL(u).hostname; if (h !== "127.0.0.1" && h !== "localhost") external.push(u); });
  page.on("pageerror", (e) => pageErrors.push(e.message));
  await page.goto("/");
  await page.getByRole("button", { name: "Simulator", exact: true }).click();
  await page.getByRole("button", { name: "Enter the Simulator" }).click();
  await expect(page.getByRole("heading", { name: "My Chats" })).toBeVisible({ timeout: T });
  await page.getByRole("button", { name: /Go Available/ }).click();
  await expect(page.locator("[data-chat-id]").nth(2)).toBeVisible({ timeout: 90_000 });
});
test.afterAll(async () => { await page?.context().close(); stack?.stop(); });

test("Chiew works two chats in the Workbench: opens Mei Ling and Nadia, switches between them, and replies to Mei Ling", async () => {
  meiId = (await inbox(page).locator("[data-chat-id]").filter({ hasText: MEI }).getAttribute("data-chat-id"))!;
  nadiaId = (await inbox(page).locator("[data-chat-id]").filter({ hasText: NADIA }).getAttribute("data-chat-id"))!;
  for (const who of [MEI, NADIA, MEI, NADIA]) await select(page, who);
  await select(page, MEI);
  const reply = "I am sorry the WiFi still drops. Let me look at your line now.";
  await composer(page).fill(reply);
  await action(page, "Send").click();
  await expect(thread(page).getByText(reply, { exact: true })).toBeVisible({ timeout: T });
  for (const who of [NADIA, MEI]) await select(page, who);
  // The Workbench reports focus in batches; switches per hour need a minute of focus. Mei Ling's chat stays on screen meanwhile.
  await expect.poll(async () => { const t = await chiewToday(); return t.switches >= 6 && t.focusSec >= 65 && t.responses >= 1; }, { timeout: 150_000, intervals: [5_000] }).toBe(true);
});

test("Chiew opens Agent Monitoring and sees his own figures only: one agent row with his focus, his own chats, no Look In", async () => {
  const today = await chiewToday();
  await nav().getByRole("link", { name: "Agent Monitoring", exact: true }).click();
  await expect(page).toHaveURL(/\/monitoring$/);
  await expect(page.getByRole("heading", { name: "Agent Monitoring", exact: true })).toBeVisible({ timeout: T });
  await expect(page.getByText("Your Own Figures", { exact: true })).toBeVisible({ timeout: T });
  await expect(region("Your Figures Today")).toBeVisible();
  await expect(region("Your Figures Today").locator('[data-kpi="agentsOnline"]')).toHaveCount(0);
  const mine = region("Your Activity").locator("tr[data-agent]");
  await expect(mine).toHaveCount(1);
  await expect(mine).toHaveAttribute("data-agent", "chiew");
  expect(clock(await cell(mine, 6).textContent())).toBeGreaterThanOrEqual(today.focusSec);
  const interactions = region("Your Interactions");
  await expect(interactions.locator(`tr[data-interaction="${meiId}"]`)).toBeVisible({ timeout: T });
  await expect(interactions.getByRole("columnheader", { name: "Agent" })).toHaveCount(0);
  await expect(interactions.getByRole("button", { name: /^Look In on / })).toHaveCount(0);
  await expect(region("Agents")).toHaveCount(0);
  await expect(page.getByText("Team View", { exact: true })).toHaveCount(0);

  const self = await overviewAs("chiew");
  expect(self.scope).toBe("self");
  expect(self.agents.map((a) => a.agentId)).toEqual(["chiew"]);
  expect(self.interactions.every((i) => i.agentName === "Chiew")).toBe(true);
  const team = await overviewAs("rina");
  expect(team.scope).toBe("team");
  // Priya waits in the queue, not assigned to Chiew: her chat's figures are not his to see.
  const priya = team.interactions.find((i) => PRIYA.test(i.customerName));
  expect(priya, "Priya's queued chat is in the team view").toBeDefined();
  expect(self.interactions.find((i) => i.chatId === priya!.chatId)).toBeUndefined();
  await expect(interactions.locator(`tr[data-interaction="${priya!.chatId}"]`)).toHaveCount(0);
  const r = await fetch(`${stack.api}/v1/monitoring/chats/${priya!.chatId}`, { headers: await authFor("chiew") });
  expect(r.status).toBe(403);
  expect(((await r.json()) as { error: string }).error).toBe("You can see your own chats only");
});

test("Rina K. (Team Lead) sees Chiew's figures in Agent Monitoring: focus time, sessions and switches, with his interactions", async () => {
  const today = await chiewToday();
  // Switch Demo User from the person chip, on the Monitoring screen: the same screen now shows the team.
  await switchUser(page, "Rina K.");
  await expect(page).toHaveURL(/\/monitoring$/);
  await expect(page.getByText("Team View", { exact: true })).toBeVisible({ timeout: T });
  await expect(region("Team Figures Today")).toBeVisible();
  await expect(region("Team Figures Today").locator('[data-kpi="agentsOnline"]')).toBeVisible();

  const chiew = region("Agents").locator('tr[data-agent="chiew"]');
  await expect(chiew).toBeVisible({ timeout: T });
  await expect(cell(chiew, 1)).toContainText("Chiew");
  // Focus (column 6) is at least the figure we waited for; Sessions (9) and Switches per Hour (10) count his switching.
  await expect(cell(chiew, 6)).toHaveText(/^\d+:\d\d(:\d\d)?$/);
  expect(clock(await cell(chiew, 6).textContent())).toBeGreaterThanOrEqual(today.focusSec);
  expect(Number.parseInt((await cell(chiew, 9).textContent())!, 10)).toBeGreaterThanOrEqual(today.switches);
  expect(Number.parseFloat((await cell(chiew, 10).textContent())!)).toBeGreaterThan(0);
  // The team's switches per hour tile counts Chiew's switches too.
  expect(Number.parseFloat((await region("Team Figures Today").locator('[data-kpi="switches"]').textContent())!.replace(/^\D+/, ""))).toBeGreaterThan(0);

  const interactions = region("Interactions");
  const mei = interactions.locator(`tr[data-interaction="${meiId}"]`);
  await expect(mei).toBeVisible({ timeout: T });
  await expect(mei).toContainText("Chiew");
  await expect(interactions.locator(`tr[data-interaction="${nadiaId}"]`)).toBeVisible();
  await expect(mei.getByRole("button", { name: /^Look In on / })).toBeVisible();
  await page.screenshot({ path: `${EVIDENCE}/21-monitoring-team.png`, animations: "disabled" });
});

test("The interaction's Effort to Resolution and focus timeline show Chiew's sessions on Mei Ling's chat, including the one he replied in", async () => {
  await region("Interactions").locator(`tr[data-interaction="${meiId}"]`).getByRole("button", { name: /^Open details for / }).click();
  const drawer = page.getByRole("dialog", { name: "Mei Ling T." });
  await expect(drawer).toBeVisible({ timeout: T });
  const effort = drawer.getByRole("region", { name: "Effort to Resolution" });
  await expect(effort.locator('tr[data-figure="effort"]')).toBeVisible({ timeout: T });
  await expect(effort.locator('tr[data-figure="focus"]')).toBeVisible();
  await expect(effort.locator('tr[data-figure="focus"] td').nth(1)).not.toHaveText("0:00");
  const timeline = drawer.getByRole("region", { name: "Focus Timeline" });
  const lane = timeline.locator('[data-lane="chiew"]');
  await expect(lane).toBeVisible({ timeout: T });
  // Chiew opened Mei Ling's chat four times: four sessions on his lane, at least one of them with a reply.
  expect(await lane.locator("g.mon-tl-mark").count()).toBeGreaterThanOrEqual(4);
  await expect(lane.locator('g.mon-tl-mark[data-responded="true"]').first()).toBeAttached();
  await expect(drawer.getByRole("region", { name: "Struggle Signals" })).toBeVisible();
  await page.screenshot({ path: `${EVIDENCE}/21-monitoring-interaction.png`, animations: "disabled" });
  await drawer.getByRole("button", { name: "Close", exact: true }).click();
  await expect(drawer).toHaveCount(0);
});

test("Download Report (CSV) saves the team's interactions as a CSV, and the download is audited", async () => {
  const downloading = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download Report (CSV)" }).click();
  const file = await downloading;
  expect(file.suggestedFilename()).toMatch(/^agent-activity-report-.+\.csv$/);
  const csv = readFileSync((await file.path())!, "utf8");
  const [header, ...lines] = csv.trim().split(/\r\n/);
  expect(header).toMatch(/^Chat,Customer,Channel,Agent,Status,/);
  expect(header).toContain("Effort to Resolution (Sec)");
  expect(header).toContain("Focus Time (Sec)");
  const meiLine = lines.find((l) => l.startsWith(`${meiId},`));
  expect(meiLine).toBeDefined();
  expect(meiLine).toContain("Chiew");
  const focusCol = header.split(",").indexOf("Focus Time (Sec)");
  expect(Number(meiLine!.split(",")[focusCol])).toBeGreaterThan(0);
  await expect(page.getByRole("status").filter({ hasText: "Report downloaded." })).toBeVisible({ timeout: T });
  const audits = dbRowsFrom<{ actor: string; payload: string }>(stack.db, "SELECT actor, payload FROM audit_events WHERE action = 'monitoring.report_downloaded' ORDER BY rowid");
  expect(audits).toHaveLength(1);
  expect(audits[0].actor).toBe("rina");
  expect(JSON.parse(audits[0].payload)).toMatchObject({ scope: "team", rows: lines.length });
});

test("Nothing left this machine and the page threw no errors", async () => {
  expect(external).toEqual([]);
  expect(blockedBy("monitoring"), "the API and simulator made no outside connection").toEqual([]);
  expect(pageErrors).toEqual([]);
});
