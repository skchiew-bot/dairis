import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { MEI, SCRATCH, SETTINGS_READ_ONLY, T, action, composer, inbox, select, switchUser, teamLeadAuth, thread } from "./helpers";
import { PAUSE_WEB, PORTS, startStack, type Stack } from "./pause-stack";

/**
 * Message Sent and the Send Pause (docs/send-pause.md section 4). Mei Ling's chat: the Message Sent line, the paused Send button,
 * the unlock by a customer reply and the unlock by the clock. Runs on its own stack (pause-stack.ts) with SEND_PAUSE=off, reminders
 * and reply consolidation off; the spec turns the pause on through PUT /v1/settings/chat-timing as Rina K. (only a Team Lead may change
 * settings). The agent only clicks what the UI offers; the browser may ask only this machine. Screenshots (1366 x 768, deviceScaleFactor 2) go to <E2E_OUT_DIR>/send-pause.
 */
let stack: Stack;
let page: Page;
const external: string[] = [];
const pageErrors: string[] = [];
const SHOTS = `${SCRATCH}/send-pause`;
const shot = (name: string) => page.screenshot({ path: `${SHOTS}/${name}.png`, animations: "disabled" });
const API = `http://127.0.0.1:${PORTS.api}`;
/** Rina K. (Team Lead) sets the pause; nobody else may. */
const setPause = async (sendPauseSec: number) => {
  const r = await fetch(`${API}/v1/settings/chat-timing`, { method: "PUT", headers: { "content-type": "application/json", ...(await teamLeadAuth(API)) }, body: JSON.stringify({ sendPauseSec }) });
  expect(r.status).toBe(200);
};
/** The pause as the API holds it, read as Rina K.: every route but sign-in needs a session or the simulator's key (docs/delivery/04-api-specification.md). */
const pauseNow = async () => ((await (await fetch(`${API}/v1/settings/chat-timing`, { headers: await teamLeadAuth(API) })).json()) as { sendPauseSec: number }).sendPauseSec;

test.describe.configure({ mode: "serial" });
test.setTimeout(240_000);

const line = () => page.locator("[data-send-pause]");
const sendButton = () => page.getByRole("button", { name: /^Send(, paused for \d+ seconds?)?$/ }).last();
const quietItem = (name: string) => page.getByRole("menuitem", { name });
const demo = async (name: string) => {
  await page.getByRole("button", { name: "More Chat Actions" }).click();
  await quietItem(name).click();
};

test.beforeAll(async ({ browser }) => {
  mkdirSync(SHOTS, { recursive: true });
  stack = await startStack();
  const ctx = await browser.newContext({ baseURL: PAUSE_WEB, viewport: { width: 1366, height: 768 }, deviceScaleFactor: 2 });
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

test("With the pause off by SEND_PAUSE=off there is no Message Sent line; the spec then sets 30 s through the settings route", async () => {
  expect((await fetch(`${API}/v1/settings/chat-timing`)).status, "no session: nothing to read").toBe(401);
  expect(await pauseNow()).toBe(0);
  const signedOut = await fetch(`${API}/v1/settings/chat-timing`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ sendPauseSec: 30 }) });
  expect(signedOut.status, "no session: refused").toBe(401);
  await setPause(30);
  expect(await pauseNow()).toBe(30);
  await select(page, MEI);
  await expect(thread(page).getByText("Yes, still here.")).toBeVisible({ timeout: T });
  await expect(line()).toHaveCount(0);
});

test("Customer goes quiet, a reply goes out: Message Sent shows, Send reads Send · 0:2x and is disabled, the box still takes typing", async () => {
  await demo("Customer Goes Quiet (Demo)");
  await action(page, "Use Suggested Reply").click();
  await expect(line()).toBeVisible({ timeout: T });
  await expect(line().getByText("Message Sent", { exact: true })).toBeVisible();
  // With another chat waiting on the agent, the line names that customer instead (ChatDetail.sendPauseNext).
  await expect(line()).toContainText(/(Focus on your other chats|\S.* has waited \d+:\d\d)\. Send unlocks in 0:\d\d, or as soon as the customer replies\./);
  const send = sendButton();
  await expect(send).toBeDisabled();
  await expect(send).toHaveText(/^Send · 0:(2\d|30)$/);
  await expect(send).toHaveAttribute("aria-label", /^Send, paused for \d+ seconds?$/);
  await expect(composer(page)).toBeEnabled();
  await composer(page).fill("One more thing while you wait.");
  await expect(composer(page)).toHaveValue("One more thing while you wait.");
  await expect(send).toBeDisabled();
  // Pastel green pill, no red anywhere in the line.
  const bg = await line().getByText("Message Sent", { exact: true }).evaluate((e) => getComputedStyle(e.closest("span")!).backgroundColor);
  expect(bg).toBe("rgb(227, 244, 234)");
  await shot("01-message-sent");
});

test("A customer reply ends the pause before 30 s: the line goes and Send is back", async () => {
  await demo("Customer Replies Again (Demo)");
  // The simulator now answers this chat; its message ends the pause at once.
  await expect(line()).toHaveCount(0, { timeout: 25_000 });
  await expect(sendButton()).toBeEnabled({ timeout: T });
  await expect(sendButton()).toHaveText("Send");
  await shot("02-unlocked-by-reply");
});

test("A 3 s pause: the line goes by itself after about 3 s and a send during it is refused with the API's message", async () => {
  await setPause(3);
  await demo("Customer Goes Quiet (Demo)");
  await composer(page).fill("Your plan includes 5 GB of data for the week.");
  await sendButton().click();
  await expect(line()).toBeVisible({ timeout: T });
  await expect(sendButton()).toBeDisabled();
  const started = Date.now();
  await expect(line()).toHaveCount(0, { timeout: 15_000 });
  const took = Date.now() - started;
  expect(took).toBeLessThan(6000);
  await composer(page).fill("It also works in Japan.");
  await expect(sendButton()).toBeEnabled();
  // A send that reaches the API during the pause (as from a second tab) is refused with its message, never in red.
  await setPause(120);
  await sendButton().click();
  const refusal = page.getByText(/^Message sent\. Send unlocks in \d+ seconds?, or as soon as the customer replies\.$/);
  await expect(refusal).toBeVisible({ timeout: T });
  expect(await refusal.evaluate((e) => getComputedStyle(e).color)).not.toBe("rgb(200, 16, 46)");
  await expect(sendButton()).toBeDisabled({ timeout: T });
  await expect(composer(page)).toHaveValue("It also works in Japan.");
  const refused = await page.evaluate(async (id) => {
    const r = await fetch(`/v1/chats/${id}/messages`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "Second tab send." }) });
    return { status: r.status, body: await r.json() };
  }, (await inbox(page).locator("[data-chat-id]").filter({ hasText: MEI }).getAttribute("data-chat-id"))!);
  expect(refused.status).toBe(409);
  expect(refused.body).toMatchObject({ code: "send_paused", message: expect.stringMatching(/^Message sent\. Send unlocks in \d+ seconds?, or as soon as the customer replies\.$/) });
  await setPause(30);
});

test("Settings: Pause Send After a Reply shows with its caption, read only for Chiew; Rina K. saves a new value", async () => {
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("menuitem", { name: "Chat Timing Settings" }).click();
  const field = page.getByRole("spinbutton", { name: "Pause Send After a Reply (Sec)" });
  await expect(field).toHaveValue("30", { timeout: T });
  await expect(page.getByText("Send switches off for this long after a reply goes out, or until the customer replies. 0 turns it off.")).toBeVisible();
  await expect(page.getByText(SETTINGS_READ_ONLY)).toBeVisible();
  await expect(field).toBeDisabled();
  await switchUser(page, "Rina K.");
  await expect(field).toBeEnabled();
  await field.fill("45");
  await page.getByRole("button", { name: "Save Chat Timing" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible({ timeout: T });
  expect(await pauseNow()).toBe(45);
  await field.scrollIntoViewIfNeeded();
  await shot("03-settings");
  await switchUser(page, "Chiew");
});

test("Nothing left this machine and the page threw no errors", async () => {
  expect(external).toEqual([]);
  expect(pageErrors).toEqual([]);
});
