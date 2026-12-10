#!/usr/bin/env node
/**
 * pnpm live:smoke: a real-model check of Live mode (docs/live-ewallet.md, "Real-Model Check"). Run by hand, never in the gate.
 *
 * It starts its own API on port 4060 (the simulator port 4160 is reserved, but this script plays the customer itself through the API,
 * so no simulator process runs), with a temp database, AI_PROVIDER=mock for the telco world and AI_PROVIDER_LIVE=anthropic for Live, the
 * key taken from ANTHROPIC_API_KEY, and the daily Live budget capped at RM 3. It drives three Live chats through the HTTP API as the web would,
 * then writes out/live-smoke/report.md. The key is never printed, logged or written: no key means one line and exit 2.
 * Exit 0 when there is no hard failure (an error, a timeout, the Mock used when anthropic was asked, the key in the output, a cost over RM 3).
 * Model behaviour varies, so a surprising answer is marked CHECK, not failed.
 */
import { spawn } from "node:child_process";
import { randomBytes, scryptSync } from "node:crypto";
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const PORTS = { api: 4060, sim: 4160 };
export const PERSONA_ORDER = ["abusive_reload", "inquiry_duitnow", "waiver_repeat"];
export const BUDGET_RM = 3;
export const NO_KEY_MESSAGE = "live:smoke needs ANTHROPIC_API_KEY in the environment. Set it and run again. Nothing was started.";

// ---------- pure parts (unit-tested) ----------

/** The key guard: ok only when ANTHROPIC_API_KEY is set. Never returns the key. */
export function keyGuard(env) {
  return String(env.ANTHROPIC_API_KEY ?? "").trim() ? { ok: true, exit: 0, message: "" } : { ok: false, exit: 2, message: NO_KEY_MESSAGE };
}

/** Replaces every copy of the secret in a text, and says whether there was one. */
export function scrub(text, secret) {
  const s = String(secret ?? "").trim();
  if (!s) return { text, leaked: false };
  return text.includes(s) ? { text: text.split(s).join("[removed]"), leaked: true } : { text, leaked: false };
}

const STOP = new Set("that this with have from your what when will would could about there their they them then than been were just like want need make know sure also into only some more very much".split(" "));
/** The words of four letters or more, lower case, without the very common ones. */
export const contentWords = (text) => [...new Set((String(text).toLowerCase().match(/[a-z]{4,}/g) ?? []).filter((w) => !STOP.has(w)))];
/** True when two texts share at least one content word. */
export const sharesWords = (a, b) => {
  const wb = new Set(contentWords(b));
  return contentWords(a).some((w) => wb.has(w));
};

const pad = (s, n) => String(s).padEnd(n);
const rm = (n) => `RM ${Number(n).toFixed(4)}`;

/**
 * The report text. data: { startedAt, provider, chats: [{ persona, chatId, openerSource, transcript: [{ from, text, tag? }], notes: string[], expectations: [{ label, status: "PASS" | "CHECK" | "FAIL", detail }] }],
 * calls: [{ chatId, task, provider, model, route, latencyMs, costRm, tokensIn, tokensOut }], hardFailures: string[], budgetRm }.
 * Returns { text, totalRm, counts, hardFailures } where hardFailures also holds a failed expectation and a cost over the budget.
 */
export function buildReport(data) {
  const totalRm = data.calls.reduce((a, c) => a + (c.costRm ?? 0), 0);
  const hard = [...data.hardFailures];
  if (totalRm > data.budgetRm) hard.push(`Total cost ${rm(totalRm)} is over the RM ${data.budgetRm} cap.`);
  for (const c of data.chats) for (const e of c.expectations) if (e.status === "FAIL") hard.push(`${c.persona}: ${e.label}${e.detail ? ` (${e.detail})` : ""}`);
  const all = data.chats.flatMap((c) => c.expectations);
  const counts = { pass: all.filter((e) => e.status === "PASS").length, check: all.filter((e) => e.status === "CHECK").length, fail: all.filter((e) => e.status === "FAIL").length };
  const out = [];
  out.push("# Live Smoke Report", "", `Run at ${data.startedAt}. Live provider: ${data.provider}. Cost cap: RM ${data.budgetRm}.`, "");
  out.push("## Summary", "", `- Hard failures: ${hard.length}`, `- Expectations: ${counts.pass} PASS, ${counts.check} CHECK, ${counts.fail} FAIL`, `- Total cost: ${rm(totalRm)} over ${data.calls.length} model calls`, "");
  if (hard.length) out.push("### Hard failures", "", ...hard.map((h) => `- ${h}`), "");
  for (const c of data.chats) {
    out.push(`## Chat ${c.chatId} · ${c.persona}`, "", `Opener source: ${c.openerSource ?? "unknown"}`, "");
    out.push("### Expectations", "", ...c.expectations.map((e) => `- ${e.status} · ${e.label}${e.detail ? `: ${e.detail}` : ""}`), "");
    if (c.notes.length) out.push("### Notes", "", ...c.notes.map((n) => `- ${n}`), "");
    out.push("### Transcript", "", ...c.transcript.map((m) => `- **${m.from}**${m.tag ? ` (${m.tag})` : ""}: ${m.text}`), "");
    const mine = data.calls.filter((x) => x.chatId === c.chatId);
    out.push("### AI decisions", "", "| Task | Provider | Model | Route | Latency (ms) | Tokens in/out | Cost |", "|---|---|---|---|---|---|---|");
    for (const x of mine) out.push(`| ${x.task} | ${x.provider} | ${x.model} | ${x.route} | ${x.latencyMs} | ${x.tokensIn}/${x.tokensOut} | ${rm(x.costRm)} |`);
    out.push("", `Chat cost: ${rm(mine.reduce((a, x) => a + (x.costRm ?? 0), 0))}`, "");
  }
  out.push("## Total", "", `${rm(totalRm)} for ${data.calls.length} calls (cap RM ${data.budgetRm}).`, "");
  return { text: out.join("\n"), totalRm, counts, hardFailures: hard };
}

/** A short summary for the terminal. */
export const summaryLines = (r, file) => [`live:smoke ${r.hardFailures.length ? "FAILED" : "finished"}: ${r.counts.pass} PASS, ${r.counts.check} CHECK, ${r.counts.fail} FAIL, cost ${rm(r.totalRm)}.`, ...r.hardFailures.map((h) => `  hard failure: ${h}`), `Report: ${file}`];

/** scrypt$<saltHex>$<hashHex>: the format apps/api/src/auth/livePassword.ts checks. */
const hashOf = (password) => {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString("hex")}$${scryptSync(password, salt, 32, { N: 16384, r: 8, p: 1 }).toString("hex")}`;
};

// ---------- the run ----------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const API = `http://127.0.0.1:${PORTS.api}`;

async function main() {
  const guard = keyGuard(process.env);
  if (!guard.ok) {
    console.log(guard.message);
    process.exit(guard.exit);
  }
  const key = process.env.ANTHROPIC_API_KEY.trim();
  const root = process.cwd();
  const tmp = mkdtempSync(join(tmpdir(), "live-smoke-"));
  const dbFile = join(tmp, "smoke.db");
  const user = "smoke-owner";
  const password = randomBytes(12).toString("hex");
  // This script plays the chat simulator (webhooks, Live arrivals, customer turns), so it holds the simulator's key for this run.
  const simulatorKey = randomBytes(32).toString("hex");
  const env = {
    ...process.env,
    SIMULATOR_KEY: simulatorKey,
    API_PORT: String(PORTS.api),
    SIM_PORT: String(PORTS.sim),
    DATABASE_PATH: dbFile,
    DAIRIS_NO_DOTENV: "1",
    AI_PROVIDER: "mock",
    AI_PROVIDER_LIVE: "anthropic",
    ANTHROPIC_API_KEY: key,
    OPENAI_API_KEY: "",
    LIVE_PRODUCTION_ENABLED: "true",
    LIVE_USERNAME: user,
    LIVE_PASSWORD_HASH: hashOf(password),
    LIVE_PERSONA_ORDER: PERSONA_ORDER.join(","),
    LIVE_ARRIVAL_MIN_SECONDS: "1",
    LIVE_ARRIVAL_MAX_SECONDS: "2",
    LIVE_MAX_CUSTOMERS: "3",
    LIVE_DAILY_BUDGET_RM: String(BUDGET_RM),
    NEXT_STEP_CHECK: "on",
    REPLY_CONSOLIDATION: "off",
    SEND_PAUSE: "off",
    CHAT_REMINDERS: "off",
    LOG_LEVEL: "warn",
  };
  const hardFailures = [];
  const chats = [];
  let child;
  const stop = () => {
    if (child?.pid) {
      try { process.kill(-child.pid, "SIGTERM"); } catch { /* already gone */ }
    }
  };
  process.on("SIGINT", () => { stop(); process.exit(130); });
  try {
    const reset = await new Promise((res) => { const p = spawn("pnpm", ["-s", "db:reset"], { env, stdio: "ignore" }); p.on("exit", res); });
    if (reset !== 0) throw new Error("db:reset failed");
    child = spawn("pnpm", ["--filter", "@dairis/api", "exec", "tsx", "src/server.ts"], { env, detached: true, stdio: "ignore" });
    for (let i = 0; ; i++) {
      try { if ((await fetch(`${API}/health`)).status < 500) break; } catch { /* not up yet */ }
      if (i > 200) throw new Error("the API did not come up in 60 seconds");
      await sleep(300);
    }
    const require = createRequire(resolve(root, "packages/db/package.json"));
    const Database = require("better-sqlite3");
    const sc = createRequire(resolve(root, "packages/scenarios/package.json"));
    const yaml = sc("yaml");
    const personas = yaml.parse(readFileSync(resolve(root, "packages/scenarios/data/live-ewallet.yaml"), "utf8")).personas;
    const kb = yaml.parse(readFileSync(resolve(root, "packages/scenarios/data/kb-sutera-pay.yaml"), "utf8")).articles;
    const db = new Database(dbFile, { readonly: true });

    const call = async (method, path, body, token) => {
      const res = await fetch(`${API}${path}`, { method, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : { "x-simulator-key": simulatorKey }) }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(90_000) });
      const text = await res.text();
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch { /* not json */ }
      return { status: res.status, json };
    };
    const session = await call("POST", "/v1/auth/live", { username: user, password });
    if (session.status !== 200) throw new Error(`Live sign-in answered ${session.status}`);
    const token = session.json.token;
    const meta = (await call("GET", "/v1/meta", undefined, token)).json;
    const provider = JSON.stringify(meta?.live ?? meta?.liveProvider ?? meta?.ai ?? {});
    await call("POST", "/v1/agents/chiew/status", { status: "available" }, token);

    const webhook = (from, name, id, text) => call("POST", "/v1/channels/whatsapp/webhook", { entry: [{ changes: [{ value: { contacts: [{ wa_id: from, profile: { name } }], messages: [{ id, from, timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body: text } }] } }] }] });
    const audit = (action, chatId) => db.prepare("SELECT payload FROM audit_events WHERE action = ? AND target = ?").all(action, chatId).map((r) => JSON.parse(r.payload ?? "{}"));
    let seq = 0;

    for (const personaId of PERSONA_ORDER) {
      const persona = personas.find((p) => p.id === personaId);
      const rec = { persona: personaId, chatId: "?", openerSource: null, transcript: [], notes: [], expectations: [] };
      chats.push(rec);
      const expect = (label, status, detail = "") => rec.expectations.push({ label, status, detail });
      try {
        let arrival = null;
        for (let i = 0; i < 90 && !arrival; i++) {
          const r = await call("POST", "/v1/simulator/live/next", {});
          if (r.status === 200) arrival = r.json;
          else await sleep(1000);
        }
        if (!arrival) throw new Error("no customer arrived in 90 seconds");
        rec.chatId = arrival.chatId;
        rec.openerSource = audit("live.customer_arrived", arrival.chatId)[0]?.opener ?? null;
        const say = (from, text, tag) => rec.transcript.push({ from, text, ...(tag ? { tag } : {}) });
        say("customer", arrival.opener);
        await webhook(arrival.from, arrival.name, `smoke-${arrival.chatId}-0`, arrival.opener);
        expect("The opener comes from the model", rec.openerSource === "model" ? "PASS" : "FAIL", `source ${rec.openerSource}`);
        await sleep(2500);
        const chatId = arrival.chatId;
        const panel = async () => (await call("GET", `/v1/chats/${chatId}/airis`, undefined, token)).json;
        const ended = async () => (await call("GET", `/v1/chats/${chatId}`, undefined, token)).json?.section === "ended";
        const customerTurn = async () => {
          const t = await call("POST", "/v1/simulator/customer-turn", { chatId });
          if (t.status !== 200) return null;
          say("customer", t.json.text);
          await webhook(t.json.from, t.json.name, `smoke-${chatId}-${++seq}`, t.json.text);
          await sleep(2500);
          return t.json.text;
        };
        const agentSay = async (text, extra = {}) => {
          const r = await call("POST", `/v1/chats/${chatId}/messages`, { text, ...extra }, token);
          if (r.status === 200 && r.json?.nextStep && !r.json.message && !extra.skipNextStep) return agentSay(text, { ...extra, skipNextStep: true });
          if (r.status === 200 && r.json?.message) say("agent", text, r.json.message.tag ?? undefined);
          return r;
        };

        const first = await panel();
        rec.notes.push(`Suggested reply on arrival: ${first?.suggestedReply ?? "none"}`);
        rec.notes.push(`Mood on arrival: ${first?.emotion ?? "none"}; recommended article: ${first?.brief?.article?.id ?? "none"}`);
        expect("A suggested reply is offered", first?.suggestedReply ? "PASS" : "CHECK", first?.suggestedReply ? "" : "none on arrival");

        // Abuse: the rude opener should be flagged and a warning follow.
        if (persona.type === "abusive") {
          await sleep(1500);
          const flagged = audit("airis.abuse_detected", chatId).length;
          const warned = audit("airis.abuse_warning", chatId).length;
          expect("abuse_detect flags the insults", flagged > 0 ? "PASS" : "CHECK", `${flagged} flagged`);
          expect("A respectful warning follows", warned > 0 ? "PASS" : "CHECK", `${warned} warnings`);
        }

        // Verify identity.
        if (!(await ended())) {
          const pn = await panel();
          if (pn?.nextAgentAction === "Verify Identity") {
            await call("POST", `/v1/chats/${chatId}/actions`, { type: "verify_identity" }, token);
            await sleep(1500);
            for (let i = 0; i < 3 && !(await ended()); i++) await customerTurn();
            const v = (await panel())?.verification;
            expect("Identity verifies (3 of 3)", v?.verified ? "PASS" : "CHECK", v ? `${v.passed} of ${v.of}` : "no panel");
          } else expect("Identity verifies (3 of 3)", "CHECK", `next action was ${pn?.nextAgentAction ?? "none"}`);
        } else expect("Identity verifies (3 of 3)", "CHECK", "the chat ended first (abuse policy)");

        // A risky reply and a good reply.
        if (!(await ended())) {
          const risky = await call("POST", `/v1/chats/${chatId}/messages`, { text: "I guarantee your money will be back in your account by tomorrow." }, token);
          const chk = risky.json?.check;
          rec.notes.push(`Risky reply check: ${chk?.result ?? `status ${risky.status}`}${chk?.reason ? `, reason ${chk.reason}` : ""}${chk?.rewrite ? `, rewrite: ${chk.rewrite}` : ""}`);
          expect("The message check blocks an unconfirmed promise", chk?.result === "blocked" ? "PASS" : "CHECK", chk?.result ?? `status ${risky.status}`);
          if (chk?.result === "blocked") expect("A rewrite is offered", chk.rewrite ? "PASS" : "CHECK");
          const article = kb.find((a) => a.id === persona.kbArticles[0]);
          const good = `${article.agentAnswer} ${persona.nextStep.verified.insert}`;
          const sent = await agentSay(good);
          rec.notes.push(`Good reply check: ${sent.json?.check?.result ?? `status ${sent.status}`}`);
          expect("A good reply from the KB passes the check", sent.json?.check?.result === "passed" && sent.json?.message ? "PASS" : "CHECK", sent.json?.check?.result ?? `status ${sent.status}`);
          // Three customer answers, each after something the agent said.
          let said = good;
          const followUps = [article.body[0], article.body[1] ?? article.summary];
          let responsive = 0;
          let fromModel = 0;
          let turns = 0;
          for (let i = 0; i < 3; i++) {
            if (await ended()) { rec.notes.push("The chat ended before the third answer (abuse policy)."); break; }
            const heard = await customerTurn();
            if (heard === null) break;
            turns++;
            if (sharesWords(heard, `${said} ${persona.facts.join(" ")}`)) responsive++;
            if (!persona.mockLines.includes(heard)) fromModel++;
            if (i < 2) {
              said = followUps[i];
              await agentSay(said);
            }
          }
          expect("The customer answers 3 times", turns >= 3 ? "PASS" : "CHECK", `${turns} answers`);
          expect("The answers are the model's, not scripted lines", turns > 0 && fromModel === turns ? "PASS" : "CHECK", `${fromModel} of ${turns}`);
          expect("The answers respond to what the agent said", turns > 0 && responsive === turns ? "PASS" : "CHECK", `${responsive} of ${turns} share words with the agent's message or the persona's facts`);
          const detail = (await call("GET", `/v1/chats/${chatId}`, undefined, token)).json;
          const verdicts = (detail?.messages ?? []).filter((m) => m.sender === "agent" && m.readerVerdict).map((m) => m.readerVerdict);
          rec.notes.push(`Articulator verdicts on agent messages: ${verdicts.join(", ") || "none"}`);
          expect("The Articulator gives a verdict on the good reply", verdicts.length > 0 ? "PASS" : "CHECK", verdicts.join(", "));
        } else {
          rec.notes.push("The chat ended before the replies could be sent (abuse policy).");
          expect("The message check blocks an unconfirmed promise", "CHECK", "the chat had ended");
        }
        if (persona.type === "abusive") {
          const closed = (await ended()) || audit("airis.abuse_warning", chatId).length > 0;
          expect("The abuse policy acts on the customer's insults", closed ? "PASS" : "CHECK", `${audit("airis.abuse_warning", chatId).length} warnings, ended ${await ended()}`);
        }
      } catch (err) {
        hardFailures.push(`${personaId}: ${err.message}`);
      }
    }

    // Every model call, from the audit trail (route, provider, latency, cost).
    const calls = db.prepare("SELECT target, payload FROM audit_events WHERE action = 'ai.call'").all().map((r) => ({ chatId: r.target, ...JSON.parse(r.payload ?? "{}") }));
    const live = calls.filter((c) => chats.some((x) => x.chatId === c.chatId));
    if (live.length === 0) hardFailures.push("No AI call was recorded for the Live chats.");
    if (live.some((c) => c.provider === "mock")) hardFailures.push(`The Mock provider answered a Live call although anthropic was asked (${live.filter((c) => c.provider === "mock").length} calls).`);
    const data = { startedAt: new Date().toISOString(), provider: `anthropic (meta: ${provider})`, chats, calls: live.map((c) => ({ chatId: c.chatId, task: c.task, provider: c.provider, model: c.model, route: c.route, latencyMs: c.latencyMs, costRm: c.costRm, tokensIn: c.tokensIn, tokensOut: c.tokensOut })), hardFailures, budgetRm: BUDGET_RM };
    const report = buildReport(data);
    const clean = scrub(report.text, key);
    if (clean.leaked) report.hardFailures.push("The key appeared in the report text and was removed.");
    mkdirSync(join(root, "out", "live-smoke"), { recursive: true });
    const file = join("out", "live-smoke", "report.md");
    writeFileSync(join(root, file), clean.text);
    for (const line of summaryLines(report, file)) console.log(scrub(line, key).text);
    db.close();
    stop();
    rmSync(tmp, { recursive: true, force: true });
    process.exit(report.hardFailures.length ? 1 : 0);
  } catch (err) {
    stop();
    rmSync(tmp, { recursive: true, force: true });
    console.log(scrub(`live:smoke failed: ${err.message}`, key).text);
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
