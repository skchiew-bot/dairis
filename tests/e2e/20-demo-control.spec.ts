import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { T, inbox, switchUser, thread } from "./helpers";
import { EVIDENCE, bearerFor, blockedBy, startStack, type Stack } from "./wave2-stack";

/**
 * The Demo Control Center (docs/behavioral-intelligence.md section 8), on its own stack (wave2-stack.ts, "demo") with the Mock provider.
 * Chiew (demo.control) starts each of the four scenario sets, opens the Agent Workbench from the Control Center (a second window with
 * the same sign-in), goes Available and sees that set's customers arrive on their channel. The event stream shows that run's events
 * with correlation ids, the state and effort panels load for a picked chat, a message typed in the Customer View reaches the Workbench,
 * and Reset plays the set again from an empty inbox. Aisyah R. (QA Reviewer, no demo.control) is refused. The browser may ask only this machine.
 */
let stack: Stack;
let ctx: BrowserContext;
let control: Page;
let wb: Page | null = null;
const external: string[] = [];
const pageErrors: string[] = [];

test.describe.configure({ mode: "serial" });
test.setTimeout(240_000);

type SetCase = { id: string; title: string; channels: string[]; queued: boolean; slots: string | null; send: "Send as Customer" | "Send Email" };
/** demo-sets.yaml: the channel of each customer in order, and whether the last one waits for a slot. */
const SETS: SetCase[] = [
  { id: "email", title: "Scenario A · Email", channels: ["Email", "Email", "Email"], queued: false, slots: null, send: "Send Email" },
  { id: "live_chat", title: "Scenario B · Live Chat", channels: ["Live Chat", "Live Chat", "Live Chat", "Live Chat"], queued: true, slots: "Using 3 of 3 chat slots", send: "Send as Customer" },
  { id: "whatsapp", title: "Scenario C · WhatsApp", channels: ["WhatsApp", "WhatsApp", "WhatsApp", "Live Chat"], queued: true, slots: "Using 3 of 3 chat slots", send: "Send as Customer" },
  { id: "complex", title: "Scenario D · Complex Issue", channels: ["WhatsApp"], queued: false, slots: "Using 1 of 3 chat slots", send: "Send as Customer" },
];

const watch = (p: Page) => p.on("pageerror", (e) => pageErrors.push(`${p.url()}: ${e.message}`));
const nav = (p: Page) => p.getByRole("navigation", { name: "Screens" });
const region = (name: string) => control.getByRole("region", { name });
const sets = () => region("Scenario Sets");
const events = () => region("Behavioural and Airis Event Stream").getByRole("list", { name: "Events, newest first" });
const picker = () => region("Customer View").locator("select");
const rows = (p: Page) => inbox(p).locator("[data-chat-id]");
const goAvailable = (p: Page) => p.getByRole("button", { name: "Offline · Go Available" });
const runNumber = async () => Number(/· Run (\d+)/.exec((await control.locator("[data-run]").textContent()) ?? "")?.[1] ?? NaN);

/** The customers of the shown set, from the set's own detail: "Name · Channel". */
async function customersOf(id: string): Promise<{ name: string; channel: string }[]> {
  const items = await control.locator(`[data-set-detail="${id}"] ul.dc-who li strong`).allTextContents();
  return items.map((t) => { const [name, channel] = t.split(" · "); return { name: name.trim(), channel: channel.trim() }; });
}

test.beforeAll(async ({ browser }) => {
  stack = await startStack("demo");
  ctx = await browser.newContext({ baseURL: stack.web, viewport: { width: 1366, height: 768 }, deviceScaleFactor: 1 });
  ctx.on("request", (r) => { const u = r.url(); if (/^(data|blob|about):/.test(u)) return; const h = new URL(u).hostname; if (h !== "127.0.0.1" && h !== "localhost") external.push(u); });
  ctx.on("page", watch);
  control = await ctx.newPage();
  await control.goto("/");
  await control.getByRole("button", { name: "Simulator", exact: true }).click();
  await control.getByRole("button", { name: "Enter the Simulator" }).click();
  await expect(control.getByRole("heading", { name: "My Chats" })).toBeVisible({ timeout: T });
});
test.afterAll(async () => { await ctx?.close(); stack?.stop(); });

test("Chiew opens the Demo Control Center from the header: four sets, no set running yet", async () => {
  await nav(control).getByRole("link", { name: "Demo Control Center", exact: true }).click();
  await expect(control).toHaveURL(/\/demo$/);
  await expect(control.getByRole("heading", { name: "Demo Control Center", exact: true })).toBeVisible({ timeout: T });
  await expect(control.locator("[data-run]")).toHaveText("Scripted Run · No Set Started", { timeout: T });
  await expect(sets().locator("button.dc-set")).toHaveCount(4, { timeout: T });
  for (const s of SETS) await expect(sets().locator(`button.dc-set[data-set="${s.id}"]`)).toContainText(s.title);
  await expect(sets().getByRole("button", { name: "Start Set" })).toBeEnabled();
  await expect(sets().getByRole("button", { name: "Reset", exact: true })).toBeDisabled();
  await expect(control.getByRole("button", { name: "Open Agent Workbench" })).toBeVisible();
});

for (const s of SETS) {
  test(`${s.title}: Start Set, go Available, the customers arrive by their channel, and the stream, state and Customer View follow the run`, async () => {
    // ---- Start the set ----
    await control.bringToFront();
    await sets().locator(`button.dc-set[data-set="${s.id}"]`).click();
    await expect(sets().locator(`button.dc-set[data-set="${s.id}"]`)).toHaveAttribute("aria-pressed", "true");
    const who = await customersOf(s.id);
    expect(who.map((c) => c.channel)).toEqual(s.channels);
    const before = await runNumber();
    await sets().getByRole("button", { name: "Start Set" }).click();
    await expect(sets().getByRole("status")).toHaveText(/^Reset in .+\. Open the Agent Workbench and go Available to start the arrivals\.$/, { timeout: T });
    await expect(control.locator("[data-run]")).toContainText(`${s.title} · Run `, { timeout: T });
    if (!Number.isNaN(before)) expect(await runNumber()).toBe(before + 1);
    await expect(sets().locator(`button.dc-set[data-set="${s.id}"] .dc-running`)).toHaveText("Running");
    // The stream starts again with this run: one run-started event, naming the set.
    await expect(events().locator('li[data-action="demo.run_started"]')).toHaveCount(1, { timeout: T });
    await expect(events().locator('li[data-action="demo.run_started"]')).toContainText(s.title);
    await expect(picker().locator("option")).toHaveText(["No chats yet"]);

    // ---- The Workbench: its own window from the Control Center, then Go Available ----
    if (!wb) {
      const opened = ctx.waitForEvent("page");
      await control.getByRole("button", { name: "Open Agent Workbench" }).click();
      wb = await opened;
      await expect(wb).toHaveURL(/\/workbench$/, { timeout: T });
    } else await wb.bringToFront();
    const w = wb;
    await expect(w.getByRole("heading", { name: "My Chats" })).toBeVisible({ timeout: T });
    // A new run sets the agent Offline and empties the inbox.
    await expect(goAvailable(w)).toBeVisible({ timeout: T });
    await expect(rows(w)).toHaveCount(0, { timeout: T });
    await goAvailable(w).click();
    await expect(w.getByRole("button", { name: /^Available/ })).toBeVisible({ timeout: T });

    // ---- Each customer arrives once, on the set's channel; in Live Chat and WhatsApp a fourth waits for a slot ----
    for (const [i, c] of who.entries()) {
      const r = rows(w).filter({ hasText: c.name });
      await expect(r).toHaveCount(1, { timeout: 60_000 });
      await expect(r.locator("[data-channel]")).toHaveText(c.channel);
      const section = s.queued && i === who.length - 1 ? "#inbox-warm" : "#inbox-active";
      await expect(w.locator(`${section} [data-chat-id]`).filter({ hasText: c.name })).toHaveCount(1, { timeout: T });
    }
    await expect(rows(w)).toHaveCount(who.length);
    if (s.slots) await expect(inbox(w)).toContainText(s.slots, { timeout: T });
    if (s.id === "live_chat") await w.screenshot({ path: `${EVIDENCE}/20-demo-workbench-set-b.png`, animations: "disabled" });

    // ---- The first customer's chat: open in the Workbench and picked in the Control Center ----
    const first = rows(w).filter({ hasText: who[0].name });
    const chatId = (await first.getAttribute("data-chat-id"))!;
    await first.click();
    await expect(first).toHaveAttribute("aria-pressed", "true");
    await control.bringToFront();
    await expect(picker().locator(`option[value="${chatId}"]`)).toHaveCount(1, { timeout: T });
    await picker().selectOption(chatId);
    const state = region("Agent and Conversation State");
    await expect(state.getByText("Agent: Chiew", { exact: true })).toBeVisible({ timeout: T });
    for (const cell of ["focus", "cooldown", "pending", "burst"]) await expect(state.locator(`.dc-cell[data-state="${cell}"]`)).toBeVisible();
    const effort = region("Effort to Resolution");
    await expect(effort.locator("tr[data-figure]").first()).toBeVisible({ timeout: T });
    await expect(effort.getByRole("group", { name: /^Focus timeline/ })).toBeVisible();

    // ---- The stream: this run's real events, with correlation ids; a correlation id opens its trace ----
    const received = events().locator('li[data-action="webhook.message_received"]');
    await expect(received.first()).toBeVisible({ timeout: T });
    await expect(received.first().locator(".dc-event-sum")).toHaveText(/^Customer message received by \S/);
    await expect(received.first().locator("button.dc-corr")).toBeVisible();
    await expect(events().locator('li[data-category="airis"]').first()).toBeVisible({ timeout: T });
    await expect(events().locator('li[data-action="demo.run_started"]')).toHaveCount(1);
    await received.first().locator("button.dc-corr").click();
    const trace = region("API Execution Status").locator("[data-trace]");
    await expect(trace).toBeVisible({ timeout: T });
    await expect(trace.locator("ol li").first()).toBeVisible({ timeout: T });
    await trace.getByRole("button", { name: "Close" }).click();

    // ---- The Customer View: the presenter writes as the customer, and the Workbench shows it ----
    const said = `Presenter check for ${s.title}: is my case moving?`;
    const view = region("Customer View");
    await view.getByRole("textbox", { name: "Type as the customer" }).fill(said);
    await view.getByRole("button", { name: s.send }).click();
    await expect(view.getByRole("list", { name: "Messages the customer sees" })).toContainText(said, { timeout: T });
    await expect(events().locator('li[data-action="demo.customer_message"]').first()).toBeVisible({ timeout: T });
    if (s.id === "live_chat") await control.screenshot({ path: `${EVIDENCE}/20-demo-control-set-b.png`, animations: "disabled" });
    await w.bringToFront();
    await expect(thread(w).getByText(said)).toBeVisible({ timeout: T });
  });
}

test("Reset plays the running set again from an empty inbox, with a new run and fresh chats", async () => {
  const w = wb!;
  const oldIds = await rows(w).evaluateAll((els) => els.map((e) => e.getAttribute("data-chat-id")));
  expect(oldIds.length).toBeGreaterThan(0);
  await control.bringToFront();
  const before = await runNumber();
  await sets().getByRole("button", { name: "Reset", exact: true }).click();
  await expect(control.locator("[data-run]")).toContainText(`Scenario D · Complex Issue · Run ${before + 1}`, { timeout: T });
  await expect(sets().getByRole("status")).toHaveText(/^Reset in .+\. Open the Agent Workbench and go Available to start the arrivals\.$/);
  await expect(picker().locator("option")).toHaveText(["No chats yet"], { timeout: T });
  await expect(events().locator('li[data-action="demo.run_started"]')).toHaveCount(1, { timeout: T });
  await expect(events().locator('li[data-action="webhook.message_received"]')).toHaveCount(0);
  await w.bringToFront();
  await expect(rows(w)).toHaveCount(0, { timeout: T });
  await expect(goAvailable(w)).toBeVisible({ timeout: T });
  await goAvailable(w).click();
  await expect(rows(w).filter({ hasText: "Mei Ling" })).toHaveCount(1, { timeout: 60_000 });
  const fresh = (await rows(w).first().getAttribute("data-chat-id"))!;
  expect(oldIds).not.toContain(fresh);
});

test("Aisyah R. (QA Reviewer) has no Demo Control Center: no header link, the screen refuses her, and so does the API", async ({ browser }) => {
  const other = await browser.newContext({ baseURL: stack.web, viewport: { width: 1366, height: 768 }, deviceScaleFactor: 1 });
  other.on("request", (r) => { const u = r.url(); if (/^(data|blob|about):/.test(u)) return; const h = new URL(u).hostname; if (h !== "127.0.0.1" && h !== "localhost") external.push(u); });
  const p = await other.newPage();
  watch(p);
  try {
    await p.goto("/");
    await p.getByRole("button", { name: "Simulator", exact: true }).click();
    await p.getByRole("button", { name: "Enter the Simulator" }).click();
    await expect(p.getByRole("heading", { name: "My Chats" })).toBeVisible({ timeout: T });
    await switchUser(p, "Aisyah R.");
    await expect(nav(p).getByRole("link", { name: "Workbench", exact: true })).toBeVisible();
    await expect(nav(p).getByRole("link", { name: "Demo Control Center" })).toHaveCount(0);
    await p.goto("/demo");
    await expect(p.getByRole("heading", { name: "Demo Control Needed" })).toBeVisible({ timeout: T });
    await expect(p.getByText("This screen needs the Demo Control permission. Ask a Team Lead to run the demo.")).toBeVisible();
    await expect(p.getByRole("button", { name: "Start Set" })).toHaveCount(0);
    await expect(p.getByRole("region", { name: "Customer View" })).toHaveCount(0);
    await p.screenshot({ path: `${EVIDENCE}/20-demo-control-refused.png`, animations: "disabled" });
    const auth = await bearerFor(stack.api, "aisyah");
    for (const [method, path, body] of [["POST", "/v1/demo/run", { setId: "email" }], ["GET", "/v1/demo/events", null], ["POST", "/v1/demo/customer-message", { chatId: "C-1101", text: "Hello" }]] as const) {
      const r = await fetch(`${stack.api}${path}`, { method, headers: { "content-type": "application/json", ...auth }, body: body ? JSON.stringify(body) : undefined });
      expect(r.status, `${method} ${path}`).toBe(403);
      expect(((await r.json()) as { error: string }).error).toBe("Only a presenter can use the Demo Control Center");
    }
  } finally {
    await other.close();
  }
});

test("Nothing left this machine and no page threw an error", async () => {
  expect(external).toEqual([]);
  expect(blockedBy("demo"), "the API and simulator made no outside connection").toEqual([]);
  expect(pageErrors).toEqual([]);
});
