import { readSimulatorKey, SIMULATOR_KEY_HEADER } from "./key.js";
import { caseIdFromSubject, customerEmail, MailpitClient, sendMail } from "@dairis/mail";
import { loadScenarios, playedScenario, type ChatScenario, type ScenarioChannel } from "@dairis/scenarios";
import { randomUUID } from "node:crypto";

/**
 * The chat simulator plays the customers and decides nothing: the API runs all Airis logic.
 * It signs in, listens to the API's event stream, and posts scripted customer messages to the route of the scenario's channel
 * (WhatsApp webhook, Live Chat webhook or Email inbound). Message ids are fixed per scripted line, so a repeat is ignored by the API.
 */
export interface SimTimings {
  /** Gap between the four customers' first messages. */
  arrivalMs: number;
  /** The normal customer's wait before answering an Airis or agent message (see replyDelayMs). */
  replyMinMs: number;
  replyMaxMs: number;
  /** Fixed pause between lines of one reply (the three identity-check tokens). Unset: each line takes its own typing time (see lineGapMs). */
  gapMs?: number;
  /** Wait before reconnecting to the event stream. */
  reconnectMs: number;
  /** How long a late survey reply (arrivesLate in surveys.yaml) waits before the customer answers. */
  surveyReplyMs: number;
  /** Live mode: how often the simulator asks the API whether a new Sutera Pay customer is due. The API decides (20 to 40 s apart). */
  livePollMs: number;
}

/**
 * Scales the normal customer's reply wait by the customer's replyPace (scenario YAML), so the demo shows fast and slow customers.
 * With the default 5 to 10 s, fast customers take 2 to 4 s, normal 5 to 10 s and slow 10 to 20 s, so the inbox's fastest-first order holds.
 */
export const PACE_SCALE = { fast: 0.4, normal: 1, slow: 2 } as const;
export type ReplyPace = keyof typeof PACE_SCALE;

export const DEFAULT_TIMINGS: SimTimings = { arrivalMs: 6000, replyMinMs: 5000, replyMaxMs: 10000, reconnectMs: 1000, surveyReplyMs: 8000, livePollMs: 3000 };

const firstLine = (s: string) => s.split("\n")[0] ?? "";

/**
 * How long a customer takes to answer: reading the last agent or Airis message (4 words a second) plus typing the reply's first line
 * (3 characters a second). Longer messages take longer, with some natural spread from rand (0 to 1). Result in milliseconds.
 */
export function replyDelayMs(pace: ReplyPace, agentText: string, replyText: string, rand: number, range: { min: number; max: number } = { min: DEFAULT_TIMINGS.replyMinMs, max: DEFAULT_TIMINGS.replyMaxMs }): number {
  const words = agentText.trim() ? agentText.trim().split(/\s+/).length : 0;
  const effort = words / 4 + firstLine(replyText).length / 3;
  const f = 0.7 * Math.min(1, effort / 20) + 0.3 * Math.min(1, Math.max(0, rand));
  return (range.min + (range.max - range.min) * f) * PACE_SCALE[pace];
}

/** The pause before a line that follows another in one reply: its typing time (3 characters a second, 1.5 to 4 s) times the pace, unless a fixed gap is set. */
export function lineGapMs(pace: ReplyPace, lineText: string, fixedMs?: number): number {
  if (fixedMs !== undefined) return fixedMs;
  return Math.min(4000, Math.max(1500, (firstLine(lineText).length / 3) * 1000)) * PACE_SCALE[pace];
}

export function timingsFromEnv(env: Record<string, string | undefined> = process.env): SimTimings {
  const num = (v: string | undefined, d: number) => (v !== undefined && v !== "" && Number.isFinite(Number(v)) ? Number(v) : d);
  return {
    ...DEFAULT_TIMINGS,
    arrivalMs: num(env.SIM_ARRIVAL_SECONDS, DEFAULT_TIMINGS.arrivalMs / 1000) * 1000,
    replyMinMs: num(env.SIM_REPLY_MIN_SECONDS, DEFAULT_TIMINGS.replyMinMs / 1000) * 1000,
    replyMaxMs: num(env.SIM_REPLY_MAX_SECONDS, DEFAULT_TIMINGS.replyMaxMs / 1000) * 1000,
    gapMs: env.SIM_LINE_GAP_SECONDS !== undefined && env.SIM_LINE_GAP_SECONDS !== "" && Number.isFinite(Number(env.SIM_LINE_GAP_SECONDS)) ? Number(env.SIM_LINE_GAP_SECONDS) * 1000 : undefined,
    surveyReplyMs: num(env.SIM_SURVEY_REPLY_MS, DEFAULT_TIMINGS.surveyReplyMs),
    livePollMs: num(env.SIM_LIVE_POLL_SECONDS, DEFAULT_TIMINGS.livePollMs / 1000) * 1000,
  };
}

/** Where survey emails arrive and replies go: the same Mailpit the API uses (SMTP_HOST, SMTP_PORT, MAILPIT_API, SURVEY_FROM). */
export interface SimMail {
  smtpHost: string;
  smtpPort: number;
  mailpitApi: string;
  surveyFrom: string;
}

export function mailFromEnv(env: Record<string, string | undefined> = process.env): SimMail {
  return { smtpHost: env.SMTP_HOST || "localhost", smtpPort: Number(env.SMTP_PORT ?? 1025), mailpitApi: env.MAILPIT_API || "http://localhost:8025", surveyFrom: env.SURVEY_FROM || "caira-survey@kirana.demo" };
}

export interface SimulatorOptions {
  apiUrl: string;
  /** The simulator's private key. Default: SIMULATOR_KEY, or the key file beside the database. */
  key?: () => string;
  /** Mailpit settings for survey replies. Default: from the environment. */
  mail?: SimMail;
  timings?: Partial<SimTimings>;
  log?: (line: string) => void;
}

const digits = (s: string) => s.replace(/\D/g, "");
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** WhatsApp Cloud API message webhook shape (see WhatsAppWebhook in packages/contracts). */
export function whatsappPayload(sc: ChatScenario, id: string, text: string) {
  const from = digits(sc.customer.phoneFull);
  return { entry: [{ changes: [{ value: { contacts: [{ wa_id: from, profile: { name: sc.customer.fullName } }], messages: [{ id, from, timestamp: String(Math.floor(Date.now() / 1000)), type: "text" as const, text: { body: text } }] } }] }] };
}

/** The Live Chat widget payload (LiveChatWebhook in packages/contracts): one message, the customer matched by the pre-chat form's phone. */
export function liveChatPayload(sc: ChatScenario, id: string, text: string) {
  return { sessionId: `sim-${sc.chatId}`, messageId: id, customer: { phone: sc.customer.phoneFull, name: sc.customer.fullName }, text };
}

/**
 * The mail gateway payload (EmailInbound in packages/contracts): one email from the customer's address. The first email carries the
 * scenario's subject; every later one is "Re: <subject>" and answers the first (inReplyTo).
 */
export function emailPayload(sc: ChatScenario, id: string, text: string, first: boolean) {
  const subject = sc.email?.subject ?? "";
  return { messageId: id, from: sc.customer.email, subject: first ? subject : `Re: ${subject}`.trim(), text, ...(first ? {} : { inReplyTo: `sim-${sc.chatId}-0-0` }) };
}

/** The API route for each channel the simulator plays. */
export const CHANNEL_ROUTES = { whatsapp: "/v1/channels/whatsapp/webhook", live_chat: "/v1/channels/live-chat/webhook", email: "/v1/channels/email/inbound" } as const;

/** Where a scenario customer's message goes, and its body: the route and payload of the scenario's channel. */
export function customerPost(sc: ChatScenario, id: string, text: string, first = false): { path: string; body: unknown } {
  const body = sc.channel === "live_chat" ? liveChatPayload(sc, id, text) : sc.channel === "email" ? emailPayload(sc, id, text, first) : whatsappPayload(sc, id, text);
  return { path: CHANNEL_ROUTES[sc.channel], body };
}

/** The WhatsApp webhook payload for a Live customer, whose identity the API gave (a fictional phone number and name). */
export function livePayload(from: string, name: string, id: string, text: string) {
  return { entry: [{ changes: [{ value: { contacts: [{ wa_id: from, profile: { name } }], messages: [{ id, from, timestamp: String(Math.floor(Date.now() / 1000)), type: "text" as const, text: { body: text } }] } }] }] };
}

/** The header the API reads (CORRELATION_HEADER in packages/contracts; the simulator does not depend on the contracts package). */
export const CORRELATION_HEADER = "x-correlation-id";

/** One id per call to the API. The simulator is background work, not a person, so its ids start with sys- (docs/behavioral-intelligence.md section 10). */
export const simulatorCorrelationId = () => `sys-sim-${randomUUID()}`;

/** fetch with a fresh correlation id on every call to the API. Calls to other hosts (Mailpit) are left as they are. */
export function correlatedFetch(api: string, base: typeof fetch = globalThis.fetch, key: () => string = () => ""): typeof fetch {
  return (input, init = {}) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!url.startsWith(api)) return base(input, init);
    const headers = new Headers(init.headers);
    headers.set(CORRELATION_HEADER, simulatorCorrelationId());
    // The simulator's private key goes to the API only, never to another host.
    const k = key();
    if (k) headers.set(SIMULATOR_KEY_HEADER, k);
    return base(input, { ...init, headers });
  };
}

/**
 * The key as the simulator holds it: SIMULATOR_KEY, or the file the API creates on its first start. Read again while empty (the API
 * may start after the simulator) and after a 401 (the key file was replaced), so the simulator never needs restarting for it.
 */
export function simulatorKeyHolder(read: () => string = () => readSimulatorKey()) {
  let cached = "";
  return {
    get: () => (cached ||= read()),
    forget: () => void (cached = ""),
  };
}

/**
 * The simulator's fetch: the correlation id and the key on every API call. A 401 from the API means the key is wrong or missing, so the
 * key is read again on the next call, and the operator is told once (until a call succeeds) why no customer arrives.
 */
export function simulatorFetch(api: string, base: typeof fetch, keys: ReturnType<typeof simulatorKeyHolder>, log: (line: string) => void): typeof fetch {
  const keyed = correlatedFetch(api, base, keys.get);
  let told = false;
  return async (input, init) => {
    const res = await keyed(input, init);
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!url.startsWith(api)) return res;
    if (res.status === 401) {
      keys.forget();
      if (!told) log("the API refused the simulator's key (401): the API and the simulator must share data/simulator.key, or the same SIMULATOR_KEY");
      told = true;
    } else if (res.ok) told = false;
    return res;
  };
}

/** GET /v1/demo/run (DemoRunState in packages/contracts): the Demo Control Center's running set, as the simulator reads it. */
export interface DemoRunInfo {
  setId: string | null;
  run: number;
  chats: Array<{ scenarioId: string; chatId: string; channel: ScenarioChannel; inSet: boolean; order: number | null; pulseCheck: boolean }>;
}

/**
 * The scenarios as a demo run plays them: each under this run's chat id and on its channel (the set's channel for the set's customers),
 * and the set's customers in arrival order. With no set started (setId null), the scenarios exactly as written and the scripted ones in order.
 */
export function playlistOf(scenarios: ChatScenario[], run: DemoRunInfo | null): { played: ChatScenario[]; arrivals: ChatScenario[] } {
  if (!run?.setId) return { played: scenarios, arrivals: scenarios.filter((s) => s.arrival === "scripted") };
  const played = run.chats.flatMap((c) => {
    const sc = scenarios.find((s) => s.id === c.scenarioId);
    return sc ? [{ entry: c, sc: playedScenario(sc, c.channel, c.chatId, { pulseCheck: c.pulseCheck }) }] : [];
  });
  const arrivals = played.filter((p) => p.entry.inSet).sort((a, b) => (a.entry.order ?? 0) - (b.entry.order ?? 0)).map((p) => p.sc);
  return { played: played.map((p) => p.sc), arrivals };
}

export function createSimulator(opts: SimulatorOptions) {
  // Every API call below goes through this fetch, so each post carries its own correlation id and the simulator's key.
  const log = opts.log ?? (() => undefined);
  const fetch = simulatorFetch(opts.apiUrl.replace(/\/$/, ""), globalThis.fetch, simulatorKeyHolder(opts.key), log);
  const t: SimTimings = { ...DEFAULT_TIMINGS, ...opts.timings };
  const scenarios = loadScenarios().chats;
  /**
   * Demo Control Center (docs/behavioral-intelligence.md section 7): the running set from GET /v1/demo/run. Read on every connect and on
   * demo.run_started. Until a set has run, `played` is the scenarios as written, so the scripted run is exactly as before.
   */
  let demoRun: DemoRunInfo | null = null;
  let played: ChatScenario[] = scenarios;
  let playlist: ChatScenario[] = scenarios.filter((s) => s.arrival === "scripted");
  /** Changes with each run, so an arrival loop of an earlier run stops. */
  let generation = 0;
  const byChat = (chatId: string) => played.find((s) => s.chatId === chatId);
  const paceOf = (chatId: string): ReplyPace => byChat(chatId)?.customer.replyPace ?? "normal";
  /** The last agent or Airis message text per chat: what the customer reads before answering. */
  const lastAgentText = new Map<string, string>();
  const scheduling = new Set<string>();
  const api = opts.apiUrl.replace(/\/$/, "");

  const mail = opts.mail ?? mailFromEnv();
  const surveysAnswered = new Set<string>(); // survey ids whose email the customer has replied to
  const surveyTimers = new Set<NodeJS.Timeout>();
  const sent = new Set<string>(); // message ids already posted
  const arrived = new Set<string>(); // scenarios whose first message went out
  const replyTimers = new Map<string, NodeJS.Timeout>();
  let available = false;
  let arrivals: Promise<void> | null = null;
  let stopped = false;
  let connected = false;
  let abort: AbortController | null = null;
  let firstConnect: (() => void) | null = null;
  /** Chats whose reply was held back because the presenter pressed Customer Goes Quiet. They resume when the chat may talk again. */
  const skipped = new Set<string>();
  let resumeTimer: NodeJS.Timeout | null = null;

  /**
   * Asks the API whether the chat may receive a customer message now. Checked at the moment of sending, never only when a reply
   * is scheduled, so a chat set to quiet after the timer was set still gets nothing. An unknown chat (not created yet) is fine.
   */
  async function gate(chatId: string): Promise<"ok" | "quiet" | "ended"> {
    try {
      const res = await fetch(`${api}/v1/chats/${chatId}`);
      if (!res.ok) return "ok";
      const c = (await res.json()) as { section?: string; customerQuiet?: boolean };
      return c.section === "ended" ? "ended" : c.customerQuiet ? "quiet" : "ok";
    } catch {
      return "ok";
    }
  }

  /** True if the chat is quiet right now (and remembers it, so the reply is sent when it is not). */
  async function heldQuiet(chatId: string): Promise<boolean> {
    if ((await gate(chatId)) !== "quiet") return false;
    skipped.add(chatId);
    log(`${chatId} · customer is quiet, reply held`);
    return true;
  }

  /** Posts one customer message on the scenario's channel (WhatsApp, Live Chat or Email). */
  function postCustomer(sc: ChatScenario, id: string, text: string, first = false) {
    const { path, body } = customerPost(sc, id, text, first);
    return fetch(`${api}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  }

  async function postLine(sc: ChatScenario, step: number, i: number, text: string) {
    const id = `sim-${sc.chatId}-${step}-${i}`;
    if (sent.has(id)) return;
    if (await heldQuiet(sc.chatId)) return;
    const res = await postCustomer(sc, id, text, step === 0 && i === 0);
    if (res.ok) {
      sent.add(id);
      log(`${sc.customer.fullName} · step ${step} · line ${i + 1} posted`);
    } else log(`${sc.customer.fullName} · webhook answered ${res.status}`);
  }

  /** The first message of a scenario (its step 0 lines). True when every line went out. */
  async function arrive(sc: ChatScenario): Promise<boolean> {
    const lines = sc.steps[0]?.customerReplies ?? [];
    for (let i = 0; i < lines.length; i++) await postLine(sc, 0, i, lines[i].text);
    return lines.every((_, i) => sent.has(`sim-${sc.chatId}-0-${i}`));
  }

  /**
   * The customers who arrive, in order: the scripted ones, or the running set's customers on the set's channels. An on-demand scenario
   * (the demo email) arrives here only when a set includes it; otherwise only when the presenter asks.
   */
  async function runArrivals(gen: number) {
    const order = playlist;
    for (const sc of order) {
      if (stopped || !available || gen !== generation) return;
      if (arrived.has(sc.chatId)) continue;
      arrived.add(sc.chatId);
      if (!(await arrive(sc))) arrived.delete(sc.chatId); // the API refused it: try again next time
      if (order.some((x) => !arrived.has(x.chatId))) await sleep(t.arrivalMs);
    }
  }

  /** Customer Sends an Email (Demo): the API published simulator.email_requested, so that scenario's customer writes now. */
  async function arriveOnDemand(scenarioId: string) {
    const sc = played.find((s) => s.id === scenarioId && s.arrival === "on_demand");
    if (!sc || stopped) return;
    arrived.add(sc.chatId);
    const ok = await arrive(sc);
    if (!ok) arrived.delete(sc.chatId);
    log(`${sc.customer.fullName} · on-demand ${sc.channel} message ${ok ? "sent" : "refused"}`);
  }

  function startArrivals() {
    if (arrivals) return;
    const run: Promise<void> = runArrivals(generation)
      .catch((e) => log(`arrivals stopped: ${(e as Error).message}`))
      .finally(() => {
        if (arrivals === run) arrivals = null;
      });
    arrivals = run;
  }

  /** Forgets every chat of the earlier run: what was sent, who arrived, pending replies and held replies. */
  function dropChatState() {
    generation++;
    arrivals = null;
    sent.clear();
    arrived.clear();
    surveysAnswered.clear();
    lastAgentText.clear();
    scheduling.clear();
    skipped.clear();
    for (const timer of replyTimers.values()) clearTimeout(timer);
    replyTimers.clear();
  }

  /**
   * Reads the running set (GET /v1/demo/run, which needs the simulator's own session). A new run drops the earlier run's chat state and
   * plays the set; the reset has set the agent Offline, so arrivals start when the presenter goes Available. An API without the route, or
   * a refusal, leaves the scripted run as it is.
   */
  async function readRun(fresh: boolean) {
    let next: DemoRunInfo;
    try {
      const res = await fetch(`${api}/v1/demo/run`);
      if (!res.ok) return;
      next = (await res.json()) as DemoRunInfo;
    } catch {
      return;
    }
    const changed = fresh || next.run !== (demoRun?.run ?? 0) || next.setId !== (demoRun?.setId ?? null);
    demoRun = next;
    ({ played, arrivals: playlist } = playlistOf(scenarios, next));
    if (!changed) return;
    if (fresh) available = false;
    if (fresh || next.setId) dropChatState();
    log(next.setId ? `demo set ${next.setId} · run ${next.run} · ${playlist.map((s) => `${s.customer.fullName} by ${s.channel}`).join(", ")}` : "scripted run");
  }

  /** Free-text mode is the API's setting (FREE_TEXT_MODE); the simulator only asks. It never holds a model key. */
  async function freeTextOn(): Promise<boolean> {
    try {
      const res = await fetch(`${api}/v1/meta`);
      return res.ok && ((await res.json()) as { freeTextMode?: boolean }).freeTextMode === true;
    } catch {
      return false;
    }
  }

  let freeSeq = 0;
  /** Free-text mode: ask the API what the customer says (the model plays the persona there) and post it. Identity answers come back one token at a time. */
  async function freeReply(chatId: string) {
    const sc = byChat(chatId);
    if (!sc) return;
    for (let i = 0; i < 3 && !stopped; i++) {
      if (await heldQuiet(chatId)) return;
      const res = await fetch(`${api}/v1/simulator/customer-turn`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ chatId }) });
      if (!res.ok) {
        log(`${sc.customer.fullName} · customer-turn answered ${res.status}`);
        return;
      }
      const { text } = (await res.json()) as { text: string };
      if (await heldQuiet(chatId)) return; // the model call took a moment: ask again just before sending
      const id = `sim-ft-${chatId}-${Date.now().toString(36)}-${freeSeq++}`;
      const post = await postCustomer(sc, id, text);
      if (!post.ok) {
        log(`${sc.customer.fullName} · webhook answered ${post.status}`);
        return;
      }
      log(`${sc.customer.fullName} · free-text reply posted`);
      if (!/^\[answer:/i.test(text)) return;
      await sleep(lineGapMs(paceOf(chatId), text, t.gapMs));
    }
  }

  /**
   * Added inquiries (docs/multi-inquiry.md section 5): the API says whether the customer owes a token answer for one, or the account holder
   * owes an approval. Tokens are posted through the webhook like any other message; the approval goes through the simulator-only route.
   * Returns true when it acted, so the scripted step is left alone.
   */
  async function inquiryReply(chatId: string, sc: ChatScenario): Promise<boolean> {
    let acted = false;
    for (let i = 0; i < 4 && !stopped; i++) {
      let turn: { action: string; inquiry?: number; text?: string };
      try {
        const res = await fetch(`${api}/v1/simulator/chats/${chatId}/inquiry-turn`);
        if (!res.ok) return acted;
        turn = (await res.json()) as typeof turn;
      } catch {
        return acted;
      }
      if (turn.action === "authorise" && turn.inquiry) {
        const res = await fetch(`${api}/v1/simulator/chats/${chatId}/inquiries/${turn.inquiry}/authorise`, { method: "POST" });
        log(`${sc.customer.fullName} · inquiry ${turn.inquiry} · account holder approval ${res.ok ? "sent" : `answered ${res.status}`}`);
        return true;
      }
      if (turn.action !== "answer" || !turn.text) return acted;
      if (await heldQuiet(chatId)) return true;
      const id = `sim-inq-${chatId}-${Date.now().toString(36)}-${freeSeq++}`;
      const post = await postCustomer(sc, id, turn.text);
      if (!post.ok) return true;
      log(`${sc.customer.fullName} · inquiry ${turn.inquiry} · answer posted`);
      acted = true;
      await sleep(lineGapMs(paceOf(chatId), turn.text, t.gapMs));
    }
    return acted;
  }

  /**
   * Articulator AI (docs/articulator.md section 3): when the last agent message used a term the customer would not follow, the API says so
   * once and gives the customer's words. They are posted through the webhook like any other message, and the scripted lines wait for the explanation.
   * Returns true when it acted.
   */
  async function articulatorReply(chatId: string, sc: ChatScenario): Promise<boolean> {
    let turn: { action: string; text?: string };
    try {
      const res = await fetch(`${api}/v1/simulator/chats/${chatId}/articulator-turn`);
      if (!res.ok) return false;
      turn = (await res.json()) as typeof turn;
    } catch {
      return false;
    }
    if (turn.action !== "confused" || !turn.text) return false;
    if (await heldQuiet(chatId)) return true;
    const id = `sim-art-${chatId}-${Date.now().toString(36)}-${freeSeq++}`;
    const post = await postCustomer(sc, id, turn.text);
    if (post.ok) log(`${sc.customer.fullName} · did not follow the last reply, said so`);
    return true;
  }

  /** Answer the chat's current step with the scripted lines not yet sent. The API says which step that is. */
  async function replyTo(chatId: string) {
    const sc = byChat(chatId);
    if (!sc) return;
    const open = await gate(chatId);
    if (open === "ended") return;
    if (open === "quiet") {
      skipped.add(chatId);
      log(`${sc.customer.fullName} · customer is quiet, reply held`);
      return;
    }
    if (await inquiryReply(chatId, sc)) return;
    if (await articulatorReply(chatId, sc)) return;
    if (await freeTextOn()) return freeReply(chatId);
    const res = await fetch(`${api}/v1/chats/${chatId}/airis`);
    if (!res.ok) return;
    const { step } = (await res.json()) as { step: number };
    const lines = sc.steps[step]?.customerReplies ?? [];
    for (let i = 0; i < lines.length; i++) {
      if (stopped) return;
      if (sent.has(`sim-${chatId}-${step}-${i}`)) continue;
      await postLine(sc, step, i, lines[i].text);
      if (i < lines.length - 1) await sleep(lineGapMs(paceOf(chatId), lines[i + 1].text, t.gapMs));
    }
  }

  /** A held reply is sent once the chat is no longer quiet and still open. An ended chat forgets it. */
  async function resumeSkipped() {
    for (const chatId of [...skipped]) {
      if (stopped) return;
      const g = await gate(chatId);
      if (g === "quiet") continue;
      skipped.delete(chatId);
      if (g === "ok") scheduleReply(chatId);
    }
  }

  /** The first scripted line not yet sent, when the API says the chat is at a step that has one. Empty when unknown (free text, inquiry, Articulator). */
  async function knownReplyText(chatId: string): Promise<string> {
    try {
      const sc = byChat(chatId);
      const res = await fetch(`${api}/v1/chats/${chatId}/airis`);
      if (!sc || !res.ok) return "";
      const { step } = (await res.json()) as { step: number };
      const lines = sc.steps[step]?.customerReplies ?? [];
      return lines.find((_, i) => !sent.has(`sim-${chatId}-${step}-${i}`))?.text ?? "";
    } catch {
      return "";
    }
  }

  // ---- Live mode (docs/live-ewallet.md section 4): Sutera Pay customers played by the model on the API side ----
  /** Reply pace per Live chat, as the API chose it when the customer arrived. */
  const livePace = new Map<string, ReplyPace>();
  let liveLoop: Promise<void> | null = null;

  async function postLive(from: string, name: string, id: string, text: string): Promise<boolean> {
    for (let attempt = 0; attempt < 3 && !stopped; attempt++) {
      try {
        const res = await fetch(`${api}/v1/channels/whatsapp/webhook`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(livePayload(from, name, id, text)) });
        if (res.ok) return true;
        log(`live customer · webhook answered ${res.status}`);
      } catch {
        // the API is not reachable; try again
      }
      await sleep(500);
    }
    return false;
  }

  /** Asks the API for the next Live customer (204 means none is due) and posts the opener through the webhook. */
  async function liveTick() {
    let res: Response;
    try {
      res = await fetch(`${api}/v1/simulator/live/next`, { method: "POST" });
    } catch {
      return;
    }
    if (res.status !== 200) return;
    const next = (await res.json()) as { chatId: string; opener: string; from: string; name: string; pace: ReplyPace };
    livePace.set(next.chatId, next.pace);
    const ok = await postLive(next.from, next.name, `sim-live-${next.chatId}-0`, next.opener);
    log(`${next.name} · live customer ${ok ? "arrived" : "could not be posted"}`);
  }

  /** Asks the API whether a Live customer the agent left waiting writes again (204 means none is due) and posts it through the webhook. */
  async function liveChaseTick() {
    let res: Response;
    try {
      res = await fetch(`${api}/v1/simulator/live/chase`, { method: "POST" });
    } catch {
      return;
    }
    if (res.status !== 200) return;
    const c = (await res.json()) as { chatId: string; text: string; from: string; name: string; number: number; queued: boolean };
    const ok = await postLive(c.from, c.name, `sim-live-${c.chatId}-chase-${Date.now().toString(36)}-${freeSeq++}`, c.text);
    log(`${c.name} · ${c.queued ? "still in the queue, asked again" : `chased the agent (${c.number})`}${ok ? "" : ", could not be posted"}`);
  }

  function startLive() {
    if (liveLoop) return;
    liveLoop = (async () => {
      while (!stopped) {
        await liveTick().catch((e) => log(`live arrivals: ${(e as Error).message}`));
        await liveChaseTick().catch((e) => log(`live chase: ${(e as Error).message}`));
        await sleep(t.livePollMs);
      }
    })().finally(() => (liveLoop = null));
  }

  /** A Live customer answers after a natural pause: the reply comes from the API (customer-turn), then goes through the webhook. Identity answers come back one token at a time. */
  async function liveReply(chatId: string) {
    for (let i = 0; i < 3 && !stopped; i++) {
      const res = await fetch(`${api}/v1/simulator/customer-turn`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ chatId }) });
      if (!res.ok) return;
      const turn = (await res.json()) as { text: string; from?: string; name?: string; pace?: ReplyPace };
      if (!turn.from || !turn.name) return;
      if (turn.pace) livePace.set(chatId, turn.pace);
      const ok = await postLive(turn.from, turn.name, `sim-live-${chatId}-${Date.now().toString(36)}-${freeSeq++}`, turn.text);
      if (!ok) return;
      log(`${turn.name} · live reply posted`);
      if (!/^\[answer:/i.test(turn.text)) return;
      await sleep(lineGapMs(livePace.get(chatId) ?? "normal", turn.text, t.gapMs));
    }
  }

  function scheduleLiveReply(chatId: string) {
    if (stopped || replyTimers.has(chatId)) return;
    const wait = replyDelayMs(livePace.get(chatId) ?? "normal", lastAgentText.get(chatId) ?? "", "", Math.random(), { min: t.replyMinMs, max: t.replyMaxMs });
    const timer = setTimeout(() => {
      replyTimers.delete(chatId);
      liveReply(chatId).catch((e) => log(`live reply failed: ${(e as Error).message}`));
    }, wait);
    replyTimers.set(chatId, timer);
  }

  function scheduleReply(chatId: string) {
    if (stopped || replyTimers.has(chatId) || scheduling.has(chatId)) return;
    // A chat that is not one of the four scripted ones is a Live customer (the API says 409 if it is neither).
    if (!byChat(chatId)) return scheduleLiveReply(chatId);
    scheduling.add(chatId);
    const agentText = lastAgentText.get(chatId) ?? "";
    void (async () => {
      const free = await freeTextOn();
      const replyText = free ? "" : await knownReplyText(chatId);
      scheduling.delete(chatId);
      if (stopped || replyTimers.has(chatId)) return;
      const wait = replyDelayMs(paceOf(chatId), agentText, replyText, Math.random(), { min: t.replyMinMs, max: t.replyMaxMs });
      const timer = setTimeout(() => {
        replyTimers.delete(chatId);
        replyTo(chatId).catch((e) => log(`reply failed: ${(e as Error).message}`));
      }, wait);
      replyTimers.set(chatId, timer);
    })();
  }

  /**
   * A survey email went out: when it is for a scripted customer, find it in Mailpit (it can take a moment to arrive)
   * and answer it from surveys.yaml, by email to the survey address. A late reply waits surveyReplyMs first.
   */
  async function answerSurvey(surveyId: string, ticketId: string) {
    const all = loadScenarios();
    const sv = all.surveys.surveys.find((v) => v.id === surveyId && v.reply) ?? all.surveys.surveys.find((v) => v.caseRef === ticketId && v.date === "Today" && v.reply);
    if (!sv?.reply || surveysAnswered.has(sv.id + ticketId)) return;
    const to = customerEmail(sv.customer);
    const box = new MailpitClient(mail.mailpitApi, 2000);
    let original: Awaited<ReturnType<MailpitClient["get"]>> | null = null;
    for (let i = 0; i < 40 && !stopped && !original; i++) {
      try {
        const hit = (await box.list()).find((m) => m.To.some((a) => a.Address.toLowerCase() === to) && caseIdFromSubject(m.Subject) === ticketId);
        if (hit) original = await box.get(hit.ID);
      } catch {
        // Mailpit not answering yet; try again
      }
      if (!original) await sleep(250);
    }
    if (!original) {
      log(`survey ${sv.id} · email for ${to} not found in Mailpit`);
      return;
    }
    surveysAnswered.add(sv.id + ticketId);
    const send = async () => {
      try {
        await sendMail({ host: mail.smtpHost, port: mail.smtpPort }, { from: to, to: mail.surveyFrom, subject: `Re: ${original!.Subject}`, text: sv.reply!, inReplyTo: `<${original!.MessageID.replace(/^<|>$/g, "")}>` });
        log(`survey ${sv.id} · ${sv.customer} replied by email`);
      } catch (e) {
        surveysAnswered.delete(sv.id + ticketId);
        log(`survey ${sv.id} · reply failed: ${(e as Error).message}`);
      }
    };
    const wait = sv.arrivesLate ? t.surveyReplyMs : 0;
    if (wait <= 0) return send();
    const timer = setTimeout(() => {
      surveyTimers.delete(timer);
      void send();
    }, wait);
    surveyTimers.add(timer);
  }

  /**
   * A Live survey email went out: after SIM_SURVEY_REPLY_MS the AI customer answers it. The words come from the API (survey-reply: the model on the API side,
   * or the persona's line from live-ewallet.yaml), and the reply goes by email to Mailpit, the same way as a scripted telco reply.
   */
  async function answerLiveSurvey(surveyId: string) {
    const key = `live:${surveyId}`;
    if (surveysAnswered.has(key)) return;
    surveysAnswered.add(key);
    const send = async () => {
      try {
        const res = await fetch(`${api}/v1/simulator/survey-reply`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ surveyId }) });
        if (!res.ok) throw new Error(`the API answered ${res.status}`);
        const r = (await res.json()) as { to: string; from: string; subject: string; text: string; inReplyTo: string };
        await sendMail({ host: mail.smtpHost, port: mail.smtpPort }, { from: r.from, to: r.to, subject: r.subject, text: r.text, inReplyTo: r.inReplyTo });
        log(`survey ${surveyId} · live customer replied by email`);
      } catch (e) {
        surveysAnswered.delete(key);
        log(`survey ${surveyId} · live reply failed: ${(e as Error).message}`);
      }
    };
    if (t.surveyReplyMs <= 0) return send();
    const timer = setTimeout(() => {
      surveyTimers.delete(timer);
      void send();
    }, t.surveyReplyMs);
    surveyTimers.add(timer);
  }

  /** A fresh database (pnpm db:reset) has no chats: forget what was sent so the run can start over. */
  async function reconcile() {
    try {
      const res = await fetch(`${api}/v1/chats`);
      const { chats } = (await res.json()) as { chats: unknown[] };
      if (chats.length === 0) {
        sent.clear();
        arrived.clear();
        surveysAnswered.clear();
      }
    } catch {
      // the API is not reachable; the next event will retry
    }
  }

  async function onEvent(type: string, data: string) {
    if (type === "hello") {
      connected = true;
      firstConnect?.();
      firstConnect = null;
      return;
    }
    let e: { type?: string; status?: string; chatId?: string; from?: string; text?: string; surveyId?: string; ticketId?: string; world?: string };
    try {
      e = JSON.parse(data);
    } catch {
      return;
    }
    if (type === "agent.status_changed" && (e as { world?: string }).world === "ewallet") {
      // The Live agent's availability belongs to the Live world; the API decides when a customer is due.
      startLive();
    } else if (type === "agent.status_changed") {
      available = e.status === "available";
      if (available) {
        await reconcile();
        startArrivals();
      }
    } else if (type === "demo.run_started") {
      await readRun(true);
    } else if (type === "simulator.email_requested" && (e as { scenarioId?: string }).scenarioId) {
      void arriveOnDemand((e as { scenarioId: string }).scenarioId).catch((err) => log(`on-demand message failed: ${(err as Error).message}`));
    } else if (type === "airis.updated" && e.chatId && skipped.has(e.chatId)) {
      void resumeSkipped();
    } else if (type === "survey.sent" && e.surveyId && e.world === "ewallet") {
      void answerLiveSurvey(e.surveyId).catch((err) => log(`live survey reply failed: ${(err as Error).message}`));
    } else if (type === "survey.sent" && e.surveyId && e.ticketId) {
      void answerSurvey(e.surveyId, e.ticketId).catch((err) => log(`survey reply failed: ${(err as Error).message}`));
    } else if (type === "message.received" && e.chatId && (e.from === "airis" || e.from === "agent")) {
      lastAgentText.set(e.chatId, e.text ?? "");
      scheduleReply(e.chatId);
    }
  }

  async function connectOnce() {
    // No person signs in: the simulator proves itself with its key, so nothing it does is recorded as a member of staff.
    await readRun(false);
    abort = new AbortController();
    const res = await fetch(`${api}/v1/events?world=all`, { signal: abort.signal });
    if (!res.ok || !res.body) throw new Error(`event stream answered ${res.status}`);
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      buf += dec.decode(value, { stream: true });
      let cut: number;
      while ((cut = buf.indexOf("\n\n")) >= 0) {
        const block = buf.slice(0, cut);
        buf = buf.slice(cut + 2);
        const type = block.match(/^event: (.+)$/m)?.[1];
        const data = block.match(/^data: (.+)$/m)?.[1];
        if (type && data) await onEvent(type, data);
      }
    }
  }

  async function loop() {
    while (!stopped) {
      try {
        await connectOnce();
      } catch (e) {
        if (!stopped) log(`event stream: ${(e as Error).message}; retrying`);
      }
      connected = false;
      if (!stopped) await sleep(t.reconnectMs);
    }
  }

  return {
    /** Connects and resolves once the event stream is open. Keeps reconnecting if the API restarts. */
    start(): Promise<void> {
      stopped = false;
      // The quiet flag changes through the API; airis.updated usually announces it, and this is the safety net.
      resumeTimer ??= setInterval(() => void (skipped.size && resumeSkipped()), 2000);
      resumeTimer.unref();
      const ready = new Promise<void>((r) => (firstConnect = r));
      void loop();
      startLive();
      return ready;
    },
    stop() {
      stopped = true;
      abort?.abort();
      if (resumeTimer) clearInterval(resumeTimer);
      resumeTimer = null;
      skipped.clear();
      livePace.clear();
      for (const timer of replyTimers.values()) clearTimeout(timer);
      replyTimers.clear();
      scheduling.clear();
      for (const timer of surveyTimers) clearTimeout(timer);
      surveyTimers.clear();
    },
    status: () => ({ connected, available, arrived: [...arrived], sent: [...sent], held: [...skipped], setId: demoRun?.setId ?? null, run: demoRun?.run ?? 0 }),
  };
}
