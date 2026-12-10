# dairis

Airis inside Daisy, running on one laptop for APICTA judges. Simulated data only: every customer is fictional, and nothing connects to live Daisy, WhatsApp or ticketing.

## Start

```bash
pnpm install
cp .env.example .env
docker compose up -d     # Mailpit for Caira survey email (UI at http://localhost:8025)
pnpm db:reset            # rebuild the demo database from packages/scenarios
pnpm dev                 # web :5173 · api :4000 · simulator :4100
```

Open http://localhost:5173.

## Optional Settings

Set these in `.env`; the defaults are in `.env.example`.

| Variable | Default | Purpose |
| --- | --- | --- |
| `AIRIS_AUTO_DELAY_MS` | `800` | Pause before Airis posts its automatic reply. |
| `SIM_REPLY_MIN_SECONDS` | `5` | Shortest wait before a normal simulated customer replies, in seconds (fast customers take 0.4 times, slow customers 2 times). Decimals allowed. |
| `SIM_REPLY_MAX_SECONDS` | `10` | Longest wait before a normal simulated customer replies, in seconds. Longer messages take longer. |
| `SIM_LINE_GAP_SECONDS` | unset | Fixed pause between lines of one reply. Unset: each line takes its own typing time (1.5 to 4 s, times the pace). |
| `SMTP_HOST` / `SMTP_PORT` | `localhost` / `1025` | Mailpit SMTP, where Caira sends survey email and the simulator sends replies. An empty `SMTP_HOST` switches sending off. |
| `MAILPIT_API` | `http://localhost:8025` | Mailpit REST address the API reads survey replies from (and the simulator reads survey email from). |
| `SURVEY_FROM` | `caira-survey@kirana.demo` | Address surveys are sent from and replies come back to. |
| `SIM_SURVEY_REPLY_MS` | `8000` | How long a late survey reply (Nadia's) waits before it arrives in Mailpit. |
| `API_URL` | `http://127.0.0.1:4000` | Airis API address the simulator posts to. |

## Live Mode

Live is a second world inside the same demo: you are an agent for **Sutera Pay**, a fictional Malaysian e-wallet, and the customers are played by a real model instead of scripts (rude customers, plain questions, fee waiver requests). It is still a simulation: every customer is made up, and nothing connects to real Daisy, WhatsApp or a ticketing system. Simulator mode stays exactly as it was.

1. Put the Anthropic key in `.env`: `ANTHROPIC_API_KEY=<your key>` and `AI_PROVIDER_LIVE=anthropic`.
2. Run `pnpm live:setup`. It asks for a username and a password (typing is hidden) and saves only a hash of the password in `.env`.
3. Run `pnpm demo`.
4. On the sign-in page choose **Live Production**, then enter the username and password and press **Sign In**. Set yourself Available and the customers start to arrive.

Without a key, Live still works: the Mock provider plays the customers from fixed lines and the header pill reads "AI Customers · Mock, No Model Key". New customers stop for the day at `LIVE_MAX_CUSTOMERS` (default 12) or when the day's Live AI cost reaches `LIVE_DAILY_BUDGET_RM` (default RM 10); the inbox then says so. The password is never written to the repository, the logs or the audit trail. Rotate the key after the demo.

**Real-model check (by hand, never in the gate).** With `ANTHROPIC_API_KEY` set in the environment, run `pnpm live:smoke`. It starts its own API on port 4060 with a temporary database, plays three Live chats through the HTTP API with the real model, and writes `out/live-smoke/report.md`. It costs a few sen (RM 0.05 is a fair estimate) and stops at RM 3. Without a key it prints one line and exits 2. See docs/live-ewallet.md, "Real-Model Check".

## Real Model And Free-Text Mode (Optional)

The scripted run uses the **Mock provider**: no key, no network, identical every time, and it works with Wi-Fi off. Keep it that way for the main demo. Turn on a real model only to show free-text mode, where the judge types any reply and the model plays the customer.

To use Claude on the demo laptop, put this in `.env` (never commit it), then restart `pnpm dev`:

```
AI_PROVIDER=anthropic
ANTHROPIC_API_KEY=<your key>
FREE_TEXT_MODE=true
```

| Variable | Default | Purpose |
| --- | --- | --- |
| `AI_PROVIDER` | `mock` | `mock`, `anthropic` or `openai`. A real provider with no key falls back to mock; `GET /v1/meta` then shows `aiProviderReady: false` and a note. |
| `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` | empty | Stay in `.env` and the API process. Never logged, never sent to the browser or the simulator. |
| `ANTHROPIC_MODEL` / `ANTHROPIC_REFERENCE_MODEL` | `claude-haiku-5-5` / `claude-sonnet-5-5` | Main model, and the stronger model a low-confidence answer escalates to. |
| `OPENAI_MODEL` / `OPENAI_REFERENCE_MODEL` | `gpt-4o-mini` / `gpt-4o` | Same for OpenAI. |
| `ANTHROPIC_BASE_URL` / `OPENAI_BASE_URL` | the vendors' URLs | Override for tests or a proxy. |
| `AI_TIMEOUT_MS` | `20000` | Per-request timeout. A timeout or an invalid answer is low confidence, so the task escalates, then goes to human review. |
| `FREE_TEXT_MODE` | `false` | `true`: typed replies are checked as written, and the simulator asks the API for the customer's words (`POST /v1/simulator/customer-turn`). |
| `SIMULATOR_KEY` | unset | The chat simulator's private key (at least 32 characters), sent as `x-simulator-key`. Leave it unset: the API writes a random one to `data/simulator.key` on first start and the simulator reads it. Never in the web app, a response or a log. |
| `USD_TO_MYR` | `4.40` | Cost meter rate. **This is an assumption, not a quote**: change it to the rate you want to show. |

Cost: each call is metered from the tokens the provider reports, at USD per million tokens (Claude Haiku 5.5 $0.10 in / $0.50 out, Claude Sonnet 5.5 $2 in / $10 out; GPT-4o mini $0.15 / $0.60 and GPT-4o $2.50 / $10 are list prices to re-check), times `USD_TO_MYR`. Every call writes `ai_usage` and `audit_events`, so Quality and ROI spend rises with real calls. A model named in `.env` that is not in the table is priced at $2 / $10 per million.

Free text also works on the Mock provider: it blocks unconfirmed promises and unprofessional language (insults, blame, dismissive replies, slang) and offers a generic professional rewrite, and the customer says the scripted line.

## Where Things Are

| Path | What |
| --- | --- |
| `docs/BUILD_PLAN.md` | The build plan, phase status and acceptance tests |
| `docs/reference/` | The four canvas mock-up screens the web app must match |
| `CLAUDE.md` | Rules for Claude Code in this repo |
| `packages/scenarios/data/` | Chat, survey, quality and metrics scripts (YAML) |
| `packages/contracts/` | API requests, responses and events (zod) |
| `packages/db/` | Schema, seed and reset |
| `packages/mail/` | SMTP sender and the Mailpit REST client shared by the API and the simulator |
| `tests/support/fake-mailpit.ts` | A fake Mailpit (SMTP plus REST) for tests; no Docker needed |
| `tools/extract-scenarios.mjs` | Rebuilds the scenario YAML from the reference screens after a canvas change |
| `apps/api`, `apps/web`, `apps/simulator` | The three processes |

## Gold Cases

Gold Cases are approved examples of good handling; Playbooks are short checklists built from them. A second authorised person approves each one before Agent Assist shows it. The full design is in `docs/gold-cases.md`. Simulated data only.

- **Who.** Use the person chip in the header and choose Switch Demo User: Chiew (Agent, submits), Aisyah R. (QA Reviewer) and Rina K. (Team Lead) review. Submissions go to the first other reviewer, so nobody approves their own.
- **Where.** Gold Cases in the top bar has Library, Review Queue and Playbooks. Nominate from Quality and ROI (Post-Call Voice Evaluation), from a Workbench chat closed as Resolved, or write an example (type it, or upload one `.txt` or `.md` file up to 50 KB) under New Submission.
- **Rules you will see.** A QA score is evidence only and never publishes anything. Airis scans for customer identifiers and refuses the submission. Withdrawing a Gold Case removes it from Agent Assist at once and suspends any playbook that cites it. Approving a playbook never authorises automation.
- **In the Workbench.** The Agent Brief is first in the Airis column (Now, So Far, Next, a recommended Knowledge Article and a recommended Playbook, with the Handover Summary and View Full Timeline inside it); Case Check comes right below. Open Playbook shows numbered steps that Daisy ticks itself from the conversation and system records, and the Gold Case behind them. Open Article and View Gold Case also open inside the Airis column; real cases and worked examples are labelled differently. Back to Agent Brief keeps the conversation and any unsent draft.
- **Check it.** `tests/e2e/07-gold-cases.spec.ts` walks the demo (section 9 of the design) on its own stack; the backup video runbook ends with the same walk.

## Moods, Inbox Filters and Reminders

The customer's mood shows as a 64 px animated face in the chat header (the DAISY sentiment animations, bundled with the app, so they work with Wi-Fi off). The design is in `docs/inbox-reminders-moods.md`. Simulated data only.

- **Inbox.** Under search, All, Waiting on Agent and Waiting on Customer filter every section except Ended Chats. A chat waiting on you shows `Waiting on you` with a timer; past the alert time it gets an amber pill, and a bold amber one at twice that (it blinks only when Blinking Alerts is on).
- **Settings.** Open Settings (gear) and choose Chat Timing Settings. The reminders, their timing, the agent wait alert and demo speed are administrator settings. Reminders are on by default; `CHAT_REMINDERS=off` starts them off (the test stacks use it).
- **Quiet-customer walk.**
  1. Open Priya and choose the ⋮ menu, Customer Goes Quiet (Demo). It is shown in Simulator mode only.
  2. Press Use Suggested Reply. The inbox row reads Waiting on customer.
  3. With the defaults and demo speed on, `Reminder 1 of 2` appears after 30 s, then `Reminder 2 of 2 · Closes in 0:20` 30 s later.
  4. Airis closes the chat as No Response ("Chat Closed · No Response"); it moves to Ended Chats and its slot is free for the next waiting chat.
  5. Customer Replies Again (Demo) lets the customer talk again.
- **Check it.** `tests/e2e/08-inbox-moods.spec.ts` runs on its own stack; the backup video runbook includes the quiet-customer walk.

## Waiting for Agent / Waiting for Customer

Airis works out whose turn it is from the last message. The agent can override it with the one **Waiting for Agent / Waiting for Customer** toggle button in the composer, left of Send (one click switches to the other side). Use Customer when the customer said they will come back, and Agent when you owe them a reply. The switch stops the wait timer or the reminders, moves the chat to the right part of the inbox, and lasts until the next customer or agent message (Airis messages do not end it). Choosing the side the last message already gives puts the chat back to automatic. The API stores it in the chat state (`POST /v1/chats/{id}/waiting`, audited as `chat.waiting_set`). Design: `docs/waiting-switch.md`. Spec: `tests/e2e/14-waiting-switch.spec.ts`.

## Message Sent and the Send Pause

After a reply is delivered to the customer, the chat shows a green **Message Sent** pill with `Focus on your other chats. Send unlocks in 0:24, or as soon as the customer replies.` Send (and Use Suggested Reply) stay off for 30 seconds, or until the customer writes back, whichever comes first. The reply box stays editable. A reply that is only held, warned or blocked starts no pause; a held reply starts it when it goes out. The API works it out from the messages (`sendPausedUntil` on the chat) and answers a send during the pause with 409 `send_paused`, writing nothing. Change the length in Settings, Chat Timing, **Pause Send After a Reply (Sec)** (0 to 120 seconds, 0 turns it off). `SEND_PAUSE=off` makes the default 0 (the unit tests and test stacks use it); leave it unset for the demo. Design: `docs/send-pause.md`. Specs: `apps/api/src/send-pause.test.ts`, `tests/e2e/15-send-pause.spec.ts`.

### No Next Step and the Audit Trail

When the chat's current step has a `nextStep` (Mei Ling and Jason, step 2), Airis checks, by rules only and at no AI cost, that a reply says what happens next. A reply that does not is not sent: an amber **No Next Step** panel offers **Find Verified Details** (simulated case data, audited), **Add to Reply** and **Send Anyway** (audited as `chat.next_step_overridden`). The check runs before the model check, so a stopped draft costs no model call. Turn it off in `PUT /v1/settings` (`nextStepCheck`); `NEXT_STEP_CHECK=off` makes the default false (the unit tests and the older test stacks use it). The presenter menu item **Agent Types an Incomplete Reply (Demo)** fills the incomplete draft. The **Audit Trail** button in the chat header opens the Airis decisions on that chat, read from `audit_events` (`GET /v1/chats/{id}/audit`, labels in `packages/scenarios/data/audit-trail.yaml`). Design: `docs/next-step-audit-trail.md`. Specs: `apps/api/src/next-step.test.ts`, `apps/api/src/audit-trail.test.ts`, `tests/e2e/16-next-step-audit.spec.ts`.

## Email and Live Chat

Every chat records the channel it arrived on (`chats.channel`: WhatsApp, Live Chat or Email), and the inbox row shows it. The simulator plays all three: the WhatsApp webhook (`POST /v1/channels/whatsapp/webhook`), the Live Chat widget (`POST /v1/channels/live-chat/webhook`, matched by the pre-chat form's phone) and the mail gateway (`POST /v1/channels/email/inbound`, matched by the customer's email address). All three share one receive path: duplicates are ignored, the chat is assigned, Airis counts the message and `webhook.message_received` is audited with the channel as actor (`channel:live_chat`, `channel:email`). Nothing connects to a real channel.

- **What each channel does.** One API function, `channelRules(channel)` in `apps/api/src/chats/channels.ts`, decides it; nothing else checks a channel name. WhatsApp and Live Chat take a chat slot and get the Pulse Check, the send pause, reply hold and merge, burst detection, reminders and the No Response auto-close; only WhatsApp records WhatsApp Cost rows. Email takes no slot: it goes straight to the lightest available agent's Active Chats even when every slot is full, is never queued for a slot or kept warm, and has none of the pacing rules above.
- **Customer burst.** Three or more customer messages within 30 seconds, with no reply after the first, show on the chat (`ChatSummary.burst`): "The customer sent 4 messages in 20 seconds. Read them all, then answer in one reply." It clears when the agent or Airis replies. WhatsApp and Live Chat only. The thresholds, the wording and the channel labels are in `packages/scenarios/data/channels.yaml`.
- **Who is next.** While Send is paused, `ChatDetail.sendPauseNext` names the other assigned chat that has waited longest on the agent (masked name, channel, waiting since).
- **In the scripted run.** Priya, the fourth customer, writes on Live Chat; Nadia, Mei Ling and Jason stay on WhatsApp. The demo email (Arjun Menon asks for an itemised November bill) never arrives on its own: the presenter control **Customer Sends an Email (Demo)** calls `POST /v1/simulator/email` (Simulator mode only, 403 in Live Production, audited as `simulator.email_requested`), and the simulator sends it to the Email inbound route. It plays to Resolved in two steps. Reset the demo to send it again.
- **Check it.** `apps/api/src/channels.test.ts` and the Phase 4 exit check (`apps/api/src/phase4-exit.test.ts`). Design: `docs/agent-activity.md` sections 6 and 7.

## WhatsApp Reply Consolidation

Agents' replies to a WhatsApp customer are held for a few seconds and merged, so the customer gets one message instead of several. The design is in `docs/reply-consolidation.md`. Simulated data only: the business numbers use the 000 block and the invoices are fictional.

- **Switch it on.** `REPLY_CONSOLIDATION=off` starts every queue off (the test stacks for specs 01 to 08 use it). Otherwise it is on for all three queues; Settings has the switches.
- **Demo walk.**
  1. Open Nadia. Type "Hi Nadia!" and press Send. The notice "Greeting Only" appears; choose Add the Answer.
  2. Send "Let me check the price for you." It is held and shown as `Held · Merges With Your Answer · Sends Alone in 0:44`.
  3. Press Send as One Reply on Airis's suggested reply. The answer replaces the waiting note and the chat shows `Held · Sends in 0:09` with Send Now and Edit. It goes out as one message tagged "2 Replies Sent as 1".
  4. Send a link. It goes out at once as `Sent Separately · Link`.
  5. Press Send three times on the same draft. The Send button locks for the debounce time, and the LLM Call Log shows one context analysis for the customer message and no extra checks.
  6. Open Quality and ROI, then WhatsApp Cost: the locked baseline (with its hash), the pilot saving, today's rows marked Live at the top of the Intervention Log, the reconciliation with its explained variance, and the CSV exports.
  7. In Settings, Reply Consolidation, switch Greeting-Only Mode to Block. A greeting-only reply is now refused.
- **Check it.** `tests/e2e/09-reply-consolidation.spec.ts` runs on its own stack (ports 4024, 4124 and 5187) and writes nine screenshots to `<E2E_OUT_DIR>/whatsapp/`. The backup video runbook shows the WhatsApp Cost tab and the Reply Consolidation settings (its stack starts with consolidation off, so the live chat walk is in spec 09).

## Pacing Exceptions, Response Validation and Message Optimization

These three checks run, in this order, on every `POST /v1/chats/{id}/messages`. The design is `docs/behavioral-intelligence.md`, sections 5.3, 5.5, 5.6 and 5.7. Words, phrase lists and labels are in `packages/scenarios/data/validation.yaml`. Simulated data only, and the Mock provider needs no network.

- **Send pause exceptions (5.3).** With **Essential Bypass** on, a reply with a payment, legal, link or document exception goes out during the pause (audited as `chat.send_pause_exception`). Any other reply gets 409 `send_paused`, which lists `overrideReasons`: Correction, Urgent Safety, Customer Requested and Essential Information. Sending again with `pauseOverride: {reason, note}` goes out when overrides are allowed (audited as `chat.send_pause_override`). Live Chat uses its own pause length when `liveChatPauseSec` is set. These settings are in `GET` and `PUT /v1/settings/pacing`.
- **Burst guard (5.5).** While the customer is still sending messages, `ChatSummary.burst.settlesAt` says when they will have finished. The first send in a burst gets 409 `burst_settling` with the wording from YAML (audited as `chat.burst_guard_warned`). The next send goes out. Sending with `ignoreBurst: true` goes out at once and is audited as `chat.burst_guard_overridden`. Not on Email, and not when Burst Guard is off.
- **Response validation (5.6).** Nine criteria: relevance, completeness, accuracy, redundancy, professionalism, compliance, unauthorized commitment, survey solicitation and resolution contribution.
  - Rules check every criterion, at no AI cost. With a real provider, the model check adds its own column, and a flag from either side counts.
  - The Mock provider marks the criteria that only the model can judge as `not_assessed`. If the model check fails, the rules still decide.
  - Each criterion's action is block, warn, guide or off, set in `GET` and `PUT /v1/settings/validation`.
  - A block never sends. A warn sends only with `acknowledgeWarnings: true` (audited as `chat.validation_acknowledged`). A guide sends and shows the note.
  - The response carries `validation`. `POST /v1/chats/{id}/messages/check` returns the same validation without sending.
  - Each check writes `chat.response_validated` with the outcome, action and source of each criterion, the rule version, provider, model and prompt version. Evidence is capped at 80 characters, with NRIC and phone numbers redacted. The full draft is never stored, only its length.
- **Message optimization (5.7).** `REPLY_CONSOLIDATION_MODE` sets the mode. By default it is **recommend**: nothing is held.
  - A greeting-only reply, a waiting note, a short fragment or a quick follow-up returns `optimization` advice and is not sent.
  - Send again with `advice: {adviceId, choice}`: `recommended` sends Airis's version, `original` sends the draft as written, and `combined` sends what is in the reply box.
  - Airis never recommends a version that drops a figure, date, condition or commitment from the draft.
  - WhatsApp chats log the advice and the decision in `reply_interventions`, linked by `advice_id`, and audit them as `chat.optimization_advised` and `chat.optimization_decided`.
  - WhatsApp Cost shows `savings`: confirmed (the advice was taken) kept apart from estimated (an avoidable message went out). Savings are priced at the rates in `GET` and `PUT /v1/settings/whatsapp-rates`.
  - `REPLY_CONSOLIDATION_MODE=hold` keeps the original hold and merge. The WhatsApp e2e stack sets it.
- **Who may change it.** Both settings routes need `settings.manage` (403 otherwise). Each real change writes `settings.updated`.
- **Check it.** `apps/api/src/pacing-exceptions.test.ts`, `apps/api/src/response-validation.test.ts`, `apps/api/src/airis/validation.test.ts` and `apps/api/src/optimization.test.ts`.

## Articulator AI: Writing for the Customer

Airis coaches how the agent writes, matched to how the customer reads, and learns from the next reply. The design is in `docs/articulator.md`. The words, word lists and demo lines are in `packages/scenarios/data/articulator.yaml`; the Mock provider needs no network. Simulated data only.

- **Demo walk.**
  1. Open Mei Ling. The "How Mei Ling Reads" card is at the top of the Airis column. Press Use Suggested Reply and let her answer.
  2. Choose the ⋮ menu, Agent Types a Technical Reply (Demo). It is shown in Simulator mode only. The Articulator AI strip reads "Hard to Follow for Mei Ling" and underlines the hard words.
  3. Try the chips (Simpler, Warmer, Shorter, Bahasa Malaysia), then Use This Version: the reply box fills and the strip turns Easy.
  4. Use the demo control again, choose Keep Mine and Send. Mei Ling asks "Sorry, what is an ONT?". The reply shows Not Understood, the card shows Lowered, and Airis Hint offers Explain Simply.
  5. Press Explain Simply, then Send. The bubble reads "Adjusted by Articulator AI" and, after her next line, Understood.
  6. Open Quality and ROI: the Articulator AI card shows today's six counts.
- **Check it.** `tests/e2e/13-articulator.spec.ts` runs on its own stack (ports 4025, 4125 and 5188) and writes nine screenshots to `<E2E_OUT_DIR>/articulator/`.

### Articulate: Rewrite a Reply on Demand

The **Articulate** button sits beside Send in both Simulator and Live mode. It rewrites the reply in English, Bahasa Malaysia or Mandarin, in an Empathetic, Supportive or Assertive tone, at a Non-Technical, Everyday or Technical level. Airis picks the first choices from the customer's language, mood and reading level. The design is in `docs/articulate-button.md`; the tone lines, translations and phrase book are in `packages/scenarios/data/articulate.yaml`.

- **Offline (Mock provider).** Every demo line is translated by the phrase book, with no network. Any other text gets the note "Offline mode translates the demo lines only. Turn on the AI model to translate any message."
- **With a model key.** The chat's own provider writes the rewrite (`AI_PROVIDER` for Simulator chats, `AI_PROVIDER_LIVE` for Live chats). It is metered, cached and audited like every AI task.
- **Demo walk.** Open Mei Ling, choose the ⋮ menu, Agent Types a Technical Reply (Demo), then Articulate. Pick Mandarin and Non-Technical, then Use This Version and Send. The bubble reads "Adjusted by Articulator AI".
- **Check it.** `tests/e2e/18-articulate.spec.ts` runs on its own stack with Live switched on (ports 4031, 4131 and 5194) and writes eight screenshots to `<E2E_OUT_DIR>/articulate/`.

## Agent Activity

Airis records which chat is on screen and when the agent works on it, and shows the effort per interaction in Agent Monitoring. Focus is what was on screen; active handling is what was done. Airis flags a chat (Watch or Help) only when two or more signals agree, and never on focus time alone. The design is in `docs/agent-activity.md`. The thresholds, signal labels, causes, nudges and feed lines are in `packages/scenarios/data/agent-activity.yaml`. Simulated data only.

- **API.** `POST /v1/activity/signals` takes a batch of focus signals (chat selected, input, compose, app hidden, heartbeat) with no message text; one `activity.signals_recorded` audit row per batch holds counts only. `GET /v1/monitoring/overview` and `GET /v1/monitoring/chats/{id}` give the team view to a Team Lead (`monitoring.view_team`) and the agent's own chats to anyone else. `GET /v1/monitoring/report.csv` downloads the report (audited as `monitoring.report_downloaded`). Struggle level changes are audited as `airis.struggle_changed` and shown on the chat as `ChatDetail.struggle`.
- **Settings.** `GET` and `PUT /v1/settings/activity`: `trackingEnabled` (off drops every signal and hides the struggle view) and `agentNudges` (off keeps the Team Lead note but hides the agent's nudge). Each change is audited as `settings.updated`.
- **Today.** Figures for "today" count from local midnight on the API server.
- **Check it.** `apps/api/src/agent-activity.test.ts` and `apps/api/src/activity/*.test.ts`.

## Agent Monitoring

**Agent Monitoring** (header pill, also in Live) shows how much effort each interaction takes to resolve and who may need help. The design is in `docs/agent-activity.md`. Simulated data only.

- **What the browser sends.** The Workbench (and a Team Lead's Look In) reports focus signals only: which chat is on screen, whether the tab is visible and focused, that typing or clicking happened (at most one per 5 s), when a draft starts or empties, and a heartbeat every 20 s. Batches go to `POST /v1/activity/signals` every 5 s and on page hide. No typed text, keys or positions are ever sent, and nothing is sent while Track Agent Focus is off. The collector is in `apps/web/src/activity/`; the API decides the sessions.
- **The screen.** KPI row, Agents, Interactions with the Effort to Resolution bar (handling above, waiting below), Effort by Channel and Recent Activity. Open an interaction for its focus timeline, effort breakdown and struggle signals; a Team Lead also gets **Look In**, a read-only transcript. **Download Report (CSV)** saves the same figures. An agent sees only their own figures ("Your Activity"). The caveat stays on screen: focus is what was on screen, not a performance score.
- **Airis help.** A chat is flagged Watch (pastel amber) or Needs Help (bold, blinks only when Blinking Alerts is on) only when two or more signals agree. With **Airis Help Nudges for Agents** on, the agent sees an **Airis Can Help** card that opens the Agent Brief.
- **Settings.** Open Settings and find the Agent Activity card: **Track Agent Focus** and **Airis Help Nudges for Agents** (`GET`/`PUT /v1/settings/activity`).
- **Inbox extras.** Every row names its channel; a burst of customer messages shows "4 messages in 20 s" on the row and a banner above the reply box. The send pause line names the customer who has waited longest, with a ticking timer; click the name to open that chat.

## Behavioural Intelligence in the Web App (Wave 2)

What the agent and the Team Lead see of `docs/behavioral-intelligence.md`. The API decides everything; the web only shows what it says. Every screen also handles loading, errors and "Not available yet" (404, 501 or 503).

- **Who the chat waits for.** The composer toggle left of Send keeps its one-click Agent/Customer switch; the arrow beside it opens a menu with four parties: Agent, Customer, **Internal Team** and **External Party** (the last two take an optional note, such as "Billing team" or "Courier", 80 characters). The caption under the reply box says where it came from: "Set by you at 9:32 am", "Detected by Airis · Billing team", or nothing for the last-message rule. Inbox rows show the party's arrow (orange for internal, pink for external, as in Agent Monitoring), and a dependency names who and how long. `POST /v1/chats/{id}/waiting` with `{ waitingOn, note }`.
- **Sending during the cooldown.** While Send is paused, **Send During Cooldown** asks the API. Essential content goes at once; otherwise the 409 `send_paused` lists reasons, and the agent picks one, adds an optional note and presses **Send Now** (`pauseOverride`). With overrides off, only the pause line shows.
- **Burst guard.** A 409 `burst_settling` shows "The customer is still explaining" with a countdown and **Send Anyway** (`ignoreBurst`). It goes when the burst settles.
- **Response validation.** After a send or a rewrite check, one row per flagged criterion: action (Guidance, Warning, Hard Stop; pastel, the hard stop bolder, never brand red), reason, evidence and source (Rule Check or Model Check). Criteria nobody could assess sit under **Not Assessed**, never as a pass. Warning offers **Send Anyway** (`acknowledgeWarnings`); Hard Stop offers **Use Rewrite**. A clean pass reads "Checked by Airis · 9 Criteria". Typing never runs the check (it costs a model call).
- **Message optimization.** In Recommend mode a send may come back as advice: the draft, Airis's one reply ("Airis Wording · Needs Your Approval" when it adds words), what it kept from the draft, and on WhatsApp the estimated saving. **Keep Writing** (the next send counts as combined), **Send Recommended** or **Send as Written** (`advice`).
- **Airis Can Help.** When struggle rises, the Airis column offers the Gold Case (relevance, reasons, version), the playbook steps as a checklist, and the article, with why. Opening, ticking a step and dismissing are recorded once each (`POST /v1/chats/{id}/assist/feedback`).
- **Settings.** Four new cards: **Conversation Pacing**, **Response Validation** (Off, Guidance, Warning or Hard Stop per criterion), **Message Optimization** (Recommend or Automatic Hold) and **WhatsApp Rates**. Each takes a `readOnly` prop for people without Manage Settings.
- **Figures.** WhatsApp Cost shows **Savings from Airis Advice**: confirmed avoidance and estimated opportunity side by side, never added. Agent Monitoring shows **Cooldown Effectiveness**: cooldowns, how many were used for other chats, other customers served, their wait at the start and end, overrides and essential bypasses.
- **Check it.** The view helpers have unit tests beside them (`apps/web/src/screens/**/{pendingView,sendFlow,assistView,intelligenceView,pacingView,savingsView}.test.ts`).

## Pending Party, Cooldown, Proactive Help and Gold Case Relevance

API side of `docs/behavioral-intelligence.md` 5.3, 5.4, 5.8 and 5.9. Simulated data only; every figure is worked out from messages, focus signals and audit rows when asked.

- **Pending party (5.4).** A chat waits on the agent, the customer, an internal team or an external party. `POST /v1/chats/{id}/waiting` takes `{ waitingOn, note? }`; the note (at most 80 characters) is only for internal and external, else 400. Without a note the default from `packages/scenarios/data/pending-party.yaml` is used. When a delivered agent reply holds a phrase from that file ("check with our billing team", "the courier will"), Airis sets the switch itself from that reply's time (audited `chat.pending_party_detected { party, phrase, note, messageId }`). The summary shows `waitingSource` (rule, agent or airis) and `waitingNote`. Internal and external waits get no reminders, are never auto-closed, and are rated ok, overdue and critical with the pacing setting `dependencyAlertMin`; the next customer or agent message ends them. Waiting for Agent set by hand stays the agent's wait.
- **Effort.** Customer waiting splits into Waiting on Agent, Internal Dependency and External Dependency (they add up), in the overview, the interaction detail and the CSV report.
- **Cooldown effectiveness (5.3).** `AgentActivity.pacing` and `MonitoringOverview.pacing`: today's send pauses, how many the agent used to open another chat or to answer another waiting customer, overrides and essential bypasses (read from `chat.send_pause_override` and `chat.send_pause_exception`), and the other customers' longest wait when each pause began and ended.
- **Struggle rules v2 (5.8).** Excessive focus for the case type (median of 3 or more ended chats of the same Gold Case category, else the baseline in `agent-activity.yaml`), unresolved customer questions, possible knowledge gap (Response Validation accuracy or completeness flags, or Articulate rewrites) and rising frustration (the mood history the engine keeps). The wave 1 rules are unchanged.
- **Proactive help (5.8).** When the level rises to help, or to watch with a knowledge gap or unresolved questions, Airis offers the most relevant current Gold Case, the approved playbook and its steps, and the article, once per rise (`airis.assist_offered`; the audit id is the `offerId`). It shows as `ChatDetail.assist` while the level stays raised. `POST /v1/chats/{id}/assist/feedback { offerId, action: opened | used | dismissed }` is audited `airis.assist_feedback`; 409 when the offer is no longer current. Monitoring counts offers and feedback per agent (`assist`).
- **Gold Case relevance (5.9).** Each approved version must be reviewed by its approval date plus `reviewAfterDays` (180, `gold-cases.yaml`). Past that date the case is Review Due (`reviewBy`, `reviewDue` in the library) and is never recommended: not in the Agent Brief, the playbook's references, the Gold Case view or proactive help. A playbook whose cited cases are all past review is outdated too and is not recommended. Relevance (score, reasons, current, reviewBy, version) weighs the classified scenario, the customer's words, the category and the channel (weights in `gold-cases.yaml`); the Agent Brief names the top case as `brief.goldCase`.
- **Check it.** `apps/api/src/pending-party.test.ts`, `proactive-assist.test.ts`, `gold-relevance.test.ts`, `activity/pacing.test.ts`, `activity/effort.test.ts`, `activity/struggle.test.ts`, `packages/scenarios/src/pendingParty.test.ts`.

## Demo Control Center

**Demo Control Center** (`/demo`, header pill) runs the four demonstration sets for the judges. It is shown only in Simulator mode and only to people with `demo.control` (Chiew and Rina); every route answers 403 to a Live session and to anyone without the permission. Simulated data only. The design, and where it differs from the brief, is in `docs/behavioral-intelligence.md` section 8.

- **Sets.** Scenario A · Email (Mei Ling, Priya and Arjun, all by email), Scenario B · Live Chat (four customers on Live Chat), Scenario C · WhatsApp (Nadia, Mei Ling and Jason on WhatsApp, Priya on Live Chat) and Scenario D · Complex Issue (Mei Ling alone on WhatsApp). The sets, their steps, the event categories and the event wording are in `packages/scenarios/data/demo-sets.yaml`; a scenario's `greetingByChannel` makes an email greeting read like an email.
- **Start Set and Reset.** `POST /v1/demo/run` resets the Simulator world to the `pnpm db:reset` start state and records the run: it removes every Simulator chat (messages, inquiries, interventions, incidents) and the Simulator focus signals, puts tickets, contacts, surveys, evaluations and reviews back to the seeded rows, and sets every agent Offline. It keeps customers, settings, Gold Cases, Playbooks and every Live row, and never deletes from `audit_events`, `ai_usage`, `wa_service_messages` or `reply_interventions`. Each run gives the chats fresh ids (C-1102, then C-1202), so an earlier run's audit and AI rows never attach to the new chats. Audited `demo.reset` (counts and seconds) and `demo.run_started`. The simulator hears `demo.run_started`, forgets the earlier run and plays the set when the presenter goes Available.
- **Demo walk.**
  1. Sign in to Simulator mode as Chiew and open Demo Control Center.
  2. Pick a set and press **Start Set**. Press **Open Agent Workbench**: it opens in a new window with the same sign-in.
  3. In the Workbench, go Available. The set's customers arrive one by one on their channels.
  4. In the Demo Control Center, pick a chat. The Customer View shows what the customer sees; type in the box to write as the customer (`POST /v1/demo/customer-message`, through the chat's own channel route). The state panel shows focus, cooldown, pending party, burst, struggle and the assist offer; the event stream shows every audit row and AI call since the run started, with category filters, correlation ids and latency.
  5. Press **Reset** to play the same set again from the start.
- **Also.** The Workbench ⋮ menu has **Customer Sends an Email (Demo)**. API Execution Status reads `GET /v1/observability/api`, and a correlation id opens its trace (`GET /v1/observability/trace/{id}`). The Effort to Resolution panel comes with the chat view (`GET /v1/demo/chats/{id}`), so a presenter sees it for every Simulator chat, queued ones included, while an agent's own Agent Monitoring still shows only their chats.
- **Check it.** `apps/api/src/demo-control.test.ts` (routes, reset, event stream, customer messages, simulator playback), `packages/scenarios/src/demoSets.test.ts` and `apps/web/src/screens/demo/demoView.test.ts`.

## Workbench Design Notes (Option 1, Enterprise Split)

- Surfaces: midnight indigo `#1C1748` for the global header and chat inbox (`#28225E` section rows and hover), violet `#5D3FD3` for the selected chat and nav item, lavender-grey `#F4F3F9` for the conversation, muted lavender `#ECE9F8` for the Airis column. Tokens are in `apps/web/src/brand/tokens.css`.
- The header shows the white Daisy logo only (33 px). The one Airis logo is the coloured one at the top of the Airis column.
- The conversation is the widest column; its header and composer stay in view while the transcript scrolls.
- Blocked drafts: Use Rewrite puts the rewrite in the composer and calls `POST /v1/chats/:id/messages/check`; Send is its own click and the server checks again. The state machine is `screens/workbench/draft.ts` (pure, tested).
- Raw API output is hidden on the Workbench unless Settings has Show API Activity on. Survey and Quality keep the API bar.
- The Option 1 e2e spec starts its own API, simulator and web processes on ports 4021, 4121 and 5184 with its own database, so it starts from a clean Nadia.

### Contrast (WCAG AA)

Normal text needs 4.5:1, large bold text and focus rings 3:1.

| Pair | Foreground | Background | Ratio | Needs | Result |
|---|---|---|---|---|---|
| Header: white text on chrome | #FFFFFF | #1C1748 | 16.59 | 4.5 | Pass |
| Header: nav pill idle text on chrome | #E4E0FA | #1C1748 | 12.91 | 4.5 | Pass |
| Header: selected nav white on violet | #FFFFFF | #5D3FD3 | 6.74 | 4.5 | Pass |
| Header: Simulated Data chip text on chrome tint | #E4E0FA | #2D2766 | 10.25 | 4.5 | Pass |
| Header: Available status text on chrome (ok pastel pill) | #1B5E3B | #E3F4EA | 6.79 | 4.5 | Pass |
| Header: agent chip text on chrome | #FFFFFF | #1C1748 | 16.59 | 4.5 | Pass |
| Inbox: name (bold) white on chrome | #FFFFFF | #1C1748 | 16.59 | 4.5 | Pass |
| Inbox: timestamp on chrome | #C9C4EC | #1C1748 | 9.95 | 4.5 | Pass |
| Inbox: latest message on chrome | #D9D5F2 | #1C1748 | 11.66 | 4.5 | Pass |
| Inbox: section label on section row | #FFFFFF | #28225E | 14.18 | 4.5 | Pass |
| Inbox: section count on section row | #D9D5F2 | #28225E | 9.96 | 4.5 | Pass |
| Inbox: hover row secondary text | #D9D5F2 | #28225E | 9.96 | 4.5 | Pass |
| Inbox: selected name white on violet | #FFFFFF | #5D3FD3 | 6.74 | 4.5 | Pass |
| Inbox: selected time/last message on violet | #F2F0FF | #5D3FD3 | 5.99 | 4.5 | Pass |
| Inbox: unread badge text on white-ish badge | #3B2A99 | #FFFFFF | 10.62 | 4.5 | Pass |
| Inbox: channel pill (neutral) on chrome tint | #E4E0FA | #352F78 | 8.93 | 4.5 | Pass |
| Inbox: empty-state text on chrome | #C9C4EC | #1C1748 | 9.95 | 4.5 | Pass |
| Inbox: search placeholder on chrome field | #C9C4EC | #28225E | 8.50 | 4.5 | Pass |
| Inbox: search text on chrome field | #FFFFFF | #28225E | 14.18 | 4.5 | Pass |
| Conversation: ink on surface | #58595B | #F4F3F9 | 6.36 | 4.5 | Pass |
| Conversation: muted on surface | #5F6063 | #F4F3F9 | 5.70 | 4.5 | Pass |
| Conversation: ink on white card | #58595B | #FFFFFF | 7.01 | 4.5 | Pass |
| Conversation: customer bubble ink on white | #58595B | #FFFFFF | 7.01 | 4.5 | Pass |
| Conversation: agent bubble white on violet | #FFFFFF | #5D3FD3 | 6.74 | 4.5 | Pass |
| Conversation: agent label on surface | #4A31B0 | #F4F3F9 | 8.07 | 4.5 | Pass |
| Conversation: Airis card ink on lavender card | #58595B | #E9E5FA | 5.69 | 4.5 | Pass |
| Conversation: Airis label on lavender card | #4A31B0 | #E9E5FA | 7.23 | 4.5 | Pass |
| Conversation: header muted on white | #5F6063 | #FFFFFF | 6.29 | 4.5 | Pass |
| Pill ok | #1B5E3B | #E3F4EA | 6.79 | 4.5 | Pass |
| Pill watch | #7A4B00 | #FFF1CC | 6.60 | 4.5 | Pass |
| Pill alert | #9B1C1C | #FDE4E1 | 6.74 | 4.5 | Pass |
| Pill critical (Message Blocked) | #FFFFFF | #D13417 | 4.98 | 4.5 | Pass |
| Pill info | #4A31B0 | #F2F0FB | 7.90 | 4.5 | Pass |
| Pill neutral | #4A4B4D | #ECECEE | 7.40 | 4.5 | Pass |
| Blocked alert text on alert tint | #9B1C1C | #FEF1EF | 7.39 | 4.5 | Pass |
| Composer text ink on white | #58595B | #FFFFFF | 7.01 | 4.5 | Pass |
| Send disabled label on disabled fill | #55565A | #E6E5EC | 5.86 | 4.5 | Pass |
| Primary button white on violet | #FFFFFF | #5D3FD3 | 6.74 | 4.5 | Pass |
| Airis col: ink on lavender | #58595B | #ECE9F8 | 5.87 | 4.5 | Pass |
| Airis col: muted on lavender | #55565A | #ECE9F8 | 6.14 | 4.5 | Pass |
| Airis col: ink on white card | #58595B | #FFFFFF | 7.01 | 4.5 | Pass |
| Airis col: muted on white card | #6B6C6E | #FFFFFF | 5.26 | 4.5 | Pass |
| Airis col: card title ink on white | #3F4042 | #FFFFFF | 10.38 | 4.5 | Pass |
| Airis col: link/ticket purple on white | #4A31B0 | #FFFFFF | 8.91 | 4.5 | Pass |
| Airis col: ok card ink on ok tint | #58595B | #ECF8F1 | 6.43 | 4.5 | Pass |
| Airis col: muted on ok tint | #55565A | #ECF8F1 | 6.72 | 4.5 | Pass |
| Airis col: watch card ink on tint | #58595B | #FFF8E6 | 6.62 | 4.5 | Pass |
| Airis col: muted on watch tint | #55565A | #FFF8E6 | 6.92 | 4.5 | Pass |
| API bar / connection dot label on header | #C9C4EC | #1C1748 | 9.95 | 4.5 | Pass |
| Focus ring on chrome (3:1 non-text) | #FFFFFF | #1C1748 | 16.59 | 3 | Pass |
| Focus ring on light surface (3:1 non-text) | #3B2A99 | #F4F3F9 | 9.63 | 3 | Pass |
| Focus ring on violet selected row (3:1) | #FFFFFF | #5D3FD3 | 6.74 | 3 | Pass |
| Large bold: panel heading 19px bold on chrome | #FFFFFF | #1C1748 | 16.59 | 3 | Pass |

## Governance and Observability

Every request, AI call and audit row can be traced, and only a Team Lead can change settings. Simulated data only; all of it is in memory or in the demo database.

- **Correlation ids.** Each request carries an `x-correlation-id`. The API keeps a valid id from the caller and otherwise makes `cor-<uuid>`, returns it in the response header and stores it on every `audit_events` and `ai_usage` row that the request causes, including engine work that runs later under the chat lock. Background work gets its own `sys-` id per scheduler tick. The web app sends a fresh `web-` id per call and shows the answered id at the right of the API bar. The simulator sends a `sys-sim-` id per post. `writeAudit` adds the id itself, so new routes need no change.
- **AI decision log.** Every model call writes one `ai_usage` row with `prompt_version` (the first 10 hex characters of the SHA-256 of the task's prompt in `apps/api/src/ai/prompts.ts`; the Mock records `mock-<same hash>`), `latency_ms` and `correlation_id`. The `ai.call` audit payload carries `promptVersion`. A failed or timed-out call keeps the existing fallback and is recorded with its error code only (such as `timeout` or `http_500`), never the message, the key or the prompt.
- **Latency.** `GET /v1/observability/api` reports the last 15 minutes from memory: per route pattern (never the raw URL) the count, errors (status 500 and above), p50, p95 and max in ms, and per AI task the calls, failures, latency and cost from `ai_usage`. `GET /v1/observability/trace/{correlationId}` lists that id's request, AI calls and audit rows, oldest first. Its summaries never hold a masked field's value, a reveal value or a typed draft. Both need a signed-in session, and rows that name a chat show only for the session's world (Simulator or Live).
- **Who may call a route.** Every `/v1` route needs a signed-in session except sign-in, `GET /v1/meta` and the display settings (`ROUTE_ACCESS` in `apps/api/src/auth/access.ts`; a new route is closed until listed). The chat simulator is not a person: it sends its private key instead, and the channel webhooks and customer turns take only that key. Chat actions are audited as the person who did them.
- **Who can change settings.** `requirePermission(ctx, req, permission)` in `apps/api/src/auth/permissions.ts` answers 401 without a session and 403 without the permission ("Only a Team Lead can change settings"), and audits the refusal as `access.denied`. Every settings PUT needs `settings.manage`, which only Rina K. (Team Lead) has. A new settings route must call it; `guardSettingsRoutes` also guards any changing `/v1/settings` route as a safety net. For anyone else, Settings and the gear menu show the values read only with "Only a Team Lead can change settings. Switch to Rina K. to edit."
- **Settings history.** Each `settings.updated` row holds `{ area, before, after }`, with secrets left out. `GET /v1/settings/history` returns the last 100 changes, newest first, with who changed them (id and name) and the correlation id. The **Settings History** card at the foot of Settings shows the last 20 to everyone.
- **Check it.** `apps/api/src/governance.test.ts`, `apps/simulator/src/correlation.test.ts` and `apps/web/src/api/client.test.ts`. The e2e specs 01, 08, 09 and 15 switch to Rina K. to change settings.

## Status

The build plan's phases are done, and the behavioural intelligence brief (focus, effort, pacing, pending party, bursts, validation,
optimization, struggle, Gold Case relevance, the Demo Control Center and governance) is built on top. The delivery documents are in
`docs/delivery` (`01` to `12`); what is complete, partial or not done is in `docs/delivery/10-feature-readiness-matrix.md`.

## Checks

```bash
pnpm typecheck
pnpm test
```

The acceptance suite (`pnpm e2e`) and the backup video (`pnpm e2e:video`) write to `test-results/e2e`; the video is saved as `test-results/e2e/backup-video/airis-with-daisy-demo-backup.webm`. Set `E2E_OUT_DIR` to use a different folder.
