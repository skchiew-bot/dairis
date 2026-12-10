import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { JASON, MEI, NADIA, PRIYA, SCRATCH, SETTINGS_READ_ONLY, T, action, airis, clickAction, composer, dbRowsFrom, row, select, switchUser, teamLeadAuth, thread } from "./helpers";
import { MOODS_WEB, PORTS, startStack, type Stack } from "./moods-stack";

/**
 * Customer moods, the inbox order and row layout, and chat reminders (docs/inbox-reminders-moods.md section 5).
 * It runs on its own stack (see moods-stack.ts) with CHAT_REMINDERS=off; the quiet-customer walk turns reminders on
 * through PUT /v1/settings/chat-timing as Rina K. (only a Team Lead may change settings). The people only click what the UI offers;
 * the browser may ask only this machine.
 * Screenshots (1366 x 768, deviceScaleFactor 2) go to <E2E_OUT_DIR>/moods.
 */
let stack: Stack;
let page: Page;
const external: string[] = [];
const pageErrors: string[] = [];
const SHOTS = `${SCRATCH}/moods`;
const DB = `${SCRATCH}/e2e-moods.db`;
const rows = <R = Record<string, unknown>>(sql: string, ...p: unknown[]) => dbRowsFrom<R>(DB, sql, ...p);
const shot = (name: string) => page.screenshot({ path: `${SHOTS}/${name}.png` });

test.describe.configure({ mode: "serial" });
test.setTimeout(300_000);

type Summary = { id: string; customerName: string; section: string; queued: boolean; waitingOn: "agent" | "customer" | null; waitingSince: string | null; lastCustomerAt: string | null; customerReplySec: number | null; waitLevel: string | null; reminders: { sent: number; of: number; closesAt: string | null } | null };

/** Calls the Airis API from the signed-in page, with the session token the page holds, or with `auth` (another person's bearer) when given. */
async function api<R = unknown>(method: "GET" | "PUT" | "POST", path: string, body?: unknown, auth?: { authorization: string }): Promise<{ status: number; json: R }> {
  return page.evaluate(async ({ method, path, body, auth }) => {
    const token = JSON.parse(sessionStorage.getItem("airis.session") ?? "{}").token as string;
    const res = await fetch(path, { method, headers: { authorization: auth?.authorization ?? `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, json: await res.json() };
  }, { method, path, body, auth }) as Promise<{ status: number; json: R }>;
}
const chats = async () => (await api<{ chats: Summary[] }>("GET", "/v1/chats")).json.chats;
const inbox = () => page.getByRole("navigation", { name: "My chats" });
const header = () => page.locator("main").first();
const avatar = () => page.locator("main img[data-mood]");

test.beforeAll(async ({ browser }) => {
  mkdirSync(SHOTS, { recursive: true });
  stack = await startStack();
  const ctx = await browser.newContext({ baseURL: MOODS_WEB, viewport: { width: 1366, height: 768 }, deviceScaleFactor: 2 });
  page = await ctx.newPage();
  page.on("request", (r) => { const u = r.url(); if (/^(data|blob|about):/.test(u)) return; const h = new URL(u).hostname; if (h !== "127.0.0.1" && h !== "localhost") external.push(u); });
  page.on("pageerror", (e) => pageErrors.push(e.message));
  await page.goto("/");
  await page.getByRole("button", { name: "Simulator", exact: true }).click();
  await page.getByRole("button", { name: "Enter the Simulator" }).click();
  await expect(page.getByRole("heading", { name: "My Chats" })).toBeVisible({ timeout: T });
});
test.afterAll(async () => { await page?.context().close(); stack?.stop(); });

test("Settings: Chat Timing shows the seven settings, read only for Chiew; Rina K. saves a change and sees the API's message for a bad value", async () => {
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("menuitem", { name: "Chat Timing Settings" }).click();
  const card = page.locator("section").filter({ has: page.getByRole("heading", { name: "Chat Timing", exact: true }) });
  await expect(card).toBeVisible({ timeout: T });
  for (const sw of ["Reminders", "Demo Speed"]) await expect(card.getByRole("switch", { name: sw, exact: true })).toBeVisible();
  for (const n of ["First Reminder After (Min)", "Number of Reminders", "Time Between Reminders (Min)", "Close After Final Reminder (Min)", "Agent Wait Alert (Min)"]) await expect(card.getByRole("spinbutton", { name: n, exact: true })).toBeVisible();
  // CHAT_REMINDERS=off: reminders start off on this stack.
  await expect(card.getByRole("switch", { name: "Reminders", exact: true })).toHaveAttribute("aria-checked", "false");
  // Chiew is an agent: the values show, nothing can be changed.
  await expect(page.getByText(SETTINGS_READ_ONLY)).toBeVisible();
  await expect(card.getByRole("switch", { name: "Reminders", exact: true })).toBeDisabled();
  await expect(card.getByRole("spinbutton", { name: "Agent Wait Alert (Min)", exact: true })).toBeDisabled();
  await expect(card.getByRole("button", { name: "Save Chat Timing" })).toBeDisabled();
  await switchUser(page, "Rina K.");
  await expect(page.getByText(SETTINGS_READ_ONLY)).toHaveCount(0);

  const alert = card.getByLabel("Agent Wait Alert (Min)", { exact: true });
  await alert.fill("0.25");
  await card.getByRole("button", { name: "Save Chat Timing" }).click();
  const err = card.getByRole("alert");
  await expect(err).toBeVisible({ timeout: T });
  expect((await err.textContent())?.trim().length).toBeGreaterThan(5);

  await alert.fill("0.5");
  await card.getByRole("button", { name: "Save Chat Timing" }).click();
  await expect(card.getByRole("status")).toContainText("Saved", { timeout: T });
  expect((await api<{ agentWaitAlertMin: number }>("GET", "/v1/settings/chat-timing")).json.agentWaitAlertMin).toBe(0.5);
  expect(rows<{ n: number }>("SELECT COUNT(*) AS n FROM audit_events WHERE action = 'settings.updated' AND actor = 'rina'")[0].n).toBeGreaterThan(0);
  await page.screenshot({ path: `${SHOTS}/settings-chat-timing.png` });
  await switchUser(page, "Chiew");
  await page.getByRole("navigation", { name: "Screens" }).getByRole("link", { name: "Workbench", exact: true }).click();
  await expect(page.getByRole("heading", { name: "My Chats" })).toBeVisible({ timeout: T });
});

test("Mood: Nadia starts Neutral and moves to Concerned on her price question, in the avatar and the pill", async () => {
  await page.getByRole("button", { name: /Go Available/ }).click();
  await expect(row(page, NADIA)).toBeVisible({ timeout: T });
  await select(page, NADIA);
  await expect(avatar()).toHaveAttribute("alt", "Customer mood: Neutral", { timeout: T });
  await expect(header().getByText("Neutral", { exact: true }).first()).toBeVisible();
  const box = await avatar().boundingBox();
  expect(Math.round(box?.height ?? 0), "the header face is 35% bigger than the first 64 px").toBe(86);
  // The inbox row shows the face too. It has no mood pill any more, so the face carries the word in its alt text.
  await expect(row(page, NADIA).locator("img[data-mood]")).toHaveAttribute("alt", "Customer mood: Neutral");
  await expect(row(page, NADIA).getByText("Neutral", { exact: true }), "no mood pill in inbox rows").toHaveCount(0);
  await expect(row(page, NADIA).locator("img[data-mood]")).toHaveAttribute("data-mood", "Neutral");
  expect(Math.round((await row(page, NADIA).locator("img[data-mood]").boundingBox())?.height ?? 0), "inbox faces are 30% bigger than the first 40 px").toBe(52);
  // The faces are the see-through copies, with no white tile behind them in the row (asked for on 8 Dec 2026).
  await expect(avatar()).toHaveAttribute("src", /05_Neutral[^/]*\.webp/);
  const tileBg = await row(page, NADIA).locator("[data-mood-tile]").evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(tileBg, "no background behind the face in the row").toBe("rgba(0, 0, 0, 0)");
  await shot("mood-neutral");

  await clickAction(page, "Verify Identity");
  await expect(airis(page).getByText(/Verified by Airis/)).toBeVisible({ timeout: T });
  await clickAction(page, "Use Suggested Reply");
  await expect(avatar()).toHaveAttribute("alt", "Customer mood: Concerned", { timeout: T });
  await expect(header().getByText("Concerned", { exact: true }).first()).toBeVisible();
  await expect(row(page, NADIA).locator("img[data-mood]")).toHaveAttribute("alt", "Customer mood: Concerned", { timeout: T });
  await expect(row(page, NADIA).getByText("Concerned", { exact: true }), "no mood pill in inbox rows").toHaveCount(0);
  await expect(avatar()).toHaveAttribute("data-phase", "loop", { timeout: 6000 });
  await expect(thread(page).getByText(/How much is it/)).toBeVisible({ timeout: T });
  await shot("mood-concerned");

  // Switching chats shows the other chat's mood with no transition.
  await expect(row(page, MEI)).toBeVisible({ timeout: T });
  await select(page, MEI);
  await expect(avatar()).toHaveAttribute("data-phase", "loop");
  await expect(avatar()).toHaveAttribute("alt", /^Customer mood: (Frustrated|Neutral|Reassured)$/);
});

test("Angry: Jason's inbox tile gets the bold critical border (#D13417), never white", async () => {
  const tile = row(page, JASON).locator("[data-mood-tile]");
  await expect(tile).toHaveAttribute("data-critical", "true", { timeout: 120_000 });
  const border = () => tile.evaluate((el) => { const c = getComputedStyle(el); return { color: c.borderTopColor, width: c.borderTopWidth, style: c.borderTopStyle }; });
  const b = await border();
  expect(b.color, "the bold critical colour").toBe("rgb(209, 52, 23)");
  expect(b.color).not.toBe("rgb(255, 255, 255)");
  expect([b.width, b.style]).toEqual(["3px", "solid"]);
  // A tile that is not critical keeps a transparent border.
  const calm = row(page, NADIA).locator("[data-mood-tile]");
  if ((await calm.getAttribute("data-critical")) === null) expect(await calm.evaluate((el) => getComputedStyle(el).borderTopColor)).toBe("rgba(0, 0, 0, 0)");
});

test("Order and layout: no filter buttons, overdue chats lead, then the fastest repliers; arrow, name and reply time share the top line", async () => {
  await expect(row(page, JASON)).toBeVisible({ timeout: T });
  await expect(page.getByText("Using 3 of 3 chat slots")).toBeVisible({ timeout: T });
  await expect(row(page, PRIYA)).toBeVisible({ timeout: T });
  await expect.poll(async () => (await chats()).filter((c) => c.section !== "ended").length, { timeout: T }).toBe(4);

  // The All, Waiting on Agent and Waiting on Customer filters are gone; every chat shows in its section.
  await expect(page.getByRole("group", { name: "Filter Chats" })).toHaveCount(0);
  await expect(inbox().getByRole("button", { name: /^(All|Waiting on Agent|Waiting on Customer)\b/ })).toHaveCount(0);
  const list = await chats();
  expect(list.filter((c) => c.waitingOn === "agent").length, "someone is waiting on Chiew").toBeGreaterThan(0);

  // Order: the DOM follows the API. Waiting on Agent: critical, then overdue (longest waiting first), then ok by fastest reply (none last).
  const domIds = await page.locator("[data-chat-id]").evaluateAll((els) => els.map((e) => e.getAttribute("data-chat-id")));
  const rank = (c: Summary) => (c.waitLevel === "critical" ? 0 : c.waitLevel === "overdue" ? 1 : 2);
  const byRuleOf = (waiting: Summary[]) => [...waiting].sort((a, b) => rank(a) - rank(b) || (rank(a) < 2 ? Date.parse(a.waitingSince ?? "") - Date.parse(b.waitingSince ?? "") : (a.customerReplySec ?? Infinity) - (b.customerReplySec ?? Infinity) || Date.parse(b.lastCustomerAt ?? "") - Date.parse(a.lastCustomerAt ?? ""))).map((c) => c.id);
  const waitingAgent = list.filter((c) => c.waitingOn === "agent");
  expect(waitingAgent.map((c) => c.id), "API order: overdue first, then fastest repliers").toEqual(byRuleOf(waitingAgent));
  // The list is live: a chat can turn overdue, or a customer answer, between two reads. Read the API and the inbox together until they agree.
  await expect.poll(async () => {
    const api = (await chats()).filter((c) => c.waitingOn === "agent").map((c) => c.id);
    const dom = (await page.locator("[data-chat-id]").evaluateAll((els) => els.map((e) => e.getAttribute("data-chat-id")))).filter((id) => api.includes(id!));
    return dom.join(" ") === api.join(" ");
  }, { timeout: T, message: "inbox order follows the API" }).toBe(true);
  await expect(inbox().locator("[data-reply-speed]").first(), "a row shows the reply speed after the name").toHaveText(/^\((\d+:\d\d|\d+ h( \d+ min)?)\)/, { timeout: T });
  await expect(inbox().getByText(/Replies in/), "the old Replies in line is gone").toHaveCount(0);
  const listIds = list.map((c) => c.id);
  expect(domIds.filter((id) => listIds.includes(id!)).length).toBe(list.length);

  await expect(page.getByRole("button", { name: /^Ended Chats/ })).toBeVisible();
  await shot("inbox-order");

  // Row layout: no mood pill; the unread badge sits on the channel pill's row; the timer is under the face on waiting-on-agent rows only.
  const MOODS = ["Angry", "Frustrated", "Disappointed", "Concerned", "Neutral", "Reassured", "Satisfied", "Pleased", "Happy"];
  for (const { id } of list.filter((x) => x.section !== "ended")) {
    const r = page.locator(`[data-chat-id="${id}"]`);
    // The simulated customer may answer between the list read above and this row: settle on the API's current state for the row,
    // and the row showing it, before checking the layout.
    let c!: Summary;
    await expect.poll(async () => {
      c = (await chats()).find((x) => x.id === id)!;
      const turn = (await r.locator("[data-turn]").evaluateAll((els) => els.map((e) => e.getAttribute("data-turn"))))[0] ?? null;
      return turn === (c.waitingOn ?? null) && (await r.locator("[data-wait-timer]").count()) === (c.waitingOn === "agent" ? 1 : 0);
    }, { timeout: T }).toBe(true);
    for (const m of MOODS) await expect(r.getByText(m, { exact: true }), `no mood pill on ${c.customerName}`).toHaveCount(0);
    await expect(r.locator("img[data-mood]")).toHaveAttribute("alt", /^Customer mood: /);
    await expect(r.locator("[data-wait-timer]")).toHaveCount(c.waitingOn === "agent" ? 1 : 0);
    if (c.waitingOn === "agent") {
      const face = (await r.locator("img[data-mood]").boundingBox())!;
      const timer = (await r.locator("[data-wait-timer]").boundingBox())!;
      expect(timer.y, "timer under the face").toBeGreaterThanOrEqual(face.y + face.height - 1);
      expect(Math.abs(timer.x + timer.width / 2 - (face.x + face.width / 2)), "timer centred on the face").toBeLessThan(4);
      // The timer shares the channel pill's line: their middles are level.
      const pill = (await r.getByText(/^(WhatsApp|Email|Live Chat|Voice|Facebook|Self-Service)$/).first().boundingBox())!;
      expect(Math.abs(timer.y + timer.height / 2 - (pill.y + pill.height / 2)), "timer level with the channel pill").toBeLessThan(1.5);
      await expect(r.getByRole("img", { name: "Waiting on you", exact: true })).toHaveCount(1);
      await expect(r.locator("[data-wait]"), "no bottom line on waiting-on-you rows; the arrow says whose turn it is").toHaveCount(0);
    }
    if (c.waitingOn === "customer") {
      await expect(r.getByRole("img", { name: "Waiting on customer", exact: true })).toHaveCount(1);
      if (c.reminders && c.reminders.sent > 0) await expect(r.locator("[data-wait]")).not.toContainText(/Waiting on/);
      else await expect(r.locator("[data-wait]"), "no bottom line before reminders start").toHaveCount(0);
    }
    if (!c.waitingOn) await expect(r.locator("[data-turn]")).toHaveCount(0);
    // Top line, left to right: turn arrow, name, (m:ss) reply time, then the clock time on the right.
    const name = (await r.locator("strong").boundingBox())!;
    const time = (await r.locator("[data-row-time]").boundingBox())!;
    if (c.waitingOn) {
      const arrow = (await r.locator("[data-turn]").boundingBox())!;
      expect(arrow.x + arrow.width, `arrow before the name on ${c.customerName}`).toBeLessThanOrEqual(name.x + 1);
      expect(Math.abs(arrow.y + arrow.height / 2 - (name.y + name.height / 2)), "arrow level with the name").toBeLessThan(3);
    }
    // The drawn face (40 of 135 px down its picture) starts level with the top of the name's capitals, about 5 px into its line.
    {
      const img = (await r.locator("img[data-mood]").boundingBox())!;
      const nameBox = (await r.locator("strong").boundingBox())!;
      expect(Math.abs(img.y + (img.height * 40) / 135 - (nameBox.y + 5)), `face level with the name on ${c.customerName}`).toBeLessThan(2);
    }
    // The unread badge is exactly as tall as the channel pill beside it.
    if (c.unread > 0) {
      const badge = (await r.locator("[data-unread]").boundingBox())!;
      const pill = (await r.locator("[data-unread]").locator("xpath=preceding-sibling::span[1]").boundingBox())!;
      expect(Math.abs(badge.height - pill.height), "the unread badge matches the channel pill's height").toBeLessThan(0.5);
      expect(Math.abs(badge.y + badge.height / 2 - (pill.y + pill.height / 2))).toBeLessThan(0.5);
    }
    const speed = r.locator("[data-reply-speed]");
    await expect(speed).toHaveCount(c.customerReplySec == null ? 0 : 1);
    if (c.customerReplySec != null) {
      await expect(speed).toHaveAttribute("title", "Customer's average reply time over their last 3 replies");
      const sp = (await speed.boundingBox())!;
      expect(sp.x, `reply time after the name on ${c.customerName}`).toBeGreaterThanOrEqual(name.x + name.width - 1);
      expect(sp.x + sp.width, "reply time before the clock time").toBeLessThanOrEqual(time.x + 1);
    }
    await expect(r.getByText(/Replies in/)).toHaveCount(0);
    await expect(r.locator("[data-row-time]"), "the clock time reads 9:32 am").toHaveText(/^\d{1,2}:\d{2} (am|pm)$/);
  }
  const badged = page.locator("[data-chat-id] [data-unread]");
  if ((await badged.count()) > 0) {
    const sameParent = await badged.first().evaluate((b) => /^(WhatsApp|Live Chat|Email)$/.test(b.previousElementSibling?.textContent?.trim() ?? "") && b.parentElement === b.previousElementSibling?.parentElement);
    expect(sameParent, "the unread badge sits right after the channel pill").toBe(true);
    const pillBox = (await badged.first().locator("xpath=preceding-sibling::*[1]").boundingBox())!;
    const badgeBox = (await badged.first().boundingBox())!;
    expect(Math.abs(pillBox.y + pillBox.height / 2 - (badgeBox.y + badgeBox.height / 2)), "badge vertically centred with the pill").toBeLessThan(2);
  }
  // The face tile is 42 px wide (30% narrower than 59 px), plus its 3 px border each side; the text beside it starts at the same place on every row.
  const tiles = await inbox().locator("[data-mood-tile]").evaluateAll((els) => els.map((e) => e.getBoundingClientRect().width));
  expect(new Set(tiles), `face tiles: ${tiles}`).toEqual(new Set([48]));
  const textStarts = await inbox().locator("[data-chat-id]").evaluateAll((els) => els.map((e) => Math.round((e.children[1] as HTMLElement).getBoundingClientRect().left)));
  expect(new Set(textStarts).size, `text columns line up: ${textStarts}`).toBe(1);
  const faces = await inbox().locator("img[data-mood]").evaluateAll((els) => els.map((e) => e.getAttribute("data-mood")));
  expect(new Set(faces).size, `rows show different mood faces: ${faces}`).toBeGreaterThanOrEqual(3);
  await inbox().evaluate((el) => { el.scrollTop = 0; });
  await shot("inbox-moods");
});

test("Turn arrows: down on waiting-on-you rows, up on waiting-on-customer rows, before the name, animated only while the setting is on", async () => {
  const list = await chats();
  const waiting = list.filter((c) => c.waitingOn === "agent");
  expect(waiting.length).toBeGreaterThan(0);
  const arrowOf = (id: string) => page.locator(`[data-chat-id="${id}"] [data-turn]`);
  const glyph = (id: string) => arrowOf(id).locator(".wb-turn-glyph");
  const animation = (id: string) => glyph(id).evaluate((el) => getComputedStyle(el).animationName);
  await page.emulateMedia({ reducedMotion: "no-preference" });

  const a = waiting[0];
  await expect(arrowOf(a.id)).toHaveAttribute("data-turn", "agent");
  await expect(arrowOf(a.id)).toHaveAttribute("aria-label", "Waiting on you");
  await expect(arrowOf(a.id)).toHaveAttribute("title", "Waiting on you");
  expect(await animation(a.id), "setting on: the down arrow runs its animation").toBe("wb-turn-down");
  expect(await glyph(a.id).evaluate((el) => getComputedStyle(el).animationDuration)).toBe("1.5s");
  // The arrow sits right before the name; nothing wraps or clips.
  const r = (await page.locator(`[data-chat-id="${a.id}"]`).boundingBox())!;
  const arrow = (await arrowOf(a.id).boundingBox())!;
  const name = (await page.locator(`[data-chat-id="${a.id}"] strong`).boundingBox())!;
  expect(arrow.x + arrow.width).toBeLessThanOrEqual(name.x + 1);
  expect(arrow.x).toBeGreaterThanOrEqual(r.x);
  expect(arrow.width).toBeGreaterThanOrEqual(16);
  expect(arrow.width).toBeLessThanOrEqual(18);
  await expect(page.locator(`[data-chat-id="${a.id}"] strong`)).toHaveCSS("text-overflow", "ellipsis");

  // A waiting-on-customer row gets the up arrow when one exists here; the quiet-customer test below checks it too.
  const up = list.find((c) => c.waitingOn === "customer");
  if (up) {
    await expect(arrowOf(up.id)).toHaveAttribute("aria-label", "Waiting on customer");
    expect(await animation(up.id)).toBe("wb-turn-up");
    expect(await glyph(up.id).evaluate((el) => getComputedStyle(el).animationDuration)).toBe("2.5s");
  }

  // Team Lead switch off: Chiew sees it read only, Rina K. turns it off; the arrows keep direction and colour but stop moving.
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const sw = page.getByRole("menu", { name: "Settings" }).getByRole("switch", { name: "Animate Turn Arrows", exact: true });
  await expect(sw).toHaveAttribute("aria-checked", "true");
  await expect(sw).toBeDisabled();
  await expect(page.getByRole("menu", { name: "Settings" }).getByText(SETTINGS_READ_ONLY)).toBeVisible();
  await page.keyboard.press("Escape");
  await switchUser(page, "Rina K.");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(page.getByText("Arrows beside each chat move to show whose turn it is.")).toBeVisible();
  await sw.click();
  await expect(sw).toHaveAttribute("aria-checked", "false");
  await expect.poll(async () => (await api<{ turnArrowsAnimated: boolean }>("GET", "/v1/settings")).json.turnArrowsAnimated).toBe(false);
  await page.keyboard.press("Escape");
  await switchUser(page, "Chiew");
  await expect(arrowOf(a.id)).toHaveAttribute("data-turn", "agent");
  expect(await animation(a.id), "setting off: no animation").toBe("none");
  await expect(arrowOf(a.id).locator("path")).toHaveAttribute("d", /^M9 4\.5v8/);
  if (up) expect(await animation(up.id)).toBe("none");
  expect(rows<{ n: number }>("SELECT COUNT(*) AS n FROM audit_events WHERE action = 'settings.updated' AND target = 'turnArrowsAnimated' AND actor = 'rina'")[0].n).toBe(1);

  // Back on (Rina K. again), then the reduced-motion preference keeps them still.
  await switchUser(page, "Rina K.");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await sw.click();
  await expect(sw).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");
  await switchUser(page, "Chiew");
  await expect.poll(() => animation(a.id)).toBe("wb-turn-down");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect.poll(() => animation(a.id)).toBe("none");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await expect.poll(() => animation(a.id)).toBe("wb-turn-down");
});

test("Overdue: a chat waiting on the agent past the alert time gets the amber pill under its face, and the timer ticks", async () => {
  // agentWaitAlertMin is 0.5 (set in the Settings test): the pill shows 30 s after the customer's last message.
  const pill = inbox().locator('[data-wait-timer][data-level="overdue"], [data-wait-timer][data-level="critical"]').first();
  await expect(pill).toBeVisible({ timeout: 90_000 });
  await expect(pill).toHaveText(/^\d+ (Min|Sec)$/);
  const a = await pill.textContent();
  await expect.poll(async () => pill.textContent(), { timeout: 5000 }).not.toBe(a);
  const w = (await chats()).filter((c) => c.waitingOn === "agent");
  expect(w.some((c) => c.waitLevel === "overdue" || c.waitLevel === "critical")).toBe(true);
  expect(w.length, "two or more chats wait on the agent for the reply-speed shot").toBeGreaterThanOrEqual(2);
  await expect(inbox().locator("[data-reply-speed]").first()).toHaveText(/^\(\d+:\d{2}\)/);
  // The compact pill fits the 48 px face column, so the name does not move along.
  expect((await pill.boundingBox())!.width).toBeLessThanOrEqual(48);
  await inbox().evaluate((el) => { el.scrollTop = 0; });
  await shot("inbox-reply-speed");
  await shot("inbox-overdue");
});

test("Quiet customer: Priya goes quiet, gets Reminder 1 of 2 and Reminder 2 of 2 with Closes in, then ends as No Response", async () => {
  // Chiew closes Mei Ling to free a slot, so Priya is assigned.
  await select(page, MEI);
  await clickAction(page, "Use Suggested Reply");
  // Use Suggested Reply sends the step's reply; the reply box then fills with the next step's draft. Send only once it has,
  // or Send can go out with the old text while the panel is still catching up.
  await expect(composer(page)).toHaveValue(/booked a technician for tomorrow/, { timeout: T });
  await clickAction(page, "Send");
  await expect(thread(page).getByText(/booked a technician for tomorrow/)).toBeVisible({ timeout: T });
  await clickAction(page, "Close Chat");
  await expect(page.getByRole("menuitemradio")).toHaveText(["Resolved", "Pending Technician", "Pending Delivery", "Abuse Policy", "No Response"]);
  await page.getByRole("menuitemradio", { name: "Pending Technician", exact: true }).click();
  await page.getByRole("button", { name: "Confirm Close", exact: true }).click();
  await expect(airis(page).getByText("Chat Closed", { exact: true })).toBeVisible({ timeout: T });
  await expect(page.getByText("Using 3 of 3 chat slots")).toBeVisible({ timeout: T });
  await select(page, PRIYA);
  const priyaId = (await chats()).find((c) => /Priya|P•+ N\./.test(c.customerName))!.id;
  await expect(action(page, "Use Suggested Reply")).toBeVisible({ timeout: T });

  // Reminders on, 0.5 minute first reminder, demo speed (one setting minute is 10 s). Only a Team Lead may: Chiew is refused, Rina K. sets it.
  const timing = { remindersEnabled: true, firstReminderAfterMin: 0.5, reminderCount: 2, betweenRemindersMin: 1, closeAfterFinalMin: 1, agentWaitAlertMin: 0.5, demoSpeed: true };
  expect((await api("PUT", "/v1/settings/chat-timing", timing)).status).toBe(403);
  const put = await api("PUT", "/v1/settings/chat-timing", timing, await teamLeadAuth(`http://127.0.0.1:${PORTS.api}`));
  expect(put.status).toBe(200);

  await page.getByRole("button", { name: "More Chat Actions" }).click();
  await expect(page.getByRole("menuitem", { name: "Customer Replies Again (Demo)" })).toBeDisabled();
  await page.getByRole("menuitem", { name: "Customer Goes Quiet (Demo)" }).click();
  await expect.poll(async () => (await api<{ customerQuiet: boolean }>("GET", `/v1/chats/${priyaId}`)).json.customerQuiet).toBe(true);
  await page.getByRole("button", { name: "More Chat Actions" }).click();
  await expect(page.getByRole("menuitem", { name: "Customer Goes Quiet (Demo)" })).toBeDisabled();
  await expect(page.getByRole("menuitem", { name: "Customer Replies Again (Demo)" })).toBeEnabled();
  await page.keyboard.press("Escape");

  await clickAction(page, "Use Suggested Reply");
  const priya = row(page, PRIYA);
  await expect(priya.getByRole("img", { name: "Waiting on customer", exact: true })).toBeVisible({ timeout: T });
  await expect(priya.locator('[data-turn="customer"] .wb-turn-glyph')).toHaveClass(/wb-turn-up/);
  await expect(priya).toContainText(/Reminder 1 of 2/, { timeout: 60_000 });
  await expect(priya).toContainText(/Reminder 2 of 2 · Closes in \d+:\d{2}/, { timeout: 60_000 });
  await expect(thread(page).getByText(/Reminder 2 of 2/).first()).toBeVisible({ timeout: T });
  await inbox().evaluate((el) => { el.scrollTop = 0; });
  await shot("reminders");
  expect(rows<{ n: number }>("SELECT COUNT(*) AS n FROM audit_events WHERE action = 'chat.reminder_sent' AND target = ?", priyaId)[0].n).toBe(2);

  // Auto-close: Priya moves to Ended Chats as No Response and the slot is free.
  const ended = page.locator("#inbox-ended");
  await expect(ended.locator(`[data-chat-id="${priyaId}"]`)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(/Using 2 of 3 chat slots/)).toBeVisible({ timeout: T });
  await select(page, PRIYA);
  await expect(page.getByText("Chat Closed · No Response").first()).toBeVisible({ timeout: T });
  await expect(composer(page)).toBeDisabled();
  expect(rows<{ n: number }>("SELECT COUNT(*) AS n FROM audit_events WHERE action = 'chat.closed_no_response' AND target = ?", priyaId)[0].n).toBe(1);
  await ended.locator(`[data-chat-id="${priyaId}"]`).scrollIntoViewIfNeeded();
  await shot("closed-no-response");
});

test("No outside requests and no page errors", async () => {
  expect(external, "Wi-Fi off: the browser asked only this machine").toEqual([]);
  expect(pageErrors).toEqual([]);
  expect(PORTS.web).toBe(5186);
});
