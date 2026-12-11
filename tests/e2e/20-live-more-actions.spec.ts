import { mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { SCRATCH, T, composer, inbox, thread } from "./helpers";
import { LIVE_PASSWORD, LIVE_USER, LIVE_WEB, startStack, type Stack } from "./live-stack";

/**
 * More Chat Actions in Live (docs/live-ewallet.md, "More Chat Actions"), on its own run of the Live stack (live-stack.ts, Mock provider, no network)
 * with LIVE_PERSONA_ORDER fixed, so L-1001 is inquiry_limit. The agent only clicks what the UI offers; the AI customer is the simulator.
 * Screenshots (1366 x 768, deviceScaleFactor 2) go to <E2E_OUT_DIR>/live-more-actions.
 */
let stack: Stack;
let page: Page;
let ctx: BrowserContext;
const external: string[] = [];
const pageErrors: string[] = [];
const SHOTS = `${SCRATCH}/live-more-actions`;
const shot = (name: string) => page.screenshot({ path: `${SHOTS}/${name}.png`, animations: "disabled" });
// The persona's words come straight from the YAML the API reads (Playwright runs as CommonJS, so the scenarios package is not imported).
type Persona = { id: string; mockLines: string[]; technicalDraft: string; nextStep: { demoDraft: string } };
const yaml = createRequire(resolve(process.cwd(), "packages/scenarios/package.json"))("yaml") as { parse(s: string): { personas: Persona[] } };
const persona = yaml.parse(readFileSync(resolve(process.cwd(), "packages/scenarios/data/live-ewallet.yaml"), "utf8")).personas.find((p) => p.id === "inquiry_limit")!;
const moreButton = () => page.getByRole("button", { name: "More Chat Actions" });
const menu = () => page.getByRole("menu", { name: "More Chat Actions" });
const item = (name: string) => page.getByRole("menuitem", { name, exact: true });
const said = async () => await thread(page).innerText();
const heard = (t: string) => persona.mockLines.filter((l) => t.includes(l)).length;

test.describe.configure({ mode: "serial" });
test.setTimeout(240_000);

test.beforeAll(async ({ browser }) => {
  mkdirSync(SHOTS, { recursive: true });
  stack = await startStack({ LIVE_PERSONA_ORDER: "inquiry_limit,inquiry_duitnow,inquiry_device,waiver_paylater" });
  ctx = await browser.newContext({ baseURL: LIVE_WEB, viewport: { width: 1366, height: 768 }, deviceScaleFactor: 2 });
  page = await ctx.newPage();
  page.on("request", (r) => { const u = r.url(); if (/^(data|blob|about):/.test(u)) return; const h = new URL(u).hostname; if (h !== "127.0.0.1" && h !== "localhost") external.push(u); });
  page.on("pageerror", (e) => pageErrors.push(e.message));
  await page.goto("/");
  await page.getByRole("button", { name: "Live Production", exact: true }).click();
  await page.getByLabel("Username").fill(LIVE_USER);
  await page.getByLabel("Password").fill(LIVE_PASSWORD);
  await page.getByRole("button", { name: "Sign In", exact: true }).click();
  await expect(page.getByRole("heading", { name: "My Chats" })).toBeVisible({ timeout: T });
  await page.getByRole("button", { name: /Go Available/ }).click();
  const first = inbox(page).locator('[data-chat-id="L-1001"]');
  await expect(first).toBeVisible({ timeout: 90_000 });
  await first.click();
  await expect(first).toHaveAttribute("aria-pressed", "true");
});
test.afterAll(async () => { await ctx?.close(); stack?.stop(); });

test("Live has a More Chat Actions menu with the Live presenter controls, and no Customer Asks About Another Account", async () => {
  await expect(moreButton()).toBeVisible({ timeout: T });
  await moreButton().click();
  await expect(menu().getByRole("menuitem")).toHaveText(["Customer Goes Quiet (Demo)", "Customer Replies Again (Demo)", "Agent Types a Technical Reply (Demo)", "Agent Types an Incomplete Reply (Demo)"]);
  await expect(item("Customer Goes Quiet (Demo)")).toBeEnabled();
  await expect(item("Customer Replies Again (Demo)")).toBeDisabled();
  await shot("01-menu");
  await page.keyboard.press("Escape");
  await expect(menu()).toHaveCount(0);
});

test("Agent Types a Technical Reply puts the persona's technical draft in the reply box, and the Articulator AI calls it Hard to Follow", async () => {
  await moreButton().click();
  await item("Agent Types a Technical Reply (Demo)").click();
  await expect(composer(page)).toHaveValue(persona.technicalDraft, { timeout: T });
  await expect(page.getByText(/Hard to Follow for/).first()).toBeVisible({ timeout: T });
  await shot("02-technical");
});

test("Agent Types an Incomplete Reply puts the persona's next-step demo draft in the reply box", async () => {
  await moreButton().click();
  await item("Agent Types an Incomplete Reply (Demo)").click();
  await expect(composer(page)).toHaveValue(persona.nextStep.demoDraft, { timeout: T });
  await composer(page).fill("");
});

test("Customer Goes Quiet: the AI customer does not answer; Customer Replies Again: the customer answers what was left", async () => {
  await moreButton().click();
  await item("Customer Goes Quiet (Demo)").click();
  await moreButton().click();
  await expect(item("Customer Replies Again (Demo)")).toBeEnabled({ timeout: T });
  await expect(item("Customer Goes Quiet (Demo)")).toBeDisabled();
  await page.keyboard.press("Escape");

  const text = "Thanks for waiting. I am checking your wallet limit for you now.";
  await composer(page).fill(text);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(thread(page).getByText(text)).toBeVisible({ timeout: T });
  const before = heard(await said());
  // The simulator answers within a second on this stack; a quiet customer stays silent.
  await page.waitForTimeout(4000);
  expect(heard(await said())).toBe(before);
  await shot("03-quiet");

  await moreButton().click();
  await item("Customer Replies Again (Demo)").click();
  await expect.poll(async () => heard(await said()), { timeout: T, message: "the customer answers with a mockLines line" }).toBeGreaterThan(before);
  await moreButton().click();
  await expect(item("Customer Goes Quiet (Demo)")).toBeEnabled({ timeout: T });
  await page.keyboard.press("Escape");
  await shot("04-replies-again");
});

test("Nothing leaves this machine and the page throws no errors", async () => {
  expect(external).toEqual([]);
  expect(pageErrors).toEqual([]);
});
