import { mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { MAILPIT, SCRATCH, T, action, airis, clickAction, closeWith, goTo, inbox, mailbox } from "./helpers";
import { LIVE_PASSWORD, LIVE_USER, LIVE_WEB, PORTS, startStack, type Stack } from "./live-stack";

/**
 * Caira's survey in Live (docs/live-ewallet.md, "Caira Survey"), on its own run of the Live stack (live-stack.ts): the Mock provider, the fake Mailpit.
 * LIVE_PERSONA_ORDER fixes the first chat (L-1001 abusive_reload, whose survey answer in live-ewallet.yaml scores 2). The chat is closed as Resolved
 * through the UI (Verify Identity, Use Suggested Reply, then Close Chat, Resolved, Confirm Close), the Survey On Close card shows, the survey email reaches Mailpit from the Live
 * address, the AI customer answers by email, Read Mailbox reads it, and the score, insight and Airis evaluation show on Caira Survey Insights.
 * A Simulator session never sees any of it. Screenshots (1366 x 768, deviceScaleFactor 2) go to <E2E_OUT_DIR>/live-caira.
 */
let stack: Stack;
let page: Page;
let ctx: BrowserContext;
const external: string[] = [];
const pageErrors: string[] = [];
const SHOTS = `${SCRATCH}/live-caira`;
const API = `http://127.0.0.1:${PORTS.api}`;
const LIVE_FROM = "caira-survey@suterapay.demo";
const shot = (name: string) => page.screenshot({ path: `${SHOTS}/${name}.png`, animations: "disabled" });
const yaml = createRequire(resolve(process.cwd(), "packages/scenarios/package.json"))("yaml") as { parse(s: string): { brand: { survey: { sent: string } }; personas: Array<{ id: string; label: string; surveyReply: { score: number; text: string } }> } };
const live = yaml.parse(readFileSync(resolve(process.cwd(), "packages/scenarios/data/live-ewallet.yaml"), "utf8"));
const persona = live.personas.find((p) => p.id === "abusive_reload")!;
const tokenOf = (p: Page) => p.evaluate(() => JSON.parse(sessionStorage.getItem("airis.session") ?? "{}").token as string);
let ticketId = "";
let surveyId = "";

test.describe.configure({ mode: "serial" });
test.setTimeout(240_000);

test.beforeAll(async ({ browser }) => {
  mkdirSync(SHOTS, { recursive: true });
  // The fake Mailpit outlives a run, and the database starts over with the same case ids: begin with an empty mailbox.
  await fetch(`${MAILPIT}/api/v1/messages`, { method: "DELETE" });
  stack = await startStack({ LIVE_PERSONA_ORDER: "abusive_reload,inquiry_limit,inquiry_device,scam_victim" });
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
  await expect(inbox(page).locator("[data-chat-id]")).toHaveCount(4, { timeout: 90_000 });
});
test.afterAll(async () => { await ctx?.close(); stack?.stop(); });

test("Closing a chat as Resolved shows the Survey On Close card, Sent by Email, in Sutera Pay words", async () => {
  await inbox(page).locator('[data-chat-id="L-1001"]').click();
  await expect(page.getByRole("complementary", { name: "Airis" })).toBeVisible();
  // The agent verifies the customer (the simulator answers the three checks), replies with the suggested reply, and then Close Chat is offered.
  await clickAction(page, "Verify Identity");
  await clickAction(page, "Use Suggested Reply");
  const closeButton = action(page, "Close Chat");
  await expect(closeButton).toBeVisible({ timeout: T });
  await page.screenshot({ path: `${SHOTS}/00-close-chat-button.png`, animations: "disabled" });
  await closeWith(page, "Resolved");
  await expect(airis(page).getByText("Chat Closed · Resolved", { exact: true })).toBeVisible({ timeout: T });
  const closed = (await (await fetch(`${API}/v1/chats/L-1001/airis`, { headers: { authorization: `Bearer ${await tokenOf(page)}` } })).json()) as { closed: { ticketId: string } };
  ticketId = closed.closed.ticketId;
  expect(ticketId).toMatch(/^DEMO-\d+$/);
  surveyId = `S-L-1001`;
  const card = airis(page).locator("section", { has: page.getByRole("heading", { name: "Caira Survey" }) });
  await expect(card).toContainText("Sent by Email", { timeout: T });
  await expect(card).toContainText(live.brand.survey.sent);
  await expect(airis(page).getByText("Chat Closed · Resolved", { exact: true })).toBeVisible();
  await card.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/01-survey-on-close.png`, animations: "disabled" });
});

test("The survey email comes from the Live address, then the AI customer answers it by email", async () => {
  await expect.poll(async () => (await mailbox()).map((m) => m.Subject), { timeout: T }).toContain(`How did we do? (Case ${ticketId})`);
  const all = (await (await fetch(`${MAILPIT}/api/v1/messages?limit=100`)).json()) as { messages: Array<{ ID: string; Subject: string; From: { Address: string }; To: Array<{ Address: string }> }> };
  const sent = all.messages.find((m) => m.Subject === `How did we do? (Case ${ticketId})`)!;
  expect(sent.From.Address).toBe(LIVE_FROM);
  const mail = (await (await fetch(`${MAILPIT}/api/v1/message/${sent.ID}`)).json()) as { Text: string };
  expect(mail.Text).toContain("Sutera Pay Care");
  // The reply is the persona's own words (Mock provider: live-ewallet.yaml), sent to the Live address.
  await expect.poll(async () => (await mailbox()).filter((m) => m.Subject === `Re: How did we do? (Case ${ticketId})`).length, { timeout: T }).toBe(1);
  const reply = (await (await fetch(`${MAILPIT}/api/v1/messages?limit=100`)).json()) as typeof all;
  const r = reply.messages.find((m) => m.Subject.startsWith("Re: How did we do?") && m.Subject.includes(ticketId))!;
  expect(r.To.map((t) => t.Address)).toEqual([LIVE_FROM]);
  // Opening the reply here would mark it read, so its words are checked after Read Mailbox, on the survey.
});

test("Caira Survey Insights is in the Live header, Quality and ROI and Gold Cases are not, and only Live surveys show", async () => {
  const nav = page.getByRole("navigation", { name: "Screens" });
  await expect(nav.getByRole("link", { name: "Caira Survey Insights", exact: true })).toBeVisible();
  for (const shown of ["Quality and ROI", "Gold Cases"]) await expect(nav.getByRole("link", { name: shown, exact: true })).toBeVisible();
  await goTo(page, "Caira Survey Insights");
  await expect(page.getByText("AI Customers · Simulated", { exact: true })).toBeVisible();
  await expect(page.getByText("Simulated Data", { exact: true })).toHaveCount(0);
  const rows = page.getByRole("navigation", { name: "Survey mailbox" }).locator(".sv-row");
  await expect(rows).toHaveCount(1, { timeout: T });
  await expect(rows.first()).toContainText(`${persona.label} · WhatsApp`);
  await expect(rows.first()).toContainText("Sent · Awaiting Reply");
  await expect(page.getByRole("main")).toContainText(`Subject: How did we do? (Case ${ticketId})`);
  await expect(page.getByRole("main")).toContainText("Sutera Pay Care");
  for (const old of ["S-2037", "S-2033", "Mei Ling", "Kirana"]) await expect(page.locator("body")).not.toContainText(old);
  await shot("02-survey-awaiting-reply");
});

test("Read Mailbox reads the AI customer's reply: score, insight and the Airis evaluation", async () => {
  const read = page.getByRole("button", { name: "Read Mailbox", exact: true });
  await expect(read, "the AI customer's reply is waiting in the Live mailbox").toBeEnabled({ timeout: T });
  await read.click();
  const result = page.getByRole("status", { name: "What the Mailbox Read Found" });
  await expect(result).toContainText(`${ticketId} · Score ${persona.surveyReply.score}`, { timeout: T });
  await expect(result).toContainText(`Insight created for ${surveyId}`);
  await expect(result).toContainText(/Unread before 1 · After 0/);
  await expect(result).toContainText(/Evaluation EV-89\d+ started/);
  const insight = page.getByRole("complementary", { name: "Caira insight" });
  const card = (title: string | RegExp) => insight.locator("section", { has: page.getByRole("heading", { name: title }) });
  await expect(card("Score and Sentiment")).toContainText(new RegExp(`Score: ${persona.surveyReply.score} of 5\\s*Sentiment: Negative`));
  await expect(card(/Airis Evaluation Triggered/)).toBeVisible();
  await expect(card("Customer Effort")).toBeVisible();
  await expect(page.getByRole("main").getByText(/Customer reply · /)).toBeVisible();
  await expect(page.getByRole("main")).toContainText(persona.surveyReply.text);
  await shot("03-mailbox-read-evaluation");
});

test("A Simulator session never sees the Live survey, and the Simulator figures stay as they were", async () => {
  const sim = (await (await fetch(`${API}/v1/auth/demo`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ mode: "simulator" }) })).json()) as { token: string };
  const h = { authorization: `Bearer ${sim.token}` };
  const list = (await (await fetch(`${API}/v1/surveys`, { headers: h })).json()) as { items: Array<{ id: string }>; counts: { sent: number; evaluationsTriggered: number } };
  expect(list.items.map((i) => i.id)).not.toContain(surveyId);
  expect(list.counts).toMatchObject({ sent: 4, evaluationsTriggered: 3 });
  expect((await fetch(`${API}/v1/surveys/${surveyId}`, { headers: h })).status).toBe(404);
  const liveToken = await tokenOf(page);
  expect(((await (await fetch(`${API}/v1/surveys`, { headers: { authorization: `Bearer ${liveToken}` } })).json()) as { items: Array<{ id: string }> }).items.map((i) => i.id)).toEqual([surveyId]);
});

test("Nothing leaves this machine and the page throws no errors", async () => {
  expect(external, `outside requests: ${external.join(", ")}`).toEqual([]);
  expect(pageErrors).toEqual([]);
});
