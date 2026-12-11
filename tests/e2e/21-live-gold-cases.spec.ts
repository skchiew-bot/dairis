import { mkdirSync } from "node:fs";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { SCRATCH, T } from "./helpers";
import { LIVE_PASSWORD, LIVE_USER, LIVE_WEB, startStack, type Stack } from "./live-stack";

/**
 * Gold Cases in Live (docs/live-ewallet.md, section Gold Cases), on its own run of the Live stack (live-stack.ts, the Mock provider).
 * Live shows Sutera Pay's own Gold Cases, playbooks and captions; Switch Demo User stays inside Live, so Aisyah can approve the pending case.
 * A Simulator session in a second browser context still sees only the Kirana Mobile Gold Cases. Screenshots go to <E2E_OUT_DIR>/live-gold.
 */
let stack: Stack;
let page: Page;
let ctx: BrowserContext;
let simCtx: BrowserContext;
const pageErrors: string[] = [];
const external: string[] = [];
const SHOTS = `${SCRATCH}/live-gold`;
const shot = (p: Page, name: string) => p.screenshot({ path: `${SHOTS}/${name}.png`, animations: "disabled" });
const nav = (p: Page) => p.getByRole("navigation").first();
const sections = (p: Page) => p.getByRole("navigation", { name: "Gold Cases Sections" });
const rowOf = (p: Page, id: string) => p.locator(`[data-gc="${id}"]`);

test.describe.configure({ mode: "serial" });
test.setTimeout(240_000);

test.beforeAll(async ({ browser }) => {
  mkdirSync(SHOTS, { recursive: true });
  stack = await startStack();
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
});
test.afterAll(async () => { await ctx?.close(); await simCtx?.close(); stack?.stop(); });

test("The Live library shows Sutera Pay's Gold Cases with the Live caption, and none of the Simulator's", async () => {
  await nav(page).getByRole("link", { name: "Gold Cases", exact: true }).click();
  await expect(page).toHaveURL(/\/gold-cases$/);
  for (const id of ["GC-SP-001", "GC-SP-002", "GC-SP-003", "GC-SP-004"]) await expect(rowOf(page, id)).toBeVisible({ timeout: T });
  await expect(rowOf(page, "GC-011")).toHaveCount(0);
  await expect(page.getByText("4 Gold Cases · Sutera Pay Care · Fictional, for the demo", { exact: true })).toBeVisible();
  await expect(rowOf(page, "GC-SP-004")).toContainText("Pending Review");
  await shot(page, "01-library");
});

test("A Live Gold Case and a Live playbook show the Sutera Pay policy caption", async () => {
  await rowOf(page, "GC-SP-001").getByRole("link", { name: "GC-SP-001" }).click();
  await expect(page.getByRole("heading", { name: /GC-SP-001 · First PayLater Late Fee/ })).toBeVisible({ timeout: T });
  await expect(page.getByTestId("gold-policy-caption")).toHaveText("Sutera Pay policy · Fictional, for the demo");
  await sections(page).getByRole("link", { name: "Playbooks" }).click();
  await page.getByRole("link", { name: "Fee Waiver Request" }).first().click();
  await expect(page.getByRole("heading", { name: /PB-SP-001 · Fee Waiver Request/ })).toBeVisible({ timeout: T });
  await expect(page.getByTestId("gold-policy-caption")).toHaveText("Sutera Pay policy · Fictional, for the demo");
  await shot(page, "02-playbook");
});

test("Switch Demo User stays in Live: Aisyah approves the pending Sutera Pay case from the Review Queue", async () => {
  await page.getByRole("button", { name: /^Signed in as/ }).click();
  await page.getByRole("menuitemradio", { name: /^Aisyah R\./ }).click();
  await expect(page.getByTestId("person-chip")).toHaveText("Aisyah R. · Sutera Pay Care", { timeout: T });
  await sections(page).getByRole("link", { name: /Review Queue/ }).click();
  const queue = page.getByRole("region", { name: "Review Queue" });
  await expect(queue).toContainText("GC-SP-004", { timeout: T });
  await expect(queue).not.toContainText("GC-016");
  await queue.getByRole("link", { name: "GC-SP-004" }).first().click();
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Approved" }).first()).toBeVisible({ timeout: T });
  await sections(page).getByRole("link", { name: "Library" }).click();
  await expect(rowOf(page, "GC-SP-004")).toContainText("Approved", { timeout: T });
  await shot(page, "03-approved");
});

test("A Simulator session still sees only the Kirana Mobile Gold Cases, and nothing left this machine", async ({ browser }) => {
  simCtx = await browser.newContext({ baseURL: LIVE_WEB, viewport: { width: 1366, height: 768 } });
  const sim = await simCtx.newPage();
  sim.on("pageerror", (e) => pageErrors.push(e.message));
  await sim.goto("/");
  await sim.getByRole("button", { name: "Simulator", exact: true }).click();
  await sim.getByRole("button", { name: "Enter the Simulator" }).click();
  await expect(sim.getByRole("heading", { name: "My Chats" })).toBeVisible({ timeout: T });
  await nav(sim).getByRole("link", { name: "Gold Cases", exact: true }).click();
  await expect(rowOf(sim, "GC-011")).toBeVisible({ timeout: T });
  await expect(rowOf(sim, "GC-SP-001")).toHaveCount(0);
  await expect(sim.getByText("10 Gold Cases · Simulated data only", { exact: true })).toBeVisible();
  expect(external).toEqual([]);
  expect(pageErrors).toEqual([]);
});
