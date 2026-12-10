import { mkdirSync, readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { MEI, NADIA, SCRATCH, SETTINGS_READ_ONLY, T, action, airis, clickAction, composer, dbRowsFrom, row, select, switchUser, teamLeadAuth, thread } from "./helpers";
import { PORTS, WA_WEB, startStack, type Stack } from "./whatsapp-stack";

/**
 * WhatsApp reply consolidation (docs/reply-consolidation.md sections 9 and 10).
 * It runs on its own stack (see whatsapp-stack.ts) with REPLY_CONSOLIDATION=off; the spec turns it on through
 * PUT /v1/settings/reply-consolidation as Rina K. (only a Team Lead may change settings). The people only click what the UI offers;
 * the browser may ask only this machine.
 * Figures are always compared with the API's own numbers, never typed in here.
 * Screenshots (1366 x 768, deviceScaleFactor 2) go to <E2E_OUT_DIR>/whatsapp.
 */
let stack: Stack;
let page: Page;
const external: string[] = [];
const pageErrors: string[] = [];
const SHOTS = `${SCRATCH}/whatsapp`;
const DB = `${SCRATCH}/e2e-whatsapp.db`;
const rows = <R = Record<string, unknown>>(sql: string, ...p: unknown[]) => dbRowsFrom<R>(DB, sql, ...p);
/** Scrolls a region to the top of the page, under the sticky tab bar, so a screenshot starts at its heading. */
const toTop = async (loc: import("@playwright/test").Locator) => { await loc.evaluate((el) => { el.scrollIntoView({ block: "start" }); document.querySelector(".q-scroll")?.scrollBy(0, -90); }); };
const shot = (name: string) => page.screenshot({ path: `${SHOTS}/${name}.png` });
const API = `http://127.0.0.1:${PORTS.api}`;

test.describe.configure({ mode: "serial" });
test.setTimeout(300_000);

/** Calls the Airis API from the signed-in page, with the session token the page holds, or with `auth` (another person's bearer) when given. */
async function api<R = any>(method: "GET" | "PUT" | "POST", path: string, body?: unknown, auth?: { authorization: string }): Promise<{ status: number; json: R }> {
  return page.evaluate(async ({ method, path, body, auth }) => {
    const token = JSON.parse(sessionStorage.getItem("airis.session") ?? "{}").token as string;
    const res = await fetch(path, { method, headers: { authorization: auth?.authorization ?? `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, json: await res.json().catch(() => null) };
  }, { method, path, body, auth }) as Promise<{ status: number; json: R }>;
}
const chatId = (scenario: string) => rows<{ id: string }>("SELECT id FROM chats WHERE scenario_id LIKE ? ORDER BY rowid LIMIT 1", `%${scenario}%`)[0].id;
const interventions = (kind?: string) => rows<{ kind: string; rule: string | null; messages_avoided: number; originals: string }>(`SELECT * FROM reply_interventions WHERE id LIKE 'wai-live-%'${kind ? " AND kind = ?" : ""} ORDER BY rowid`, ...(kind ? [kind] : []));
const send = () => action(page, "Send");
const type = async (text: string) => { await composer(page).fill(text); };
const settingsPage = async () => {
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("menuitem", { name: "Chat Timing Settings" }).click();
  await expect(page.getByRole("heading", { name: "Reply Consolidation", exact: true })).toBeVisible({ timeout: T });
};
const workbench = async () => {
  await page.getByRole("navigation", { name: "Screens" }).getByRole("link", { name: "Workbench", exact: true }).click();
  await expect(page.getByRole("heading", { name: "My Chats" })).toBeVisible({ timeout: T });
};
const costTab = async () => {
  await page.getByRole("navigation", { name: "Screens" }).getByRole("link", { name: "Quality and ROI", exact: true }).click();
  await page.getByRole("tab", { name: "WhatsApp Cost", exact: true }).click();
  await expect(page.getByRole("region", { name: "Overview by Period" })).toBeVisible({ timeout: T });
};

test.beforeAll(async ({ browser }) => {
  mkdirSync(SHOTS, { recursive: true });
  stack = await startStack();
  const ctx = await browser.newContext({ baseURL: WA_WEB, viewport: { width: 1366, height: 768 }, deviceScaleFactor: 2 });
  page = await ctx.newPage();
  page.on("request", (r) => { const u = r.url(); if (/^(data|blob|about):/.test(u)) return; const h = new URL(u).hostname; if (h !== "127.0.0.1" && h !== "localhost") external.push(u); });
  page.on("pageerror", (e) => pageErrors.push(e.message));
  await page.goto("/");
  await page.getByRole("button", { name: "Simulator", exact: true }).click();
  await page.getByRole("button", { name: "Enter the Simulator" }).click();
  await expect(page.getByRole("heading", { name: "My Chats" })).toBeVisible({ timeout: T });
});
test.afterAll(async () => { await page?.context().close(); stack?.stop(); });

test("Setup: every queue starts off, and Rina K. (Team Lead) turns them on through the settings route", async () => {
  const off = await api("GET", "/v1/settings/reply-consolidation");
  expect(off.json.queues.every((q: { enabled: boolean }) => !q.enabled)).toBe(true);
  const queues = { queues: off.json.queues.map((q: { queue: string }) => ({ queue: q.queue, enabled: true })) };
  expect((await api("PUT", "/v1/settings/reply-consolidation", queues)).status, "Chiew is an agent: refused").toBe(403);
  const on = await api("PUT", "/v1/settings/reply-consolidation", queues, await teamLeadAuth(API));
  expect(on.status).toBe(200);
  expect(on.json.queues.every((q: { enabled: boolean }) => q.enabled)).toBe(true);
  await page.getByRole("button", { name: /Go Available/ }).click();
  await expect(row(page, NADIA)).toBeVisible({ timeout: T });
  await expect(row(page, MEI)).toBeVisible({ timeout: T });
});

test("FR1: the Handover Summary shows the open tickets and the Last Conversation line", async () => {
  await select(page, MEI);
  const block = airis(page).getByRole("group", { name: "Handover Summary" });
  await expect(block).toBeVisible({ timeout: T });
  const apiPanel = (await api("GET", `/v1/chats/${chatId("mei")}/airis`)).json.handover;
  expect(apiPanel.openTickets.length).toBeGreaterThan(0);
  for (const t of apiPanel.openTickets) {
    await expect(block.getByText(t.id)).toBeVisible();
    await expect(block.getByText(t.title, { exact: false })).toBeVisible();
  }
  await expect(block).toContainText("Open Tickets");
  await expect(block.locator('[data-row="last-conversation"]')).toHaveText(`Last Conversation: ${apiPanel.lastConversation}`);
  await select(page, NADIA);
  await expect(airis(page).getByRole("group", { name: "Handover Summary" }).locator('[data-row="last-conversation"]')).toBeVisible({ timeout: T });
});

test("FR2, FR4, FR6, LM5: the demo walk on Nadia (greeting warning, held waiting note, one reply, link sent separately, locked Send)", async () => {
  await select(page, NADIA);
  await expect(thread(page).getByText(/I’m Chiew from Kirana Mobile/).first()).toBeVisible({ timeout: T });
  await clickAction(page, "Verify Identity");
  await expect(airis(page).getByText(/Verified by Airis/)).toBeVisible({ timeout: T });
  const id = chatId("nadia");

  // 1. A greeting only: warned, nothing sent.
  await type("Hi Nadia!");
  await send().click();
  const warn = page.getByRole("status", { name: "Greeting Only", exact: true });
  await expect(warn).toBeVisible({ timeout: T });
  await expect(warn).toContainText("This reply is only a greeting");
  await expect(warn.getByRole("button", { name: "Add the Answer", exact: true })).toBeVisible();
  await expect(warn.getByRole("button", { name: "Send Anyway", exact: true })).toBeVisible();
  await expect(thread(page).getByText("Hi Nadia!", { exact: true })).toHaveCount(0);
  await expect(send(), "Send locks for the debounce time after a click (LM5)").toBeDisabled();
  await shot("greeting-warning");
  await warn.getByRole("button", { name: "Add the Answer", exact: true }).click();
  await expect(composer(page)).toBeFocused();
  expect(interventions("greeting_warned")).toHaveLength(1);

  // 2. A waiting note is held, alone for up to 45 s.
  await type("Let me check the price for you.");
  await expect(send()).toBeEnabled({ timeout: T });
  await send().click();
  const held = page.getByRole("group", { name: "Held Reply" });
  await expect(held).toContainText(/Held · Merges With Your Answer · Sends Alone in 0:(4\d|3\d)/, { timeout: T });
  await expect(held).toContainText("Let me check the price for you.");
  await expect(airis(page).getByText("One Reply · Greeting, Context and Answer")).toBeVisible();
  const first = (await api("GET", `/v1/chats/${id}`)).json.hold;
  expect(first.reason).toBe("waiting_note");
  expect(Date.parse(first.dueAt) - Date.parse(first.parts[0].at)).toBe(45_000);
  await shot("held-waiting-note");

  // 3. Send as One Reply replaces the waiting note; the hold shows its short countdown.
  await airis(page).getByRole("button", { name: "Send as One Reply", exact: true }).click();
  await expect(held).toContainText(/Held · Sends in 0:\d\d/, { timeout: T });
  await expect(held.getByRole("button", { name: "Send Now", exact: true })).toBeVisible();
  const merged = (await api("GET", `/v1/chats/${id}`)).json.hold;
  expect(merged.parts).toHaveLength(2);
  await expect(held).toContainText(merged.mergedText.split("\n")[0].slice(0, 30));
  expect(merged.mergedText).not.toContain("Let me check");
  // The warned "Hi Nadia!" was never sent, so only the two held parts count.
  const tagged = thread(page).getByText("Chiew · 2 Replies Sent as 1");
  await expect(tagged, "the hold delivers by itself after its timer").toBeVisible({ timeout: 20_000 });
  await expect(held).toHaveCount(0);
  await expect(thread(page).getByText(merged.mergedText.split("\n")[0].slice(0, 30)).first()).toBeVisible();
  await shot("merged-sent");
  const sent = interventions("merged_sent")[0];
  // Only the held parts are merged, so the originals minus the one message sent is avoided.
  const originals = JSON.parse(sent.originals) as string[];
  expect(originals).toHaveLength(2);
  expect(sent.messages_avoided).toBe(originals.length - 1);
  expect(interventions().map((i) => i.kind)).toContain("waiting_note_replaced");

  // 4. A link goes out at once, on its own.
  await expect(thread(page).getByText(/How much is it/)).toBeVisible({ timeout: T });
  await type("Details are here: https://example.test/asia-roam");
  await expect(page.getByText("Sent Separately · Link").first()).toBeVisible({ timeout: T });
  await expect(send()).toBeEnabled({ timeout: T });
  await send().click();
  await expect(thread(page).getByText("Chiew · Sent Separately · Link")).toBeVisible({ timeout: T });
  await expect(page.getByRole("group", { name: "Held Reply" })).toHaveCount(0);
  await shot("exception-link");
  expect(interventions("exception_sent")).toHaveLength(1);
});

test("LM1, LM2, LM4, LM5, LM7: three clicks on the same draft make one check and no second analysis", async () => {
  const id = chatId("nadia");
  const usage = () => rows<{ task: string; cache_hit: number; chat_id: string; tokens_cached: number; full_history_tokens_est: number | null }>("SELECT task, cache_hit, chat_id, tokens_cached, full_history_tokens_est FROM ai_usage WHERE chat_id = ? AND id NOT LIKE 'use-wa-%' ORDER BY rowid", id);
  const customers = () => rows<{ n: number }>("SELECT COUNT(*) AS n FROM messages WHERE chat_id = ? AND sender = 'customer'", id)[0].n;
  const customerMessages = customers();
  const customersBefore = customerMessages;
  const analyses = usage().filter((u) => u.task === "context_analysis");
  expect(analyses.length, "one analysis for each customer message, whatever the send count").toBeLessThanOrEqual(customerMessages);
  expect(analyses.length).toBeGreaterThan(0);
  const before = usage().length;
  const checksBefore = usage().filter((u) => u.task === "message_check" && !u.cache_hit).length;
  await type("Thank you!");
  for (let i = 0; i < 3; i++) {
    await expect(send()).toBeEnabled({ timeout: T });
    await send().click();
    await expect(page.getByRole("status", { name: "Greeting Only", exact: true })).toBeVisible({ timeout: T });
    await expect(send(), "locked right after a click").toBeDisabled();
  }
  const added = usage().slice(before);
  // The only analysis allowed is for a customer message that arrived meanwhile (the simulator may answer the link); sends add none.
  expect(added.filter((u) => u.task === "context_analysis").length).toBeLessThanOrEqual(customers() - customersBefore);
  expect(usage().filter((u) => u.task === "context_analysis").length).toBeLessThanOrEqual(customers());
  expect(added.filter((u) => u.task === "message_check" && !u.cache_hit)).toHaveLength(1);
  expect(usage().filter((u) => u.task === "message_check" && !u.cache_hit).length).toBe(checksBefore + 1);
  expect(added.filter((u) => u.cache_hit).length, "repeat sends reuse the check").toBeGreaterThanOrEqual(2);
  expect(rows<{ n: number }>("SELECT COUNT(*) AS n FROM audit_events WHERE action = 'ai.cache_hit'")[0].n).toBeGreaterThanOrEqual(1);
  expect(analyses.some((u) => (u.full_history_tokens_est ?? 0) > 0), "metering rows carry the full-history estimate (LM3, LM7)").toBe(true);
  await composer(page).fill("");
});

test("FR5: a draft that asks one of the step's questions is offered the others in one message", async () => {
  await select(page, MEI);
  await clickAction(page, "Use Suggested Reply");
  await clickAction(page, "Send");
  const id = chatId("mei");
  await expect(thread(page).getByText(/You won’t need to repeat anything/).first()).toBeVisible({ timeout: 30_000 });
  await expect(composer(page)).toHaveValue(/technician for tomorrow/, { timeout: T });
  const draft = await composer(page).inputValue();
  const q1 = "Will someone be home between 10 am and 12 pm tomorrow?";
  await type(`${draft} ${q1}`);
  const prompt = page.getByRole("group", { name: "Ask Everything in One Message" });
  await expect(prompt).toBeVisible({ timeout: T });
  const adv = (await api("POST", `/v1/chats/${id}/messages/advise`, { text: `${draft} ${q1}` })).json.advisories.bundledQuestions;
  expect(adv.missing.length).toBeGreaterThan(0);
  await prompt.getByRole("button", { name: "Add Questions", exact: true }).click();
  for (const q of adv.missing) await expect(composer(page)).toHaveValue(new RegExp(q.replace(/[?.]/g, "\\$&")));
  await expect(prompt).toHaveCount(0, { timeout: T });
  // Typing never calls the model: the advise route wrote no usage row.
  expect(rows<{ n: number }>("SELECT COUNT(*) AS n FROM ai_usage WHERE chat_id = ? AND task = 'message_check' AND id NOT LIKE 'use-wa-%'", id)[0].n).toBe(1);
});

test("AU1, AU3, AU5, AU6: WhatsApp Cost shows the locked baseline, live rows on top, reconciliation and the ROI", async () => {
  await page.getByRole("navigation", { name: "Screens" }).getByRole("link", { name: "Workbench", exact: true }).click();
  await costTab();
  const ov = (await api("GET", "/v1/whatsapp-cost/overview")).json;
  // Overview rows match the API's own figures.
  for (const m of ov.months) {
    const r = page.locator(`tr[data-month="${m.month}"]`);
    await expect(r).toContainText(m.monthLabel);
    await expect(r).toContainText(m.serviceMessages.toLocaleString("en-MY"));
  }
  await expect(page.getByRole("region", { name: "Overview by Period" }).getByText("Simulated").first()).toBeVisible();
  for (const m of ov.months) for (const b of m.byNumber) await expect(page.locator(`[data-bar="${m.month}-${b.numberId}"]`)).toContainText(b.serviceMessages.toLocaleString("en-MY"));
  // The queue filter asks the API again.
  await page.getByLabel("Team or Queue").selectOption(ov.queues[0]);
  const filtered = (await api("GET", `/v1/whatsapp-cost/overview?queue=${encodeURIComponent(ov.queues[0])}`)).json;
  await expect(page.locator(`tr[data-month="${filtered.months[0].month}"]`)).toContainText(filtered.months[0].serviceMessages.toLocaleString("en-MY"), { timeout: T });
  await page.getByLabel("Team or Queue").selectOption("");
  await toTop(page.getByRole("region", { name: "Overview by Period" }));
  await shot("cost-overview");

  // Baseline: locked, with its hash. A change is refused.
  const base = (await api("GET", "/v1/whatsapp-cost/baseline")).json;
  const card = page.getByRole("region", { name: "Locked Baseline" });
  await expect(card.getByText("Locked", { exact: true })).toBeVisible();
  await expect(card.locator('[data-hash="baseline"]')).toHaveText(base.sha256);
  expect((await api("PUT", "/v1/whatsapp-cost/baseline", { months: [] })).status).toBe(409);
  expect(rows<{ n: number }>("SELECT COUNT(*) AS n FROM audit_events WHERE action = 'whatsapp_cost.baseline_change_refused'")[0].n).toBe(1);
  expect((await api("GET", "/v1/whatsapp-cost/baseline")).json.sha256, "the hash does not move").toBe(base.sha256);

  // ROI: every line is the API's, with a drill-down to the rows behind it.
  const roi = (await api("GET", "/v1/whatsapp-cost/roi")).json;
  const report = page.getByRole("region", { name: "ROI Report" });
  for (const l of roi.lines) await expect(report.locator(`tr[data-roi="${l.key}"]`)).toContainText(l.valueLabel);
  expect(roi.lines.map((l: { key: string }) => l.key)).toContain("break_even");
  await expect(report.locator('tr[data-roi="break_even"]')).toContainText("Break-Even Volume");
  await toTop(report);
  await shot("roi-report");
  const avoided = roi.lines.find((l: { key: string; drill: unknown }) => l.key === "messages_avoided");
  await report.locator('tr[data-roi="messages_avoided"]').getByRole("button", { name: /View Log Rows/ }).click();
  const logs = page.getByRole("region", { name: "Logs" });
  const drilled = (await api("GET", `/v1/whatsapp-cost/${avoided.drill.log}?${new URLSearchParams(avoided.drill.query)}`)).json;
  await expect(logs.getByRole("status")).toContainText(`${drilled.total.toLocaleString("en-MY")} rows`, { timeout: T });

  // Reconciliation, including the explained variance.
  const rec = (await api("GET", "/v1/whatsapp-cost/reconciliation")).json;
  const rg = page.getByRole("region", { name: "Reconciliation" });
  for (const r of rec.rows) await expect(rg.locator(`tr[data-recon="${r.month}-${r.numberId}"]`)).toContainText(r.statusLabel);
  await expect(rg).toContainText("Explained Variance");
  await expect(rg).toContainText("4 marketing template messages billed to this number");
  await expect(rg.getByText("Simulated").first()).toBeVisible();
  await toTop(rg);
  await shot("reconciliation");

  // Intervention log: today's live rows are on top and marked Live.
  await logs.getByRole("tab", { name: "Intervention Log" }).click();
  const list = (await api("GET", "/v1/whatsapp-cost/interventions")).json;
  expect(list.items[0].live).toBe(true);
  const top = logs.locator('table[aria-label="Intervention Log"] tbody tr').first();
  await expect(top).toHaveAttribute("data-live", "true", { timeout: T });
  await expect(top.getByText("Live", { exact: true })).toBeVisible();
  await expect(logs.getByRole("status")).toContainText(`${list.total.toLocaleString("en-MY")} rows`);
  await toTop(logs);
  await shot("intervention-log");

  // Filter and page.
  await logs.getByLabel("Kind").selectOption("merged_sent");
  const mergedOnly = (await api("GET", "/v1/whatsapp-cost/interventions?kind=merged_sent")).json;
  await expect(logs.getByRole("status")).toContainText(`${mergedOnly.total.toLocaleString("en-MY")} rows`, { timeout: T });
  await logs.getByRole("button", { name: "Clear Filters" }).click();
  if (list.total > list.pageSize) {
    await logs.getByRole("button", { name: "Next", exact: true }).click();
    await expect(logs.getByRole("status")).toContainText("Page 2 of", { timeout: T });
  }
});

test("LM7, AU2: the LLM Call Log shows the metering columns and marks the demo's own calls Live", async () => {
  const logs = page.getByRole("region", { name: "Logs" });
  await logs.getByRole("tab", { name: "LLM Call Log" }).click();
  const table = logs.locator('table[aria-label="LLM Call Log"]');
  for (const h of ["Tokens In", "Tokens Out", "Cached", "Full History (Est.)", "Cache Hit"]) await expect(table.getByRole("columnheader", { name: h, exact: true })).toBeVisible({ timeout: T });
  const list = (await api("GET", "/v1/whatsapp-cost/llm-calls")).json;
  expect(list.items[0].live).toBe(true);
  await expect(table.locator("tbody tr").first()).toHaveAttribute("data-live", "true");
  await logs.getByLabel("Task").selectOption("context_analysis");
  const one = (await api("GET", "/v1/whatsapp-cost/llm-calls?task=context_analysis")).json;
  await expect(logs.getByRole("status")).toContainText(`${one.total.toLocaleString("en-MY")} rows`, { timeout: T });
});

test("AU7: the export buttons download CSVs with a header row, and each export is audited", async () => {
  const before = rows<{ n: number }>("SELECT COUNT(*) AS n FROM audit_events WHERE action = 'whatsapp_cost.exported'")[0].n;
  const files: Record<string, string> = {};
  for (const [button, kind] of [["Export Interventions", "interventions"], ["Export LLM Calls", "llm-calls"], ["Export Service Messages", "service-messages"], ["Export ROI", "roi"]] as const) {
    const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("region", { name: "Exports" }).getByRole("button", { name: button, exact: true }).click()]);
    expect(dl.suggestedFilename()).toBe(`whatsapp-cost-${kind}.csv`);
    files[kind] = readFileSync(await dl.path(), "utf8");
    expect(files[kind].split("\n")[0].length, `${kind} has a header row`).toBeGreaterThan(5);
  }
  expect(files.interventions.split("\n").length - 2).toBeGreaterThan(0);
  expect(rows<{ n: number }>("SELECT COUNT(*) AS n FROM audit_events WHERE action = 'whatsapp_cost.exported'")[0].n).toBe(before + 4);
});

test("Settings: read only for Chiew; for Rina K. the card saves and shows the API's message for a bad value; Block refuses a greeting-only reply", async () => {
  await settingsPage();
  const card = page.locator("section").filter({ has: page.getByRole("heading", { name: "Reply Consolidation", exact: true }) });
  // Chiew is an agent: the values show, nothing can be changed. Rina K. (Team Lead) makes the changes.
  await expect(page.getByText(SETTINGS_READ_ONLY)).toBeVisible({ timeout: T });
  await expect(card.getByRole("spinbutton", { name: "Hold Timer (Seconds)", exact: true })).toBeDisabled();
  await expect(card.getByRole("button", { name: "Save Reply Consolidation" })).toBeDisabled();
  await switchUser(page, "Rina K.");
  await expect(page.getByText(SETTINGS_READ_ONLY)).toHaveCount(0);
  await expect(card.getByRole("radio", { name: "Warn", exact: true })).toHaveAttribute("aria-checked", "true", { timeout: T });
  for (const n of ["Hold Timer (Seconds)", "Waiting Note Maximum Hold (Seconds)", "Send Debounce (Seconds)", "Log Retention (Days)", "Development Cost (RM)", "Monthly Running Cost (RM)"]) await expect(card.getByRole("spinbutton", { name: n, exact: true })).toBeVisible();
  for (const e of ["Link", "Document", "Payment Instructions", "Legal Disclaimer", "Change of Topic"]) await expect(card.getByRole("switch", { name: e, exact: true })).toBeVisible();
  const current = (await api("GET", "/v1/settings/reply-consolidation")).json;
  for (const q of current.queues) await expect(card.getByRole("switch", { name: q.queue, exact: true })).toHaveAttribute("aria-checked", "true");

  await card.getByRole("spinbutton", { name: "Hold Timer (Seconds)", exact: true }).fill("99");
  await card.getByRole("button", { name: "Save Reply Consolidation" }).click();
  const err = card.getByRole("alert");
  await expect(err).toBeVisible({ timeout: T });
  expect((await err.textContent())?.trim().length).toBeGreaterThan(5);
  expect((await api("GET", "/v1/settings/reply-consolidation")).json.holdSeconds).toBe(current.holdSeconds);

  await card.getByRole("spinbutton", { name: "Hold Timer (Seconds)", exact: true }).fill(String(current.holdSeconds));
  await card.getByRole("textbox", { name: "Link Patterns", exact: true }).fill("https://\nhttp://\nwww.\nbit.ly");
  await card.getByRole("radio", { name: "Block", exact: true }).click();
  await card.getByRole("button", { name: "Save Reply Consolidation" }).click();
  await expect(card.getByRole("status")).toContainText("Saved", { timeout: T });
  const saved = (await api("GET", "/v1/settings/reply-consolidation")).json;
  expect(saved.greetingMode).toBe("block");
  expect(saved.exceptions.find((e: { kind: string }) => e.kind === "link").patterns).toContain("bit.ly");
  expect(rows<{ n: number }>("SELECT COUNT(*) AS n FROM audit_events WHERE action = 'settings.updated' AND actor = 'rina'")[0].n).toBeGreaterThan(0);
  await card.evaluate((el) => el.scrollIntoView({ block: "start" }));
  await shot("settings-reply-consolidation");

  await switchUser(page, "Chiew");
  await workbench();
  await select(page, NADIA);
  await type("Hello Nadia!");
  await send().click();
  const blocked = page.getByRole("status", { name: "Greeting Only · Blocked", exact: true });
  await expect(blocked).toBeVisible({ timeout: T });
  await expect(blocked.getByRole("button", { name: "Send Anyway" })).toHaveCount(0);
  expect(interventions("greeting_blocked")).toHaveLength(1);
});

test("Edit and Send Now: Edit puts the held text back in the composer, Send Now delivers at once", async () => {
  await select(page, NADIA);
  const id = chatId("nadia");
  await type("Your Asia Roam add-on runs for 7 days.");
  await expect(send()).toBeEnabled({ timeout: T });
  await send().click();
  const held = page.getByRole("group", { name: "Held Reply" });
  await expect(held).toBeVisible({ timeout: T });
  await held.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(held).toHaveCount(0, { timeout: T });
  await expect(composer(page)).toHaveValue("Your Asia Roam add-on runs for 7 days.");
  expect(interventions("hold_cancelled")).toHaveLength(1);
  await expect(send()).toBeEnabled({ timeout: T });
  await send().click();
  await expect(held).toBeVisible({ timeout: T });
  await held.getByRole("button", { name: "Send Now", exact: true }).click();
  await expect(thread(page).getByText("Your Asia Roam add-on runs for 7 days.")).toBeVisible({ timeout: T });
  await expect(held).toHaveCount(0);
  expect(rows<{ n: number }>("SELECT COUNT(*) AS n FROM audit_events WHERE action IN ('chat.hold_sent','chat.hold_cancelled') AND target = ?", id)[0].n).toBeGreaterThanOrEqual(2);
});

test("Wi-Fi off: the browser asked only this machine, and no page errors", async () => {
  expect(external).toEqual([]);
  expect(pageErrors).toEqual([]);
  void API;
});
