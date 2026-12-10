import { mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { MEI, SCRATCH, T, action, composer, goTo, select, thread } from "./helpers";
import { ART_WEB, LIVE_PASSWORD, LIVE_USER, startStack, type Stack } from "./articulate-stack";

/**
 * Articulate: rewrite a reply on demand (docs/articulate-button.md section 7), on its own stack (articulate-stack.ts) with the Mock provider
 * and Live switched on. Simulator: Mei Ling's technical draft, the first choices, a Mandarin Non-Technical rewrite that is sent and tagged,
 * a Bahasa Malaysia Assertive rewrite that is kept as written, the offline note, and the Quality and ROI count. Live: a Sutera Pay answer
 * rewritten into Bahasa Malaysia and sent. The browser may ask only this machine and the page throws no errors.
 * Screenshots (1366 x 768, deviceScaleFactor 2) go to <E2E_OUT_DIR>/articulate.
 */
let stack: Stack;
let page: Page;
let live: Page;
let liveCtx: BrowserContext;
const external: string[] = [];
const pageErrors: string[] = [];
const SHOTS = `${SCRATCH}/articulate`;
const shot = (p: Page, name: string) => p.screenshot({ path: `${SHOTS}/${name}.png`, animations: "disabled" });
// The texts come straight from the YAML the API reads (Playwright runs as CommonJS, so the scenarios package is not imported).
const yaml = createRequire(resolve(process.cwd(), "packages/scenarios/package.json"))("yaml") as { parse(s: string): unknown };
const read = <T,>(file: string) => yaml.parse(readFileSync(resolve(process.cwd(), "packages/scenarios/data", file), "utf8")) as T;
const answer = read<{ articles: Array<{ agentAnswer: string }> }>("kb-sutera-pay.yaml").articles[0].agentAnswer;
const openers = new Set(read<{ personas: Array<{ openers: string[] }> }>("live-ewallet.yaml").personas.flatMap((p) => p.openers));
const offlineNote = read<{ copy: { offline: string } }>("articulate.yaml").copy.offline;

test.describe.configure({ mode: "serial" });
test.setTimeout(240_000);

const panel = (p: Page) => p.getByRole("group", { name: "Articulate" });
const chips = (p: Page, row: "Language" | "Tone" | "Level") => panel(p).getByRole("radiogroup", { name: row });
const chip = (p: Page, row: "Language" | "Tone" | "Level", name: string) => chips(p, row).getByRole("radio", { name, exact: true });
const rewrite = (p: Page) => panel(p).locator("[data-articulate-text]");
const scrollThread = (p: Page) => thread(p).evaluate((el) => { el.scrollTop = el.scrollHeight; });

const watch = (p: Page) => {
  p.on("request", (r) => { const u = r.url(); if (/^(data|blob|about):/.test(u)) return; const h = new URL(u).hostname; if (h !== "127.0.0.1" && h !== "localhost") external.push(u); });
  p.on("pageerror", (e) => pageErrors.push(e.message));
};

async function typeTechnicalReply() {
  await page.getByRole("button", { name: "More Chat Actions" }).click();
  await page.getByRole("menuitem", { name: "Agent Types a Technical Reply (Demo)" }).click();
  await expect(composer(page)).toHaveValue(/The OLT shows high optical attenuation on your ONT/);
}

test.beforeAll(async ({ browser }) => {
  mkdirSync(SHOTS, { recursive: true });
  stack = await startStack();
  const ctx = await browser.newContext({ baseURL: ART_WEB, viewport: { width: 1366, height: 768 }, deviceScaleFactor: 2 });
  page = await ctx.newPage();
  watch(page);
  liveCtx = await browser.newContext({ baseURL: ART_WEB, viewport: { width: 1366, height: 768 }, deviceScaleFactor: 2 });
  live = await liveCtx.newPage();
  watch(live);
  await page.goto("/");
  await page.getByRole("button", { name: "Simulator", exact: true }).click();
  await page.getByRole("button", { name: "Enter the Simulator" }).click();
  await expect(page.getByRole("heading", { name: "My Chats" })).toBeVisible({ timeout: T });
  await page.getByRole("button", { name: /Go Available/ }).click();
  await expect(page.locator("[data-chat-id]").nth(2)).toBeVisible({ timeout: 90_000 });
});
test.afterAll(async () => { await page?.context().close(); await liveCtx?.close(); stack?.stop(); });

test("Simulator: the Articulate button opens the panel with Airis's first choices for Mei Ling", async () => {
  await select(page, MEI);
  await expect(thread(page).getByText("Yes, still here.")).toBeVisible({ timeout: T });
  // The button needs text in the reply box.
  await composer(page).fill("");
  await expect(action(page, "Articulate")).toBeDisabled();
  await typeTechnicalReply();
  await action(page, "Articulate").click();
  await expect(panel(page)).toBeVisible();
  await expect(action(page, "Articulate")).toHaveAttribute("aria-expanded", "true");
  await expect(panel(page)).toContainText("Rewrite this reply for Mei Ling.", { timeout: T });
  // The Articulator AI strip steps aside while the panel is open.
  await expect(page.getByRole("group", { name: "Articulator AI" })).toHaveCount(0);
  await expect(chips(page, "Language").getByRole("radio")).toHaveText(["English", "Bahasa Malaysia", "Mandarin"]);
  await expect(chips(page, "Tone").getByRole("radio")).toHaveText(["Empathetic", "Supportive", "Assertive"]);
  await expect(chips(page, "Level").getByRole("radio")).toHaveText(["Non-Technical", "Everyday", "Technical"]);
  // Mei Ling is frustrated and reads at an everyday level, in English.
  await expect(chip(page, "Language", "English")).toHaveAttribute("aria-checked", "true");
  await expect(chip(page, "Tone", "Empathetic")).toHaveAttribute("aria-checked", "true");
  await expect(chip(page, "Level", "Everyday")).toHaveAttribute("aria-checked", "true");
  await expect(panel(page)).toContainText("Suggested · English · Empathetic · Everyday");
  await expect(rewrite(page)).toContainText("ONT (the white fibre box)");
  await expect(rewrite(page)).toContainText("10 am to 12 pm");
  await shot(page, "01-first-choices");
});

test("Mandarin and Non-Technical give the Mandarin rewrite; Use This Version, then Send, gives the tag", async () => {
  await chip(page, "Language", "Mandarin").click();
  await expect(panel(page)).toContainText("Suggested · Mandarin · Empathetic · Everyday", { timeout: T });
  await expect(rewrite(page)).toContainText("ONT（白色光纤盒）");
  await chip(page, "Level", "Non-Technical").click();
  await expect(panel(page)).toContainText("Suggested · Mandarin · Empathetic · Non-Technical", { timeout: T });
  await expect(panel(page)).toContainText("Non-Technical: plain words only, short sentences.");
  await expect(rewrite(page)).toContainText("我们的检测显示");
  await expect(rewrite(page)).toContainText("明天上午10点到中午12点");
  await expect(rewrite(page)).not.toContainText("ONT");
  await shot(page, "02-mandarin");
  const zh = (await rewrite(page).innerText()).trim();
  await action(page, "Use This Version").click();
  await expect(panel(page)).toHaveCount(0);
  await expect(composer(page)).toHaveValue(zh);
  await action(page, "Send").click();
  await expect(thread(page).getByText(zh)).toBeVisible({ timeout: T });
  await expect(thread(page).getByText("Chiew · Adjusted by Articulator AI")).toBeVisible({ timeout: T });
  // Mei Ling answers, and the next step puts its own draft in the reply box (the scripted flow), so the next test types over it.
  await expect(thread(page).getByText("OK. It happens around 8 pm every night.")).toBeVisible({ timeout: 60_000 });
  await expect(composer(page)).toHaveValue(/The line check shows the signal dipping every evening/, { timeout: T });
  await scrollThread(page);
  await shot(page, "03-mandarin-sent");
});

test("Bahasa Malaysia and Assertive change the rewrite; Keep Mine closes the panel and keeps the draft", async () => {
  await typeTechnicalReply();
  await action(page, "Articulate").click();
  await expect(panel(page)).toContainText("Suggested · English", { timeout: T });
  await chip(page, "Language", "Bahasa Malaysia").click();
  await expect(panel(page)).toContainText("Suggested · Bahasa Malaysia", { timeout: T });
  await chip(page, "Tone", "Assertive").click();
  await expect(panel(page)).toContainText(/Suggested · Bahasa Malaysia · Assertive/, { timeout: T });
  await expect(rewrite(page)).toHaveText(/^Biar saya jelaskan, Mei Ling:/);
  await expect(rewrite(page)).toContainText("10 pagi hingga 12 tengah hari");
  await shot(page, "04-bahasa-assertive");
  await action(page, "Keep Mine").click();
  await expect(panel(page)).toHaveCount(0);
  await expect(composer(page)).toHaveValue(/The OLT shows high optical attenuation on your ONT/);
});

test("A line the offline rules do not know shows the offline note in Mandarin, and editing the reply box closes the panel", async () => {
  await composer(page).fill("Your router light is blinking orange tonight.");
  await action(page, "Articulate").click();
  await expect(panel(page)).toContainText("Suggested · English", { timeout: T });
  await chip(page, "Language", "Mandarin").click();
  await expect(panel(page)).toContainText(offlineNote, { timeout: T });
  await expect(action(page, "Use This Version")).toHaveCount(0);
  await expect(action(page, "Keep Mine")).toBeVisible();
  await shot(page, "05-offline-note");
  await composer(page).fill("Your router light is blinking orange tonight, Mei Ling.");
  await expect(panel(page)).toHaveCount(0);
  await composer(page).fill("");
});

test("Quality and ROI shows Articulate Requests", async () => {
  await goTo(page, "Quality and ROI");
  const q = page.getByRole("region", { name: "Articulator AI" });
  await expect(q).toBeVisible({ timeout: T });
  const count = (label: string) => q.locator(".tile").filter({ hasText: label }).locator("strong");
  // Opened 3 times, and 5 chips picked: 8 requests.
  await expect(count("Articulate Requests")).toHaveText("8", { timeout: T });
  await expect(count("Versions Used")).toHaveText("1");
  await q.scrollIntoViewIfNeeded();
  await shot(page, "06-quality");
});

test("Live: a Sutera Pay answer is articulated into Bahasa Malaysia and sent with the tag", async () => {
  await live.goto("/");
  await live.getByRole("button", { name: "Live Production", exact: true }).click();
  await live.getByLabel("Username").fill(LIVE_USER);
  await live.getByLabel("Password").fill(LIVE_PASSWORD);
  await live.getByRole("button", { name: "Sign In", exact: true }).click();
  await expect(live.getByRole("heading", { name: "My Chats" })).toBeVisible({ timeout: T });
  await live.getByRole("button", { name: /Go Available/ }).click();
  const mine = live.locator("#inbox-active [data-chat-id]").first();
  await expect(mine).toBeVisible({ timeout: 90_000 });
  await mine.click();
  await expect(mine).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => { const t = await thread(live).innerText(); return [...openers].some((o) => t.includes(o)); }, { timeout: T, message: "the customer's opener is in the chat" }).toBe(true);

  await composer(live).fill(answer);
  await action(live, "Articulate").click();
  await expect(panel(live)).toContainText("Rewrite this reply for", { timeout: T });
  await expect(panel(live)).toContainText("Suggested ·", { timeout: T });
  await chip(live, "Language", "Bahasa Malaysia").click();
  await expect(panel(live)).toContainText("Suggested · Bahasa Malaysia", { timeout: T });
  await expect(rewrite(live)).toContainText("Dompet Basic mempunyai had RM 200");
  await expect(rewrite(live)).toContainText("Hai, terima kasih atas kesabaran anda.");
  await shot(live, "07-live-bahasa");
  const bm = (await rewrite(live).innerText()).trim();
  await action(live, "Use This Version").click();
  await expect(composer(live)).toHaveValue(bm);
  await action(live, "Send").click();
  // The answer is the first Sutera Pay article's, and the AI customer's case is picked at random: when it is another case,
  // Airis rightly warns (a figure not in this case's facts). The agent sends anyway, which is recorded as their decision.
  const anyway = live.getByRole("button", { name: "Send Anyway", exact: true });
  await expect(thread(live).getByText(bm).or(anyway)).toBeVisible({ timeout: T });
  if (await anyway.isVisible()) await anyway.click();
  await expect(thread(live).getByText(bm)).toBeVisible({ timeout: T });
  await expect(thread(live).getByText(/Adjusted by Articulator AI/)).toBeVisible({ timeout: T });
  await scrollThread(live);
  await shot(live, "08-live-sent");
});

test("Nothing leaves this machine and the page throws no errors", async () => {
  expect(external, `outside requests: ${external.join(", ")}`).toEqual([]);
  expect(pageErrors).toEqual([]);
});
