import { mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { SCRATCH, T, composer, inbox, thread } from "./helpers";
import { LIVE_PASSWORD, LIVE_USER, LIVE_WEB, PORTS, startStack, type Stack } from "./live-stack";

/**
 * Live mode (docs/live-ewallet.md section 5), on its own stack (live-stack.ts): the Mock provider, a throwaway username and password.
 * A wrong password shows the note; the right one opens the Workbench with the AI Customers pill, the Caira tab and no simulation-only tabs. Going Available brings
 * Sutera Pay customers in (slots plus 1); the customer answers an agent reply with one of the persona's fixed lines; Open Article shows the
 * fictional-policy caption; a Simulator sign-in in a second browser context still sees the Kirana chats only. The browser may ask only this
 * machine and the page throws no errors. Screenshots (1366 x 768, deviceScaleFactor 2) go to <E2E_OUT_DIR>/live.
 */
let stack: Stack;
let live: Page;
let sim: Page;
let simCtx: BrowserContext;
const external: string[] = [];
const pageErrors: string[] = [];
const SHOTS = `${SCRATCH}/live`;
const API = `http://127.0.0.1:${PORTS.api}`;
const shot = (name: string) => live.screenshot({ path: `${SHOTS}/${name}.png`, animations: "disabled" });
const rows = (p: Page) => inbox(p).locator("[data-chat-id]");
// The persona lines come straight from the YAML the API reads (Playwright runs as CommonJS, so the scenarios package is not imported).
const yaml = createRequire(resolve(process.cwd(), "packages/scenarios/package.json"))("yaml") as { parse(s: string): { personas: Array<{ mockLines: string[]; openers: string[] }> } };
const personas = yaml.parse(readFileSync(resolve(process.cwd(), "packages/scenarios/data/live-ewallet.yaml"), "utf8")).personas;
const mockLines = new Set(personas.flatMap((p) => p.mockLines));
const openers = new Set(personas.flatMap((p) => p.openers));

test.describe.configure({ mode: "serial" });
test.setTimeout(240_000);

const watch = (page: Page) => {
  page.on("request", (r) => { const u = r.url(); if (/^(data|blob|about):/.test(u)) return; const h = new URL(u).hostname; if (h !== "127.0.0.1" && h !== "localhost") external.push(u); });
  page.on("pageerror", (e) => pageErrors.push(e.message));
};

test.beforeAll(async ({ browser }) => {
  mkdirSync(SHOTS, { recursive: true });
  stack = await startStack();
  const ctx = await browser.newContext({ baseURL: LIVE_WEB, viewport: { width: 1366, height: 768 }, deviceScaleFactor: 2 });
  live = await ctx.newPage();
  watch(live);
  simCtx = await browser.newContext({ baseURL: LIVE_WEB, viewport: { width: 1366, height: 768 }, deviceScaleFactor: 1 });
  sim = await simCtx.newPage();
  watch(sim);
});
test.afterAll(async () => { await live?.context().close(); await simCtx?.close(); stack?.stop(); });

test("A wrong password shows the note, in the usual style and not in brand red", async () => {
  await live.goto("/");
  await live.getByRole("button", { name: "Live Production", exact: true }).click();
  await expect(live.getByLabel("Username")).toBeVisible();
  await expect(live.getByLabel("Password")).toBeVisible();
  await live.getByLabel("Username").fill(LIVE_USER);
  await live.getByLabel("Password").fill("not-the-right-password");
  await live.getByRole("button", { name: "Sign In", exact: true }).click();
  const note = live.getByRole("alert");
  await expect(note).toContainText("That username or password is not right.", { timeout: T });
  const colour = await note.evaluate((el) => getComputedStyle(el).color);
  expect(colour).toBe("rgb(88, 89, 91)");
  await expect(live.getByRole("heading", { name: "My Chats" })).toHaveCount(0);
  await shot("01-login");
});

test("The right password opens the Workbench: AI Customers pill, Workbench and Caira only, Sutera Pay Care", async () => {
  await live.getByLabel("Password").fill(LIVE_PASSWORD);
  await live.getByRole("button", { name: "Sign In", exact: true }).click();
  await expect(live.getByRole("heading", { name: "My Chats" })).toBeVisible({ timeout: T });
  await expect(live.getByText("AI Customers · Simulated", { exact: true })).toBeVisible();
  await expect(live.getByText("Simulated Data", { exact: true })).toHaveCount(0);
  const nav = live.getByRole("navigation", { name: "Screens" });
  await expect(nav.getByRole("link", { name: "Workbench", exact: true })).toBeVisible();
  await expect(nav.getByRole("link", { name: "Caira Survey Insights", exact: true })).toBeVisible();
  for (const shown of ["Quality and ROI", "Gold Cases"]) await expect(nav.getByRole("link", { name: shown, exact: true })).toBeVisible();
  await expect(live.getByTestId("queue-label")).toHaveText("Sutera Pay Care");
  // The sign-in password never reaches the API bar.
  await expect(live.getByText(LIVE_PASSWORD)).toHaveCount(0);
});

test("Going Available brings Sutera Pay customers in: all slots in use and one waiting", async () => {
  await live.getByRole("button", { name: /Go Available/ }).click();
  await expect(rows(live)).toHaveCount(4, { timeout: 90_000 });
  await expect(live.getByRole("button", { name: "Available", exact: false }).first()).toBeVisible();
  const ids = await rows(live).evaluateAll((els) => els.map((e) => e.getAttribute("data-chat-id")));
  expect(ids.every((id) => /^L-\d+$/.test(id ?? ""))).toBe(true);
  expect(await live.locator("body").innerText()).not.toMatch(/Kirana/i);
  await expect(inbox(live).getByRole("button", { name: /Kept Warm by AI \(1\)/i })).toBeVisible();
  await shot("02-inbox");
});

test("Open a customer, send a reply, and the customer answers with one of the persona's lines", async () => {
  // An assigned chat (Active Chats: Live has no Pulse Check); the fourth customer is still waiting for a slot in Kept Warm by AI.
  const mine = inbox(live).locator("#inbox-active [data-chat-id]").first();
  await mine.click();
  await expect(mine).toHaveAttribute("aria-pressed", "true");
  const said = async () => await thread(live).innerText();
  await expect.poll(async () => { const t = await said(); return [...openers].some((o) => t.includes(o)); }, { timeout: T, message: "the customer's opener is in the chat" }).toBe(true);
  const before = await said();
  const heard = (t: string) => [...mockLines].filter((l) => t.includes(l));
  await composer(live).fill("Hello, thanks for waiting. I am looking into this for you now.");
  await live.getByRole("button", { name: "Send", exact: true }).click();
  await expect(thread(live).getByText("Hello, thanks for waiting. I am looking into this for you now.")).toBeVisible({ timeout: T });
  // A persona line that was not in the chat before the agent's reply: the customer answered the agent.
  await expect.poll(async () => heard(await said()).length > heard(before).length, { timeout: 60_000, message: "the customer answers the agent with a mockLines line" }).toBe(true);
  await shot("03-chat");
});

test("Open Article shows a Sutera Pay article with the fictional-policy caption", async () => {
  await live.getByRole("button", { name: "Open Article" }).click();
  await expect(live.getByTestId("article-caption")).toHaveText("Sutera Pay policy · Fictional, for the demo", { timeout: T });
  await expect(live.getByRole("region", { name: "Knowledge Article" }).getByRole("heading", { level: 2 })).toBeVisible();
  await shot("04-article");
});

test("A Simulator sign-in in a second context still shows the Kirana chats only", async () => {
  await sim.goto("/");
  await sim.getByRole("button", { name: "Simulator", exact: true }).click();
  await sim.getByRole("button", { name: "Enter the Simulator" }).click();
  await expect(sim.getByRole("heading", { name: "My Chats" })).toBeVisible({ timeout: T });
  await expect(sim.getByText("Simulated Data", { exact: true })).toBeVisible();
  await expect(sim.getByText("AI Customers · Simulated", { exact: true })).toHaveCount(0);
  await expect(sim.getByRole("navigation", { name: "Screens" }).getByRole("link", { name: "Quality and ROI", exact: true })).toBeVisible();
  await sim.getByRole("button", { name: /Go Available/ }).click();
  await expect(rows(sim).nth(2)).toBeVisible({ timeout: 90_000 });
  const ids = await rows(sim).evaluateAll((els) => els.map((e) => e.getAttribute("data-chat-id")));
  expect(ids.length).toBeGreaterThanOrEqual(3);
  expect(ids.some((id) => /^L-/.test(id ?? ""))).toBe(false);
  // The API agrees: each session lists only its own world.
  const token = (await sim.evaluate(() => JSON.parse(sessionStorage.getItem("airis.session") ?? "{}").token)) as string;
  const list = (await (await fetch(`${API}/v1/chats`, { headers: { authorization: `Bearer ${token}` } })).json()) as { chats: Array<{ id: string }> };
  expect(list.chats.every((c) => !c.id.startsWith("L-"))).toBe(true);
  const liveToken = (await live.evaluate(() => JSON.parse(sessionStorage.getItem("airis.session") ?? "{}").token)) as string;
  const liveList = (await (await fetch(`${API}/v1/chats`, { headers: { authorization: `Bearer ${liveToken}` } })).json()) as { chats: Array<{ id: string }> };
  expect(liveList.chats.length).toBeGreaterThan(0);
  expect(liveList.chats.every((c) => c.id.startsWith("L-"))).toBe(true);
  expect((await fetch(`${API}/v1/chats/${liveList.chats[0].id}`, { headers: { authorization: `Bearer ${token}` } })).status).toBe(404);
});

test("Nothing leaves this machine and the page throws no errors", async () => {
  expect(external, `outside requests: ${external.join(", ")}`).toEqual([]);
  expect(pageErrors).toEqual([]);
});
