import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { loadScenarios, stageConfidences } from "@dairis/scenarios";
import * as s from "./schema";
import { generateWaHistory } from "./waHistory";

/** The demo's fixed "now": the scenario dates (1 Dec, 2 Dec, Today) are relative to this. */
export const DEMO_TODAY = "2026-12-07";

const MONTHS: Record<string, string> = { Nov: "11", Dec: "12" };
const isoDate = (d: string) => {
  if (d === "Today") return DEMO_TODAY;
  const [day, mon] = d.split(" ");
  return `2026-${MONTHS[mon]}-${day.padStart(2, "0")}`;
};
/** Review rows seeded as earlier history carry this id prefix; any other review id was made live through the API. */
export const HISTORICAL_REVIEW_PREFIX = "RV-H-";
/** Aggregate monthly ai_usage rows for the simulated month. */
export const SIMULATED_USAGE_PREFIX = "use-sim-";

/** "Reply received 2 Dec 9:15 pm" or "Reply received today 10:07 am" → ISO time in Malaysia time (+08:00). */
function repliedAtOf(label: string | undefined, date: string): string | null {
  const t = label?.match(/(\d{1,2}):(\d{2}) (am|pm)/i);
  if (!t) return null;
  let h = Number(t[1]) % 12;
  if (t[3].toLowerCase() === "pm") h += 12;
  const day = label?.match(/(\d{1,2}) (Nov|Dec)/);
  const d = day ? isoDate(`${day[1]} ${day[2]}`) : isoDate(date);
  return `${d}T${String(h).padStart(2, "0")}:${t[2]}:00+08:00`;
}
const ticketIn = (text: string) => text.match(/DEMO-\d{6}/)?.[0];

/** Customers who appear only in survey replies and the voice evaluation. Fictional; same masking rules. */
const SURVEY_ONLY_CUSTOMERS = [
  { id: "cus-farid", nameMasked: "Farid H.", nameFull: "Farid Hamdan", nricMasked: "870412-18-••••", nricFull: "870412-18-5203", phoneMasked: "+60 13-••• 4410", phoneFull: "+60 13-000 4410", account: "Kirana Postpaid 69", address: "47300 Petaling Jaya, Selangor", ticket: "DEMO-103388", category: "Billing › Dispute", opened: "2026-11-27", closed: "2026-11-30" },
  { id: "cus-siti", nameMasked: "Siti N.", nameFull: "Siti Norazah", nricMasked: "920905-19-••••", nricFull: "920905-19-5672", phoneMasked: "+60 19-••• 3381", phoneFull: "+60 19-000 3381", account: "Kirana Postpaid 129", address: "81300 Skudai, Johor", ticket: "DEMO-103290", category: "Plan › Upgrade", opened: "2026-11-29", closed: "2026-11-29" },
  { id: "cus-kumar", nameMasked: "Kumar R.", nameFull: "Kumar Rajan", nricMasked: "850220-20-••••", nricFull: "850220-20-5139", phoneMasked: "+60 12-••• 7764", phoneFull: "+60 12-000 7764", account: "Kirana Fibre 500", address: "58100 Taman Desa, Kuala Lumpur", ticket: "DEMO-103154", category: "Service › Outage", opened: "2026-11-28", closed: "2026-11-28" },
];

const CHAT_TICKETS: Record<string, { category: string; status: "open" | "resolved" | "disputed"; closed?: string }> = {
  "DEMO-103871": { category: "Billing › Bill Query", status: "resolved", closed: "2026-12-02" },
  "DEMO-103655": { category: "Broadband › Intermittent Connection", status: "disputed", closed: "2026-12-01" },
  "DEMO-103402": { category: "SIM › Replacement Delivery", status: "open" },
};

export function seed(db: BetterSQLite3Database<typeof s>) {
  const sc = loadScenarios();
  const now = `${DEMO_TODAY}T09:00:00+08:00`;

  // Demo people (gold-cases.yaml staff, in routing order). Reviewers take no chats: maxSlots 0 keeps assignment away from them.
  for (const p of sc.gold.staff) {
    db.insert(s.agents).values({ id: p.id, name: p.name, team: p.team, status: "offline", statusSince: now, maxSlots: p.permissions.includes("gold_case.review") ? 0 : 3, role: p.role, permissions: JSON.stringify(p.permissions) }).run();
  }

  for (const chat of sc.chats) {
    const c = chat.customer;
    const customerId = `cus-${chat.id.split("-")[0]}`;
    const [account, address] = Object.values(c.account);
    db.insert(s.customers).values({ id: customerId, nameMasked: c.maskedName, nameFull: c.fullName, nricMasked: c.nricMasked, nricFull: c.nricFull, phoneMasked: c.phoneMasked, phoneFull: c.phoneFull, account, address, accountNo: c.accountNo, email: c.email, passportMasked: c.passportMasked ?? null, passportFull: c.passportFull ?? null }).run();
    const prior = chat.journey.contacts.filter((x) => x.date !== "Today");
    const opened = new Map<string, string>();
    for (const x of prior) {
      const t = ticketIn(x.summary);
      if (t && !opened.has(t)) opened.set(t, isoDate(x.date));
    }
    for (const [ticketId, openedAt] of opened) {
      const meta = CHAT_TICKETS[ticketId];
      db.insert(s.tickets).values({ id: ticketId, customerId, status: meta.status, category: meta.category, openedAt, closedAt: meta.closed ?? null }).run();
    }
    prior.forEach((x, i) =>
      db.insert(s.contacts).values({ id: `${customerId}-c${i + 1}`, customerId, channel: x.channel, startedAt: isoDate(x.date), summary: x.summary, ticketId: ticketIn(x.summary) ?? null }).run(),
    );
  }

  for (const c of SURVEY_ONLY_CUSTOMERS) {
    db.insert(s.customers).values({ id: c.id, nameMasked: c.nameMasked, nameFull: c.nameFull, nricMasked: c.nricMasked, nricFull: c.nricFull, phoneMasked: c.phoneMasked, phoneFull: c.phoneFull, account: c.account, address: c.address }).run();
    db.insert(s.tickets).values({ id: c.ticket, customerId: c.id, status: "resolved", category: c.category, openedAt: c.opened, closedAt: c.closed }).run();
  }

  // Accounts that are not chats: the ones an agent can find and add as an inquiry (accounts.yaml).
  for (const a of sc.accounts.directory) {
    db.insert(s.customers).values({ id: a.id, nameMasked: a.maskedName, nameFull: a.fullName, nricMasked: a.nricMasked, nricFull: a.nricFull, phoneMasked: a.phoneMasked, phoneFull: a.phoneFull, account: a.accountName, address: a.address ?? null, accountNo: a.accountNo, email: a.email, passportMasked: a.passportMasked ?? null, passportFull: a.passportFull ?? null }).run();
  }

  seedGold(db, sc.gold, sc.liveGold);

  // Historical surveys only. Today's surveys (Nadia sent, Mei Ling and Jason held) are created live when those chats close.
  const customerByTicket = new Map(db.select({ id: s.tickets.id, customerId: s.tickets.customerId }).from(s.tickets).all().map((t) => [t.id, t.customerId]));
  for (const v of sc.surveys.surveys.filter((x) => x.date !== "Today")) {
    db.insert(s.surveys).values({ id: v.id, ticketId: v.caseRef, customerId: customerByTicket.get(v.caseRef)!, status: "replied", sentAt: isoDate(v.date), score: v.score, replyText: v.reply, sentiment: v.sentiment, themes: v.themes, effort: v.effort, repliedAt: repliedAtOf(v.replied, v.date) }).run();
    if (!v.evaluation) continue;
    const e = v.evaluation;
    const route = e.route.includes("Human") ? "human_reviewer" : e.route.includes("Reference") ? "reference_model" : "distilled_only";
    const [dConf, rConf] = stageConfidences(e.conf);
    const conf = rConf ?? dConf;
    const rubric = e.audit.match(/Rubric: ([^\n]+)/)?.[1] ?? "";
    const model = e.audit.match(/Models?: ([^\n]+)/)?.[1] ?? "";
    const [dModel, rModel] = model.split(", then ");
    const stages = [
      { stage: "distilled", model: dModel, confidence: dConf },
      { stage: "reference", model: rModel ?? null, confidence: route === "distilled_only" ? null : rConf },
    ];
    const isVoice = v.topic.includes("Voice");
    db.insert(s.evaluations).values({ id: e.id, source: isVoice ? "post_call" : "survey", surveyId: v.id, agentName: isVoice && e.id === sc.quality.voiceEvaluation.id ? sc.quality.voiceEvaluation.agent : null, channel: v.topic.split(" · ").at(-1)!, finding: e.finding, rationale: e.why, evidence: e.evidence, rubricVersion: rubric, modelVersion: model, confidence: conf, route, recommendation: e.rec, risk: e.risk, stages: JSON.stringify(stages), createdAt: isoDate(v.date) }).run();
    const tokens = e.audit.match(/Tokens: ([\d,]+) in · ([\d,]+) out/);
    const cost = Number(e.audit.match(/Cost RM ([\d.]+)/)?.[1] ?? 0);
    const minutes = Number(e.audit.match(/Transcription (\d+) min/)?.[1] ?? 0);
    if (tokens) db.insert(s.aiUsage).values({ id: `use-${e.id}`, evaluationId: e.id, task: "evaluate", provider: "mock", model, tokensIn: Number(tokens[1].replace(/,/g, "")), tokensOut: Number(tokens[2].replace(/,/g, "")), transcriptionMin: minutes, costRm: cost, at: isoDate(v.date) }).run();
    if (route === "human_reviewer") db.insert(s.reviews).values({ id: `${HISTORICAL_REVIEW_PREFIX}${e.id}`, evaluationId: e.id, reviewer: "qa.lead", outcome: "upheld", reason: "Finding confirmed by QA", at: isoDate(v.date) }).run();
  }

  // Human review queue: below threshold after the reference model, no review yet.
  for (const q of sc.quality.reviewQueue) {
    const conf = Number(q.conf);
    // Simulated: the distilled model was clearly below the threshold, the reference model still below it.
    const stages = [
      { stage: "distilled", model: "airis-distilled v1.4", confidence: Math.round((conf - 0.12) * 100) / 100 },
      { stage: "reference", model: "airis-reference v2.1", confidence: conf },
    ];
    db.insert(s.evaluations).values({ id: q.id, source: q.ch === "Voice" ? "post_call" : "live", agentName: q.agent, channel: q.ch, finding: q.finding, rationale: q.finding, evidence: q.ev, rubricVersion: q.ch === "Voice" ? "QA-Voice v2.7" : "QA-Digital v3.2", modelVersion: "airis-distilled v1.4, then airis-reference v2.1", confidence: conf, route: "human_reviewer", risk: "low", stages: JSON.stringify(stages), createdAt: DEMO_TODAY }).run();
  }

  // The simulated November month as aggregate ai_usage rows, one per spend line, so the AI spend totals are SUM(ai_usage).
  // Live calls add rows on top. Volumes: "398.6 M" tokens, "240,136 min" of audio.
  const simMonth = sc.metricsData.month;
  const volume = (text: string) => (text.trim() === "" ? 0 : text.includes("M") ? Number.parseFloat(text) * 1e6 : Number(text.replace(/[^\d.]/g, "")));
  const [inLine, outLine, voiceLine, infraLine] = sc.metricsData.simulated.spend;
  const month = (id: string, task: string, v: Partial<{ tokensIn: number; tokensOut: number; transcriptionMin: number }>, costRm: number) =>
    db.insert(s.aiUsage).values({ id: `${SIMULATED_USAGE_PREFIX}${id}`, evaluationId: null, task: "monthly_volume", provider: "simulated", model: task, tokensIn: v.tokensIn ?? 0, tokensOut: v.tokensOut ?? 0, transcriptionMin: v.transcriptionMin ?? 0, costRm, at: `${simMonth}-30T23:59:00+08:00` }).run();
  month("input", "input_tokens", { tokensIn: Math.round(volume(inLine.volume)) }, inLine.costRm);
  month("output", "output_tokens", { tokensOut: Math.round(volume(outLine.volume)) }, outLine.costRm);
  month("voice", "voice_transcription", { transcriptionMin: volume(voiceLine.volume) }, voiceLine.costRm);
  month("infra", "infrastructure", {}, infraLine.costRm);

  seedWaHistory(db, sc.waCost);

  db.insert(s.settings).values({ key: "blinkEnabled", value: "true" }).run();

  db.insert(s.auditEvents).values({ id: "aud-seed", actor: "system", action: "db.seeded", target: "all", payload: JSON.stringify({ today: DEMO_TODAY }), at: now }).run();
}

type Gold = ReturnType<typeof loadScenarios>["gold"];

/**
 * Earlier resolved tickets, Gold Cases, Playbooks and their audit history (gold-cases.yaml), then Sutera Pay's Live set (gold-cases-sutera-pay.yaml,
 * world ewallet). The Live historical cases stay in YAML, so the tickets and customers tables are unchanged. Statuses follow docs/gold-cases.md section 3.
 */
function seedGold(db: BetterSQLite3Database<typeof s>, gold: Gold, liveGold?: Pick<Gold, "goldCases" | "playbooks">) {
  for (const t of gold.historicalTickets) db.insert(s.tickets).values({ id: t.id, customerId: t.customerId, status: "resolved", category: t.category, openedAt: t.opened, closedAt: t.closed }).run();

  type Header = "pending_review" | "approved" | "returned" | "withdrawn";
  const headerStatus = (versions: { version: number; status: string }[]): { status: Header; live: number | null } => {
    const live = versions.find((v) => v.status === "approved");
    if (live) return { status: "approved", live: live.version };
    if (versions.some((v) => v.status === "pending_review")) return { status: "pending_review", live: null };
    return { status: [...versions].sort((a, b) => b.version - a.version)[0].status === "returned" ? "returned" : "withdrawn", live: null };
  };
  let n = 0;
  const audit = (actor: string, action: string, target: string, at: string, payload: Record<string, unknown>) =>
    db.insert(s.auditEvents).values({ id: `aud-seed-gold-${String(++n).padStart(3, "0")}`, actor, action, target, payload: JSON.stringify(payload), at }).run();
  const history = (prefix: "gold_case" | "playbook", id: string, v: { version: number; status: string; submittedBy: string; submittedAt: string; assignedReviewer: string; decidedBy: string | null; decidedAt: string | null }, withdrawal?: { by: string; at: string }) => {
    audit(v.submittedBy, `${prefix}.submitted`, id, v.submittedAt, { version: v.version, assignedReviewer: v.assignedReviewer });
    if (v.decidedBy && v.decidedAt && v.status !== "pending_review") {
      const action = v.status === "returned" ? "returned" : "approved";
      audit(v.decidedBy, `${prefix}.${action}`, id, v.decidedAt, { version: v.version });
    }
    if (withdrawal) audit(withdrawal.by, `${prefix}.withdrawn`, id, withdrawal.at, { version: v.version });
  };

  const items = (set: Pick<Gold, "goldCases" | "playbooks">, world: "telco" | "ewallet") => {
    for (const c of set.goldCases) {
      const h = headerStatus(c.versions);
      const first = c.versions[0];
      db.insert(s.goldCases).values({ id: c.id, sourceType: c.sourceType, sourceRef: c.sourceRef, status: h.status, liveVersion: h.live, createdBy: first.submittedBy, createdAt: first.submittedAt, world }).run();
      for (const v of c.versions) {
        // A withdrawn version keeps the withdrawal (who, when, why) in its decision columns, as a live withdrawal does.
        const w = v.status === "withdrawn" ? c.withdrawal : undefined;
        db.insert(s.goldCaseVersions)
          .values({
            id: `${c.id}-v${v.version}`,
            goldCaseId: c.id,
            version: v.version,
            status: v.status,
            content: JSON.stringify({ categoryId: v.categoryId, scenarioId: v.scenarioId, title: v.title, recommendedHandling: v.recommendedHandling, appliesWhen: v.appliesWhen, exampleContent: v.exampleContent, exampleFileName: v.exampleFileName, highlights: v.highlights, reviewerNotes: v.reviewerNotes, teamScope: v.teamScope }),
            highlightedTurns: "[]",
            evidence: JSON.stringify({ qaScore: null, maxScore: null, reviewerNotes: null }),
            submittedBy: v.submittedBy,
            submittedAt: v.submittedAt,
            assignedReviewer: v.assignedReviewer,
            decidedBy: w?.by ?? v.decidedBy,
            decidedAt: w?.at ?? v.decidedAt,
            decisionNote: w?.reason ?? v.decisionNote,
          })
          .run();
        history("gold_case", c.id, v, w);
      }
    }

    for (const p of set.playbooks) {
      const h = headerStatus(p.versions);
      const first = p.versions[0];
      db.insert(s.playbooks).values({ id: p.id, status: h.status, liveVersion: h.live, createdBy: first.submittedBy, createdAt: first.submittedAt, world }).run();
      for (const v of p.versions) {
        db.insert(s.playbookVersions)
          .values({
            id: `${p.id}-v${v.version}`,
            playbookId: p.id,
            version: v.version,
            status: v.status,
            content: JSON.stringify({ categoryId: v.categoryId, scenarioId: v.scenarioId, title: v.title, goldCaseIds: v.goldCaseIds, appliesWhen: v.appliesWhen, verify: v.verify, steps: v.steps, escalateWhen: v.escalateWhen, closeWhen: v.closeWhen, notice: v.notice, teamScope: v.teamScope }),
            resolvedDifferences: JSON.stringify(v.resolvedDifferences),
            submittedBy: v.submittedBy,
            submittedAt: v.submittedAt,
            assignedReviewer: v.assignedReviewer,
            decidedBy: v.decidedBy,
            decidedAt: v.decidedAt,
            decisionNote: v.decisionNote,
          })
          .run();
        history("playbook", p.id, v);
      }
    }
  };
  items(gold, "telco");
  if (liveGold) items(liveGold, "ewallet");
}

type WaCost = ReturnType<typeof loadScenarios>["waCost"];

/** Simulated WhatsApp service messages, intervention log and LLM calls for Sep to 6 Dec (docs/reply-consolidation.md section 6). */
function seedWaHistory(db: BetterSQLite3Database<typeof s>, wa: WaCost) {
  const h = generateWaHistory(wa);
  // Hundreds of thousands of rows: prepared statements inside the caller's transaction, no query building per row.
  const raw = (db as unknown as { $client: import("better-sqlite3").Database }).$client;
  // Building an index once over the finished table is much faster than keeping nine of them up to date row by row.
  const indexes = raw.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL AND tbl_name IN ('wa_service_messages', 'reply_interventions', 'ai_usage')").all() as { name: string; sql: string }[];
  for (const i of indexes) raw.exec(`DROP INDEX ${i.name}`);
  const msg = raw.prepare("INSERT INTO wa_service_messages (id, at, month, number_id, queue, conversation_id, sender, text, avoidable_rule, charged) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  for (const m of h.messages) msg.run(m.id, m.at, m.month, m.numberId, m.queue, m.conversationId, m.sender, m.text, m.avoidableRule, m.charged ? 1 : 0);
  const iv = raw.prepare("INSERT INTO reply_interventions (id, at, chat_id, queue, number_id, actor_type, actor_id, kind, rule, originals, final_text, messages_avoided) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  for (const r of h.interventions) iv.run(r.id, r.at, r.chatId, r.queue, r.numberId, r.actorType, r.actorId, r.kind, r.rule, r.originals, r.finalText, r.messagesAvoided);
  const use = raw.prepare("INSERT INTO ai_usage (id, evaluation_id, task, provider, model, tokens_in, tokens_out, transcription_min, cost_rm, at, chat_id, tokens_cached, full_history_tokens_est, cache_hit) VALUES (?, NULL, ?, 'mock', ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)");
  for (const u of h.usage) use.run(u.id, u.task, u.model, u.tokensIn, u.tokensOut, u.costRm, u.at, u.chatId, u.tokensCached, u.fullHistoryTokensEst, u.cacheHit ? 1 : 0);
  for (const i of indexes) raw.exec(i.sql);
}
