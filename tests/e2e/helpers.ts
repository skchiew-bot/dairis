import { createRequire } from "node:module";
import { resolve } from "node:path";
import { OUT_DIR } from "../support/paths";
import { expect, type Browser, type BrowserContext, type Locator, type Page } from "@playwright/test";

/** Shared by every acceptance spec. The agent side only clicks what the UI offers; customers are the chat simulator. */
export const SCRATCH = OUT_DIR;
export const DB_PATH = `${SCRATCH}/e2e.db`;
export const GUARD_LOG = `${SCRATCH}/e2e-network-guard.log`;
export const WEB = "http://127.0.0.1:5183";
export const MAILPIT = "http://127.0.0.1:8125";
export const T = 20_000;

export const shot = (page: Page, name: string) => page.screenshot({ path: `${SCRATCH}/e2e-${name}.png` });

// ---------- app page: viewport, no outside requests ----------

export interface App {
  ctx: BrowserContext;
  page: Page;
  /** URLs the browser asked for that are not on this machine (must stay empty: Wi-Fi off). */
  external: string[];
  pageErrors: string[];
}

export async function openApp(browser: Browser): Promise<App> {
  const ctx = await browser.newContext({ baseURL: WEB, viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const external: string[] = [];
  const pageErrors: string[] = [];
  page.on("request", (r) => {
    const u = r.url();
    if (/^(data|blob|about):/.test(u)) return;
    const host = new URL(u).hostname;
    if (host !== "127.0.0.1" && host !== "localhost") external.push(u);
  });
  page.on("pageerror", (e) => pageErrors.push(e.message));
  return { ctx, page, external, pageErrors };
}

/** Login screen to Workbench, through the UI: pick Simulator, then enter. */
export async function signIn(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "Simulator", exact: true }).click();
  await page.getByRole("button", { name: "Enter the Simulator" }).click();
  await expect(page.getByRole("heading", { name: "My Chats" })).toBeVisible({ timeout: T });
}

/** Header navigation (client-side, no reload). */
export async function goTo(page: Page, screen: "Workbench" | "Caira Survey Insights" | "Quality and ROI" | "Gold Cases") {
  await page.getByRole("navigation", { name: "Screens" }).getByRole("link", { name: screen, exact: true }).click();
  await expect(page.getByRole("navigation", { name: "Screens" }).getByRole("link", { name: screen, exact: true })).toHaveAttribute("aria-current", "page");
}

// ---------- people and settings ----------

/** The caption a person without settings.manage sees on every settings control. */
export const SETTINGS_READ_ONLY = "Only a Team Lead can change settings. Switch to Rina K. to edit.";

/** Header person chip, Switch Demo User (client-side, no reload). Only a Team Lead (Rina K.) may change settings. */
export async function switchUser(page: Page, name: "Chiew" | "Rina K." | "Aisyah R.") {
  await page.getByRole("button", { name: /^Signed in as/ }).click();
  await page.getByRole("menuitemradio", { name: new RegExp(`^${name.replace(".", "\\.")}`) }).click();
  await expect(page.getByTestId("person-chip")).toContainText(name, { timeout: T });
}

/**
 * Bearer header for Rina K. (Team Lead), for settings changed through the API. Signed in from the test process, not the page,
 * so the page keeps its own session and cookie.
 */
export async function teamLeadAuth(apiUrl: string): Promise<{ authorization: string }> {
  const r = await fetch(`${apiUrl}/v1/auth/demo`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ mode: "simulator", agentId: "rina" }) });
  if (!r.ok) throw new Error(`Rina K. sign-in answered ${r.status}`);
  return { authorization: `Bearer ${((await r.json()) as { token: string }).token}` };
}

// ---------- workbench locators ----------

export const inbox = (page: Page) => page.getByRole("navigation", { name: "My chats" });
export const row = (page: Page, name: RegExp) => inbox(page).getByRole("button", { name });
export const thread = (page: Page) => page.locator('div.wb-col[aria-live="polite"]');
export const airis = (page: Page) => page.getByRole("complementary", { name: "Airis" });
export const composer = (page: Page) => page.getByRole("textbox", { name: "Reply" });
export const action = (page: Page, label: string) => page.getByRole("button", { name: label, exact: true });

export const NADIA = /N•+ A\.|Nadia/;
export const MEI = /Mei Ling/;
export const JASON = /Jason/;
export const PRIYA = /P•+ N\.|Priya/;

export async function select(page: Page, name: RegExp) {
  await row(page, name).click();
  await expect(row(page, name)).toHaveAttribute("aria-pressed", "true");
}

/** Customer Details starts collapsed for each chat. Opens it if it is closed. */
export async function openCustomerDetails(page: Page) {
  const b = page.getByRole("button", { name: /^Customer Details/ });
  if ((await b.getAttribute("aria-expanded")) !== "true") await b.click();
  await expect(b).toHaveAttribute("aria-expanded", "true");
}

/** The blocked-draft flow: Use Rewrite fills the composer, the check runs, then Send is its own click. */
export async function rewriteAndSend(page: Page, expected: RegExp = /Asia Roam is RM 38 for 7 days/) {
  await action(page, "Use Rewrite").click();
  await expect(composer(page)).toHaveValue(expected);
  await expect(action(page, "Send"), "Send enables once the rewrite passed the check").toBeEnabled({ timeout: T });
  await action(page, "Send").click();
}

/** Click the next-action button the UI offers, once it is there. */
export async function clickAction(page: Page, label: string) {
  const b = action(page, label);
  await expect(b, `next action "${label}" should be offered`).toBeVisible({ timeout: T });
  await expect(b).toBeEnabled({ timeout: T });
  await b.click();
}

export async function closeWith(page: Page, reasonLabel: string) {
  await clickAction(page, "Close Chat");
  const opt = page.getByRole("menuitemradio", { name: reasonLabel, exact: true });
  await opt.click();
  await expect(opt).toHaveAttribute("aria-checked", "true");
  await page.getByRole("button", { name: "Confirm Close", exact: true }).click();
}

// ---------- read-only database access (audit rows only; the API has no test-only routes) ----------

type Row = Record<string, unknown>;
const requireFromDb = createRequire(resolve(process.cwd(), "packages/db/package.json"));

/** Runs one read-only query on a demo database file (the main stack's by default). */
export function dbRowsFrom<T = Row>(path: string, sql: string, ...params: unknown[]): T[] {
  const Database = requireFromDb("better-sqlite3") as new (p: string, o?: object) => { prepare(s: string): { all(...p: unknown[]): unknown[] }; close(): void };
  const db = new Database(path, { readonly: true });
  try {
    return db.prepare(sql).all(...params) as T[];
  } finally {
    db.close();
  }
}

/** Runs one read-only query on the demo database file. */
export const dbRows = <T = Row>(sql: string, ...params: unknown[]): T[] => dbRowsFrom<T>(DB_PATH, sql, ...params);

export const auditRows = (action: string, target?: string) =>
  dbRows<{ id: string; actor: string; action: string; target: string | null; payload: string | null; at: string }>(
    `SELECT id, actor, action, target, payload, at FROM audit_events WHERE action = ?${target ? " AND target = ?" : ""} ORDER BY rowid`,
    ...(target ? [action, target] : [action]),
  );

export const chatIdOf = (scenarioLike: string): string => {
  const r = dbRows<{ id: string }>("SELECT id FROM chats WHERE scenario_id LIKE ? ORDER BY rowid LIMIT 1", `%${scenarioLike}%`);
  if (!r[0]) throw new Error(`no chat for scenario ${scenarioLike}`);
  return r[0].id;
};

// ---------- Mailpit (the fake one on test ports) ----------

export interface MailSummary { ID: string; Subject: string; Read: boolean; To: { Address: string }[]; From: { Address: string } }
export async function mailbox(): Promise<MailSummary[]> {
  const r = await fetch(`${MAILPIT}/api/v1/messages?limit=100`);
  return ((await r.json()) as { messages: MailSummary[] }).messages;
}

export const text = async (l: Locator) => ((await l.textContent()) ?? "").replace(/\s+/g, " ").trim();
