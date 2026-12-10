import { expect, test, type Page } from "@playwright/test";
import { MEI, NADIA, T, action, composer, dbRowsFrom, goTo, inbox, select, switchUser, thread } from "./helpers";
import { EVIDENCE, bearerFor, blockedBy, startStack, type Stack } from "./wave2-stack";

/**
 * The composer guards on WhatsApp chats (docs/behavioral-intelligence.md 5.3 to 5.6): a validation hard stop and a validation warning on
 * Nadia's chat, the pending party Airis reads from a delivered reply, then the send cooldown with its override and the customer burst
 * guard on Mei Ling's chat. Runs on its own stack (wave2-stack.ts, "guards") with the scripted run, the Mock provider and the send pause
 * off until Rina K. turns it on in Settings. The agent only clicks what the UI offers; the customer's burst comes through the presenter's
 * customer-message route, as the Demo Control Center sends it. The browser may ask only this machine.
 */
let stack: Stack;
let page: Page;
const external: string[] = [];
const pageErrors: string[] = [];
const shot = (name: string) => page.screenshot({ path: `${EVIDENCE}/${name}.png`, animations: "disabled" });

test.describe.configure({ mode: "serial" });
test.setTimeout(240_000);

const sendButton = () => page.getByRole("button", { name: /^Send(, paused for \d+ seconds?)?$/ }).last();
const pauseLine = () => page.locator("[data-send-pause]");
const validation = () => page.getByRole("group", { name: "Response Validation" });
const chatIdOf = async (name: RegExp) => (await inbox(page).locator("[data-chat-id]").filter({ hasText: name }).getAttribute("data-chat-id"))!;
const audits = (action: string, target: string) => dbRowsFrom<{ actor: string; payload: string | null }>(stack.db, "SELECT actor, payload FROM audit_events WHERE action = ? AND target = ? ORDER BY rowid", action, target);
/** The presenter writes as the customer: POST /v1/demo/customer-message, the route the Demo Control Center's Customer View uses. */
let presenter: { authorization: string } | null = null;
async function asCustomer(chatId: string, text: string) {
  const auth = (presenter ??= await bearerFor(stack.api, "chiew"));
  const r = await fetch(`${stack.api}/v1/demo/customer-message`, { method: "POST", headers: { "content-type": "application/json", ...auth }, body: JSON.stringify({ chatId, text }) });
  expect(r.status).toBe(200);
}
async function demoMenu(item: string) {
  await page.getByRole("button", { name: "More Chat Actions" }).click();
  await page.getByRole("menuitem", { name: item }).click();
}
async function openAuditTrail() {
  await page.getByRole("button", { name: "Audit Trail" }).click();
  const dialog = page.getByRole("dialog", { name: "Audit Trail" });
  await expect(dialog).toBeVisible({ timeout: T });
  return dialog;
}
async function closeAuditTrail() {
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Audit Trail" })).toHaveCount(0);
}

test.beforeAll(async ({ browser }) => {
  stack = await startStack("guards");
  const ctx = await browser.newContext({ baseURL: stack.web, viewport: { width: 1366, height: 768 }, deviceScaleFactor: 1 });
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

test("A hard stop: \"I guarantee you won't pay anything extra\" shows Message Blocked with Use Rewrite, and nothing reaches the customer", async () => {
  await select(page, NADIA);
  await expect(thread(page).locator("text=/Tokyo/").first()).toBeVisible({ timeout: T });
  await demoMenu("Customer Goes Quiet (Demo)");
  const id = await chatIdOf(NADIA);
  const text = "I guarantee you won't pay anything extra.";
  await composer(page).fill(text);
  await action(page, "Send").click();
  const blocked = page.getByRole("alert").filter({ hasText: "Message Blocked" });
  await expect(blocked).toBeVisible({ timeout: T });
  await expect(blocked.getByRole("button", { name: "Use Rewrite" })).toBeVisible();
  await expect(thread(page).getByText(text, { exact: true })).toHaveCount(0);
  expect(audits("chat.message_blocked", id)).toHaveLength(1);
  await shot("22-guards-hard-stop");
  // Use Rewrite puts Airis's rewrite in the box and checks it; Send is the agent's own click.
  await blocked.getByRole("button", { name: "Use Rewrite" }).click();
  await expect(composer(page)).not.toHaveValue(text, { timeout: T });
  const rewrite = await composer(page).inputValue();
  expect(rewrite).not.toMatch(/guarantee/i);
  await expect(page.getByText("Rewrite applied · Passed the Airis check · Review and send")).toBeVisible({ timeout: T });
  await expect(action(page, "Send")).toBeEnabled({ timeout: T });
  await action(page, "Send").click();
  await expect(thread(page).getByText(rewrite, { exact: true })).toBeVisible({ timeout: T });
});

test("A warning: a wrong price shows Airis Warns Before Sending; Send Anyway sends it and the Audit Trail records the decision", async () => {
  const id = await chatIdOf(NADIA);
  const text = "Asia Roam is RM 40 for 7 days with 5 GB of data.";
  await composer(page).fill(text);
  await action(page, "Send").click();
  const card = validation();
  await expect(card).toBeVisible({ timeout: T });
  await expect(card).toHaveAttribute("data-validation", "warn");
  await expect(card.getByText("Airis Warns Before Sending", { exact: true })).toBeVisible();
  const row = card.locator('[data-criterion="accuracy"]');
  await expect(row).toHaveAttribute("data-action", "warn");
  await expect(row).toContainText("Warning");
  await expect(row).toContainText("Accuracy");
  await expect(row).toContainText("Evidence: RM 40");
  await expect(card.getByText("Send Anyway is recorded as your decision.")).toBeVisible();
  // Nothing went out yet: the draft stays in the box.
  await expect(thread(page).getByText(text, { exact: true })).toHaveCount(0);
  await expect(composer(page)).toHaveValue(text);
  await shot("22-guards-warning");
  await card.getByRole("button", { name: "Send Anyway" }).click();
  await expect(thread(page).getByText(text, { exact: true })).toBeVisible({ timeout: T });
  await expect(composer(page)).toHaveValue("");
  // The reply went out: the card keeps the warning for the record but no longer asks for a decision on it.
  await expect(card.getByText("Sent · Guidance from Airis", { exact: true })).toBeVisible({ timeout: T });
  await expect(card.locator('[data-criterion="accuracy"]')).toContainText("Evidence: RM 40");
  await expect(page.getByText("Airis Warns Before Sending", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Send Anyway" })).toHaveCount(0);
  await expect.poll(() => audits("chat.validation_acknowledged", id).length, { timeout: T }).toBe(1);
  expect(JSON.parse(audits("chat.validation_acknowledged", id)[0].payload!)).toMatchObject({ criteria: ["accuracy"] });
  const dialog = await openAuditTrail();
  await expect(dialog.locator("tbody tr").filter({ hasText: "Warnings Acknowledged" })).toContainText("Agent sent after reading the warnings", { timeout: T });
  await expect(dialog.locator("tbody tr").filter({ hasText: "Warnings Acknowledged" })).toContainText("Chiew");
  await expect(dialog.locator("tbody tr").filter({ hasText: "Reply Blocked" }).first()).toBeVisible();
  await closeAuditTrail();
});

test("A reply that says the case is escalated moves the Waiting control to the internal team, detected by Airis", async () => {
  await select(page, MEI);
  await expect(thread(page).locator("text=/WiFi keeps dropping/").first()).toBeVisible({ timeout: T });
  await demoMenu("Customer Goes Quiet (Demo)");
  const id = await chatIdOf(MEI);
  await expect(page.locator("[data-pending-party]")).toHaveAttribute("data-pending-party", "agent");
  const text = "I have escalated this to our network team so they can check why your WiFi drops every evening.";
  await composer(page).fill(text);
  await action(page, "Send").click();
  await expect(thread(page).getByText(text, { exact: true })).toBeVisible({ timeout: T });
  await expect(page.locator("[data-pending-party]")).toHaveAttribute("data-pending-party", "internal", { timeout: T });
  await expect(page.getByRole("button", { name: "Waiting for Internal Team", exact: true })).toBeVisible();
  await expect(page.locator("[data-waiting-caption]")).toHaveText("Detected by Airis · Another team · Until the next message");
  await expect(inbox(page).locator(`[data-chat-id="${id}"] [data-pending-note="internal"]`)).toBeVisible({ timeout: T });
  expect(audits("chat.pending_party_detected", id).map((a) => JSON.parse(a.payload!))).toEqual([expect.objectContaining({ party: "internal", phrase: "escalated this to our" })]);
  const dialog = await openAuditTrail();
  await expect(dialog.locator("tbody tr").filter({ hasText: "Internal Investigation Detected" })).toBeVisible({ timeout: T });
  await closeAuditTrail();
});

test("Settings › Conversation Pacing: Allow Urgent Override is on by default and read only for Chiew; Rina K. turns the 30 s cooldown on", async () => {
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("menuitem", { name: "Chat Timing Settings" }).click();
  const override = page.getByRole("switch", { name: "Allow Urgent Override" });
  await expect(override).toHaveAttribute("aria-checked", "true", { timeout: T });
  await expect(override).toBeDisabled();
  await expect(page.getByRole("switch", { name: "Burst Guard" })).toHaveAttribute("aria-checked", "true");
  await switchUser(page, "Rina K.");
  await expect(override).toBeEnabled({ timeout: T });
  await expect(override).toHaveAttribute("aria-checked", "true");
  const pause = page.getByRole("spinbutton", { name: "Pause Send After a Reply (Sec)" });
  await expect(pause).toBeEnabled();
  await pause.fill("30");
  await page.getByRole("button", { name: "Save Chat Timing" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved. New timings apply from the next check." })).toBeVisible({ timeout: T });
  expect(((await (await fetch(`${stack.api}/v1/settings/chat-timing`, { headers: await bearerFor(stack.api, "rina") })).json()) as { sendPauseSec: number }).sendPauseSec).toBe(30);
  await switchUser(page, "Chiew");
  await goTo(page, "Workbench");
  await expect(page.getByRole("heading", { name: "My Chats" })).toBeVisible({ timeout: T });
});

test("After a send, Send counts down and the line names the next waiting customer; Send During Cooldown with a reason sends and is audited", async () => {
  await select(page, MEI);
  const id = await chatIdOf(MEI);
  await expect(thread(page).getByText(/^I have escalated this to our network team/)).toBeVisible({ timeout: T });
  // The cooldown counts from the last reply, so the escalation reply above (sent before it was on) may hold Send now. The customer's
  // answer ends a cooldown at once.
  await asCustomer(id, "Okay, thank you.");
  await expect(thread(page).getByText("Okay, thank you.")).toBeVisible({ timeout: T });
  await expect(action(page, "Send")).toBeVisible({ timeout: T });
  await expect(pauseLine()).toHaveCount(0);
  await composer(page).fill("Thank you for your patience. I am running a line test on your WiFi now.");
  await action(page, "Send").click();
  await expect(pauseLine()).toBeVisible({ timeout: T });
  await expect(pauseLine().getByText("Message Sent", { exact: true })).toBeVisible();
  const send = sendButton();
  await expect(send).toBeDisabled();
  await expect(send).toHaveText(/^Send · 0:(2\d|30)$/);
  // The line names the other chat that has waited longest on the agent; its name opens that chat.
  const next = pauseLine().locator("[data-pause-next]");
  await expect(next).toBeVisible({ timeout: T });
  const nextId = (await next.getAttribute("data-pause-next"))!;
  expect(nextId).not.toBe(id);
  const nextName = (await next.textContent())!.trim();
  await expect(inbox(page).locator(`[data-chat-id="${nextId}"]`)).toContainText(nextName);
  await expect(pauseLine()).toContainText(new RegExp(`${nextName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} has waited \\d+:\\d\\d\\. Send unlocks in 0:\\d\\d, or as soon as the customer replies\\.`));

  // A correction during the cooldown: the API refuses a plain send and offers the reasons; the agent picks one and sends now.
  const correction = "Sorry, a correction: the line test checks your WiFi line, so please keep the router switched on.";
  await composer(page).fill(correction);
  await page.getByRole("button", { name: "Send During Cooldown" }).click();
  const card = page.getByRole("group", { name: "Send During the Cooldown" });
  await expect(card).toBeVisible({ timeout: T });
  await expect(card).toContainText(/Message sent\. Send unlocks in \d+ seconds?, or as soon as the customer replies\./);
  const reasons = card.getByRole("radiogroup", { name: "Reason to Send Now" }).getByRole("radio");
  await expect(reasons).toHaveText(["Correction", "Urgent Safety", "Customer Requested", "Essential Information"]);
  await expect(card.getByRole("button", { name: "Send Now" })).toBeDisabled();
  await card.getByRole("radio", { name: "Correction" }).click();
  await expect(card.getByRole("radio", { name: "Correction" })).toHaveAttribute("aria-checked", "true");
  await card.getByRole("textbox", { name: "Note for the Audit Trail" }).fill("Router advice was missing");
  await shot("22-guards-cooldown-override");
  await card.getByRole("button", { name: "Send Now" }).click();
  await expect(thread(page).getByText(correction, { exact: true })).toBeVisible({ timeout: T });
  await expect(page.locator("[data-guard-caption]")).toHaveText("Sent during the cooldown · Correction", { timeout: T });
  await expect(card).toHaveCount(0);
  const rows = audits("chat.send_pause_override", id).map((a) => JSON.parse(a.payload!));
  expect(rows).toEqual([expect.objectContaining({ reason: "correction", note: "Router advice was missing" })]);
  const dialog = await openAuditTrail();
  const override = dialog.locator("tbody tr").filter({ hasText: "Cooldown Overridden" });
  await expect(override).toBeVisible({ timeout: T });
  await expect(override).toContainText("Agent sent with a reason");
  await expect(override).toContainText("Chiew");
  await closeAuditTrail();
});

test("A customer burst: three quick messages show the burst note and one warning; the agent can still send", async () => {
  const id = await chatIdOf(MEI);
  // The presenter writes as the customer three times in a row.
  for (const text of ["Hello, are you still there?", "The WiFi dropped again just now.", "It always happens around 8 pm."]) await asCustomer(id, text);
  await expect(thread(page).getByText("It always happens around 8 pm.")).toBeVisible({ timeout: T });
  // The customer's messages end the cooldown; the burst note shows in the composer and on the inbox row.
  await expect(pauseLine()).toHaveCount(0, { timeout: T });
  const note = page.locator("[data-burst]");
  await expect(note).toBeVisible({ timeout: T });
  await expect(note).toContainText(/^The customer sent 3 messages in \d+ seconds?\. Read them all, then answer in one reply\.$/);
  // The inbox row's short note counts the same burst, never as 0 s.
  await expect(inbox(page).locator(`[data-chat-id="${id}"] [data-burst-note]`)).toHaveText(/^3 messages in [1-9]\d* s$/);

  const reply = "Thanks for the details. The drops around 8 pm match the line fault, so I am booking a technician for you.";
  await composer(page).fill(reply);
  await expect(sendButton()).toBeEnabled({ timeout: T });
  await sendButton().click();
  const guard = page.locator("[data-burst-guard]");
  await expect(guard).toBeVisible({ timeout: T });
  await expect(guard).toContainText("The customer is still explaining");
  await expect(guard).toContainText(/3 messages so far · Ready in \d+:\d\d/);
  await expect(guard.getByRole("button", { name: "Send Anyway" })).toBeEnabled();
  await expect(thread(page).getByText(reply, { exact: true })).toHaveCount(0);
  expect(audits("chat.burst_guard_warned", id)).toHaveLength(1);
  await shot("22-guards-burst");
  // One warning per burst: the agent presses Send again and the reply goes out with no second warning.
  await expect(sendButton()).toBeEnabled({ timeout: T });
  await sendButton().click();
  await expect(thread(page).getByText(reply, { exact: true })).toBeVisible({ timeout: T });
  await expect(guard).toHaveCount(0);
  expect(audits("chat.burst_guard_warned", id)).toHaveLength(1);
  const dialog = await openAuditTrail();
  await expect(dialog.locator("tbody tr").filter({ hasText: "Customer Still Explaining" })).toHaveCount(1, { timeout: T });
  await closeAuditTrail();
});

test("Nothing left this machine and the page threw no errors", async () => {
  expect(external).toEqual([]);
  expect(blockedBy("guards"), "the API and simulator made no outside connection").toEqual([]);
  expect(pageErrors).toEqual([]);
});
