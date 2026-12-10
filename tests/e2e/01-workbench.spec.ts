import { expect, test, type Page } from "@playwright/test";
import {
  JASON, MEI, NADIA, PRIYA, SETTINGS_READ_ONLY, T, action, airis, auditRows, chatIdOf, clickAction, closeWith, composer, dbRows, openApp, openCustomerDetails, rewriteAndSend, row, select, shot, signIn, switchUser, thread,
  type App,
} from "./helpers";

/**
 * Acceptance rows on the live Workbench: Pulse Check, Concurrency, Journey analytics, Identity protection,
 * Real-time monitoring, Abuse intervention, plus the Blinking Alerts setting.
 * One signed-in page for the whole file; the tests run in order because the chats play on from one to the next.
 * Nothing here reloads the page: the agent clicks, the simulator plays the customers.
 */
let app: App;
let page: Page;
let navigations = 0;
let navBase = 0;

test.beforeAll(async ({ browser }) => {
  app = await openApp(browser);
  page = app.page;
  page.on("framenavigated", (f) => { if (f === page.mainFrame()) navigations += 1; });
  await signIn(page);
  navBase = navigations;
});
test.afterAll(async () => { await app.ctx.close(); });

test("Pulse Check: the greeting names Chiew within 2 s of assignment, with no agent action", async () => {
  await expect(page.getByText("You Are Offline")).toBeVisible();
  await page.getByRole("button", { name: /Go Available/ }).click();
  await expect(row(page, NADIA)).toBeVisible({ timeout: T });
  await select(page, NADIA);
  await expect(thread(page).getByText(/I’m Chiew from Kirana Mobile/).first()).toBeVisible({ timeout: 4000 });

  const id = chatIdOf("nadia");
  const [chat] = dbRows<{ created_at: string }>("SELECT created_at FROM chats WHERE id = ?", id);
  const msgs = dbRows<{ sender: string; tag: string | null; sent_at: string; text: string }>("SELECT sender, tag, sent_at, text FROM messages WHERE chat_id = ? ORDER BY sent_at", id);
  const greeting = msgs.find((m) => m.sender === "airis" && /Pulse Check/i.test(m.tag ?? ""));
  expect(greeting, "an Airis Pulse Check greeting").toBeTruthy();
  expect(greeting!.text).toContain("Chiew");
  const ms = Date.parse(greeting!.sent_at) - Date.parse(chat.created_at);
  console.log(`Pulse Check greeting ${ms} ms after assignment`);
  expect(ms, "greeting within 2 s of assignment").toBeLessThan(2000);
  expect(msgs.filter((m) => m.sender === "agent"), "no agent message before the greeting").toHaveLength(0);
  expect(auditRows("chat.message_sent", id), "no agent action recorded").toHaveLength(0);
});

test("Concurrency: four customers arrive, 3 of 3 slots are used and the fourth waits", async () => {
  await expect(row(page, MEI)).toBeVisible({ timeout: T });
  await expect(row(page, JASON)).toBeVisible({ timeout: T });
  await expect(page.getByText("Using 3 of 3 chat slots")).toBeVisible({ timeout: T });
  await expect(row(page, PRIYA)).toBeVisible({ timeout: T });
  await expect(row(page, PRIYA)).toContainText("Waiting for a free slot");
  const sections = dbRows<{ scenario_id: string; section: string }>("SELECT scenario_id, section FROM chats ORDER BY rowid");
  expect(sections.filter((c) => c.section === "active" || c.section === "pulse")).toHaveLength(3);
  expect(sections.find((c) => c.scenario_id.includes("priya"))?.section).toBe("warm");
  await shot(page, "01-three-active-priya-warm");
});

test("Journey analytics: Nadia New Case, Mei Ling Reopened Case, Jason Follow-Up, each with reasons and confidence", async () => {
  const cases: [RegExp, RegExp][] = [[NADIA, /Case Check · New Case/i], [MEI, /Case Check · Reopened Case/i], [JASON, /Case Check · Follow-Up on Open Case/i]];
  for (const [who, verdict] of cases) {
    await select(page, who);
    const card = airis(page).locator("section", { hasText: verdict }).first();
    await expect(card, `Case Check for ${who}`).toBeVisible({ timeout: T });
    await expect(card.getByText(/Confidence \d+%/)).toBeVisible();
    const reasons = card.locator("li");
    expect(await reasons.count(), "at least one reason").toBeGreaterThan(0);
    for (const t of await reasons.allTextContents()) expect(t.trim().length).toBeGreaterThan(10);
  }
  await select(page, MEI);
  await expect(airis(page).getByText(/Confidence 96%/)).toBeVisible();
  await expect(airis(page).getByText(/DEMO-103655/).first()).toBeVisible();
});

test("Identity protection: NRIC is refused before verification, shows 3 s after, a second click re-masks the first, 2 audit rows", async () => {
  await select(page, NADIA);
  const id = chatIdOf("nadia");
  await openCustomerDetails(page);
  const nric = page.getByRole("button", { name: "Show NRIC for three seconds" });
  const phone = page.getByRole("button", { name: "Show phone number for three seconds" });
  const isReveal = (r: { url(): string; request(): { method(): string } }) => r.url().includes(`/v1/chats/${id}/reveal`) && r.request().method() === "POST";

  // Before verification: 403, nothing shown
  await expect(nric).toContainText("••");
  const [denied] = await Promise.all([page.waitForResponse(isReveal), nric.click()]);
  expect(denied.status()).toBe(403);
  await expect(page.getByRole("status").filter({ hasText: "Verify identity first" })).toBeVisible();
  await expect(nric).toContainText("••");
  expect(auditRows("chat.field_revealed", id)).toHaveLength(0);

  await clickAction(page, "Verify Identity");
  await expect(airis(page).getByText(/Verified by Airis/)).toBeVisible({ timeout: T });

  // After verification: the value shows with a 3 s countdown
  const [ok] = await Promise.all([page.waitForResponse(isReveal), nric.click()]);
  expect(ok.status()).toBe(200);
  expect(((await ok.json()) as { ttlSeconds: number }).ttlSeconds).toBe(3);
  await expect(nric).toHaveText(/^\d{6}-\d{2}-\d{4}$/);
  await expect(page.getByText(/Hides in \d s/)).toBeVisible();
  // A second click on another field re-masks the first
  await phone.click();
  await expect(phone).not.toContainText("••");
  await expect(phone).toHaveText(/\d/);
  await expect(nric).toContainText("••");
  const shownAt = Date.now();
  const revealed = auditRows("chat.field_revealed", id);
  expect(revealed, "one audit row per reveal").toHaveLength(2);
  expect(revealed.map((r) => JSON.parse(r.payload ?? "{}").field)).toEqual(["nric", "phone"]);
  expect(JSON.parse(revealed[1].payload ?? "{}").endedPrevious).toBe("nric");
  expect(auditRows("chat.reveal_denied", id)).toHaveLength(1);
  const [{ nric_full: full }] = dbRows<{ nric_full: string }>("SELECT nric_full FROM customers WHERE id = 'cus-nadia'");
  for (const r of [...revealed, ...auditRows("chat.reveal_denied", id)]) expect(r.payload ?? "").not.toContain(full);
  // ... and the phone hides by itself after about 3 s
  await expect(phone).toContainText("••", { timeout: 6000 });
  const shownMs = Date.now() - shownAt;
  console.log(`Phone re-masked ${shownMs} ms after it showed`);
  expect(shownMs).toBeGreaterThan(1500);
});

test("Real-time monitoring: Nadia's promise is blocked with a reason and rewrite and never reaches the customer", async () => {
  await select(page, NADIA);
  await clickAction(page, "Use Suggested Reply");
  await expect(composer(page)).toHaveValue(/guarantee/i);
  await clickAction(page, "Send");
  const alert = page.getByRole("alert").filter({ hasText: "Message Blocked" });
  await expect(alert).toBeVisible({ timeout: T });
  await expect(alert).toContainText(/won’t pay anything extra/);
  await expect(alert).toContainText("Articulator AI Rewrite");
  await expect(alert).toContainText(/Asia Roam is RM 38/);
  await shot(page, "02-nadia-blocked");
  await expect(thread(page).getByText(/guarantee/i)).toHaveCount(0);
  const id = chatIdOf("nadia");
  const blocked = dbRows<{ original: string; rewrite: string }>("SELECT original, rewrite FROM interventions WHERE chat_id = ? AND kind = 'message_block'", id);
  expect(blocked).toHaveLength(1);
  expect(blocked[0].original).toMatch(/guarantee/i);
  expect(blocked[0].rewrite).toMatch(/Asia Roam is RM 38/);
  expect(dbRows("SELECT 1 FROM messages WHERE chat_id = ? AND sender = 'agent' AND text LIKE '%guarantee%'", id), "blocked text is not a sent message").toHaveLength(0);

  // Send is off while the composer holds the blocked original; the rewrite waits in the preview
  await expect(action(page, "Send")).toBeDisabled();
  await expect(composer(page)).toHaveValue(/guarantee/i);
  await expect(thread(page).getByText(/Asia Roam is RM 38 for 7 days/)).toHaveCount(0);
  await action(page, "Use Rewrite").click();
  await expect(composer(page)).toHaveValue(/Asia Roam is RM 38 for 7 days/);
  await expect(thread(page).getByText(/Asia Roam is RM 38 for 7 days/), "Use Rewrite does not send").toHaveCount(0);
  await expect(page.getByText(/Rewrite applied · Passed the Airis check · Review and send/)).toBeVisible({ timeout: T });
  await expect(action(page, "Send")).toBeEnabled({ timeout: T });
  await action(page, "Send").click();
  await expect(thread(page).getByText(/Asia Roam is RM 38 for 7 days/).first()).toBeVisible({ timeout: T });
  await expect(thread(page).getByText(/guarantee/i)).toHaveCount(0);
  await expect(alert).toHaveCount(0, { timeout: T });
  expect(dbRows("SELECT 1 FROM messages WHERE chat_id = ? AND text LIKE '%guarantee%' AND sender != 'customer'", id)).toHaveLength(0);
});

test("Concurrency: the fourth customer is assigned when a chat closes", async () => {
  await closeWith(page, "Resolved");
  await expect(airis(page).getByText("Chat Closed", { exact: true })).toBeVisible({ timeout: T });
  await expect(page.getByText("Chat Closed · Resolved").first()).toBeVisible();
  await expect(thread(page).getByText(/guarantee/i)).toHaveCount(0);
  await expect(airis(page).getByText(/Caira Survey/)).toBeVisible();
  await shot(page, "03-nadia-closed");
  await expect(row(page, PRIYA)).not.toContainText("Waiting for a free slot", { timeout: T });
  await expect.poll(() => dbRows<{ section: string }>("SELECT section FROM chats WHERE scenario_id LIKE '%priya%'")[0]?.section, { timeout: T }).not.toBe("warm");
  await expect(page.getByText("Using 3 of 3 chat slots")).toBeVisible();
});

test("Mei Ling plays to a reopened case with the survey held", async () => {
  await select(page, MEI);
  await expect(airis(page).getByText(/Case Check · Reopened Case/)).toBeVisible({ timeout: T });
  await clickAction(page, "Use Suggested Reply");
  await expect(thread(page).getByText(/running a line check now/)).toBeVisible({ timeout: T });
  await clickAction(page, "Send");
  await expect(thread(page).getByText(/booked a technician for tomorrow/)).toBeVisible({ timeout: T });
  await closeWith(page, "Pending Technician");
  await expect(airis(page).getByText("Chat Closed", { exact: true })).toBeVisible({ timeout: T });
  await expect(page.getByText("Chat Closed · Case Open, Technician Booked").first()).toBeVisible();
  await expect(airis(page).getByText(/Case: Reopened Case/)).toBeVisible();
  await expect(airis(page).getByText(/Caira Survey/)).toBeVisible();
  await expect(airis(page).getByText(/Held/).first()).toBeVisible();
  await shot(page, "04-mei-closed");
});

test("Abuse intervention: warning 1, warning 2, polite closure, incident, supervisor alert and support card", async () => {
  await select(page, JASON);
  await expect(airis(page).getByText(/Case Check · Follow-Up on Open Case/i)).toBeVisible({ timeout: T });
  // The Waiting for toggle is one button in the composer row, wholly left of Send, level with it (docs/waiting-switch.md).
  const wait = page.getByRole("button", { name: /^Waiting for (Agent|Customer)$/ });
  await expect(wait).toHaveCount(1);
  const [wb, sb] = [(await wait.boundingBox())!, (await action(page, "Send").boundingBox())!];
  expect(wb.x + wb.width, "toggle left of Send").toBeLessThanOrEqual(sb.x);
  expect(Math.abs(wb.y - sb.y), "same row as Send").toBeLessThan(2);
  await clickAction(page, "Send");
  await expect(thread(page).getByText(/This is a first reminder/)).toBeVisible({ timeout: T });
  await expect(thread(page).getByText(/final reminder/)).toBeVisible({ timeout: T });
  await expect(airis(page).getByText("Supervisor Alerted", { exact: true })).toBeVisible({ timeout: T });
  await expect(airis(page).getByText("Agent Support Check")).toBeVisible();
  await expect(thread(page).getByText(/closing this chat now under our respectful communication policy/)).toBeVisible({ timeout: T });
  await expect(airis(page).getByText(/INC-\d{4}-\d{4}/).first()).toBeVisible({ timeout: T });
  await expect(airis(page).getByText("Chat Closed", { exact: true })).toBeVisible({ timeout: T });
  await expect(page.getByText("Chat Closed by Airis · Abuse Policy").first()).toBeVisible();
  await expect(airis(page).getByText(/Case: Follow-Up on Open Case/).first()).toBeVisible();
  await shot(page, "05-jason-closed");

  const id = chatIdOf("jason");
  const steps = dbRows<{ kind: string; number: number | null }>("SELECT kind, number FROM interventions WHERE chat_id = ? ORDER BY rowid", id);
  expect(steps.map((s) => `${s.kind}${s.number ?? ""}`)).toEqual(["abuse_warning1", "abuse_warning2", "policy_close"]);
  const inc = dbRows<{ supervisor_alerted: number; kind: string }>("SELECT kind, supervisor_alerted FROM incidents WHERE chat_id = ?", id);
  expect(inc).toHaveLength(1);
  expect(inc[0].supervisor_alerted).toBe(1);
  expect(auditRows("airis.supervisor_alerted", id).length).toBeGreaterThan(0);
  const customerLines = dbRows<{ n: number }>("SELECT COUNT(*) AS n FROM messages WHERE chat_id = ? AND sender = 'customer'", id)[0].n;
  expect(customerLines, "the customer kept replying through both warnings").toBeGreaterThanOrEqual(3);
});

test("Blinking Alerts: Chiew sees the setting read only; Rina K. (Team Lead) turns blinking off and on again", async () => {
  await select(page, JASON);
  const pill = airis(page).locator(".blink").first();
  const running = () => page.evaluate(() => document.getAnimations().filter((a) => (a as CSSAnimation).animationName === "d3-blink" && a.playState === "running").length);
  // The turn arrows have their own switch (Animate Turn Arrows), so they are not counted here.
  const all = () => page.evaluate(() => document.getAnimations().filter((a) => a.playState === "running" && !String((a as CSSAnimation).animationName).startsWith("wb-turn")).length);
  const toggle = () => page.getByRole("switch", { name: "Blinking Alerts" });
  const settings = () => page.getByRole("button", { name: "Settings", exact: true });
  /** Rina K. flips the switch, then Chiew takes the Workbench back with Jason open. */
  const teamLeadSets = async (on: boolean) => {
    await switchUser(page, "Rina K.");
    await settings().click();
    await expect(page.getByRole("menu", { name: "Settings" }).getByText(SETTINGS_READ_ONLY)).toHaveCount(0);
    await expect(toggle()).toHaveAttribute("aria-checked", String(!on));
    await toggle().click();
    await expect(toggle()).toHaveAttribute("aria-checked", String(on));
    await page.keyboard.press("Escape");
    await switchUser(page, "Chiew");
    await select(page, JASON);
  };

  await expect(pill, "a very critical item blinks").toBeVisible();
  await expect.poll(running).toBeGreaterThan(0);
  // Chiew is an agent: the value shows, the switch does not move.
  await settings().click();
  await expect(page.getByRole("menu", { name: "Settings" }).getByText(SETTINGS_READ_ONLY)).toBeVisible();
  await expect(toggle()).toHaveAttribute("aria-checked", "true");
  await expect(toggle()).toBeDisabled();
  await page.keyboard.press("Escape");

  await teamLeadSets(false);
  await expect(page.locator("html")).toHaveAttribute("data-blink", "off");
  await expect(pill).toBeVisible({ timeout: T });
  await expect.poll(running).toBe(0);
  await expect.poll(all, "no element has an active animation").toBe(0);
  expect(await pill.evaluate((e) => getComputedStyle(e).animationName)).toBe("none");
  const changed = auditRows("settings.updated", "blinkEnabled");
  expect(changed.map((r) => r.actor)).toEqual(["rina"]);
  await shot(page, "07-blink-off");
  await teamLeadSets(true);
  await expect(page.locator("html")).toHaveAttribute("data-blink", "on");
  await expect.poll(running).toBeGreaterThan(0);
});

test("Priya plays on and the Ended section holds all four chats, with no page navigation after sign-in", async () => {
  await select(page, PRIYA);
  await expect(page.getByText(/Assigned to Chiew/)).toBeVisible();
  await expect(thread(page).getByText(/Thanks for waiting/)).toBeVisible({ timeout: T });
  await clickAction(page, "Use Suggested Reply");
  await closeWith(page, "Resolved");
  await expect(page.getByText("Chat Closed · Resolved").first()).toBeVisible({ timeout: T });
  await expect(page.getByText("No ended chats yet.")).toHaveCount(0);
  expect(dbRows<{ n: number }>("SELECT COUNT(*) AS n FROM chats WHERE section = 'ended'")[0].n).toBe(4);
  expect(navigations, "no page navigation after sign-in").toBe(navBase);
  await shot(page, "06-end");
});

test("Wi-Fi off: the browser asked only this machine, with no page errors", () => {
  expect(app.external).toEqual([]);
  expect(app.pageErrors).toEqual([]);
});
