# Live Mode: AI Customers for Sutera Pay

Asked for by the demo owner on 8 Dec 2026. Signing in to **Live** opens a second world. The agent serves **Sutera Pay**, a fictional Malaysian e-wallet. The customers are played by the real model (Anthropic), not by scripts: abusive customers, normal questions and fee waiver requests. **Simulator** mode stays exactly as it is: the scripted Kirana Mobile telco demo, on the Mock provider and offline.

Live is still a simulation. It never connects to real Daisy, Meta WhatsApp, a ticketing system or real customer data. Customer messages come from the simulator process (port 4100) through the same WhatsApp webhook route. Every customer, name, NRIC and phone number is generated and fictional. The model key stays in `.env` and the API process. The simulator never holds it.

## 1. Sign-in

- New route `POST /v1/auth/live` with `{ username, password }`:
  - `LIVE_PRODUCTION_ENABLED` is not `true`: return 403 "Live Production is not enabled. Use Simulator mode." (as today), and audit `auth.live_denied` `{ reason: "disabled" }`.
  - `LIVE_USERNAME` or `LIVE_PASSWORD_HASH` is missing: return 403 "Live sign-in is not set up yet."
  - Wrong username or password: return 401 "That username or password is not right." Audit `auth.live_denied` `{ reason: "bad_credentials", username }`, with the username cut to 64 characters. Never audit, log or return the password. Compare with `timingSafeEqual`.
  - After 5 failures in 10 minutes: return 429 "Too many attempts. Try again in a few minutes."
  - Success: create a session with mode `production` and world `ewallet` for person `LIVE_AGENT_ID` (default `chiew`). Audit `auth.live_signed_in`.
- `LIVE_PASSWORD_HASH` format: `scrypt$<saltHex>$<hashHex>` (N 16384, r 8, p 1, keylen 32, salt 16 bytes). No plain password is ever stored anywhere.
- `POST /v1/auth/demo` with mode `production` now always returns 403 "Use the Live sign-in." The live route is the only way in. Keep `auth.demo_denied`.
- New script `pnpm live:setup` (`scripts/live-setup.mjs`):
  - It asks for a username and then a password, with hidden typing, twice to confirm.
  - It writes or updates `LIVE_PRODUCTION_ENABLED=true`, `LIVE_USERNAME` and `LIVE_PASSWORD_HASH` in `.env`, keeping every other line.
  - It never prints the password.
  - `.env.example` documents the three keys (empty) and `AI_PROVIDER_LIVE`, `LIVE_MAX_CUSTOMERS`, `LIVE_DAILY_BUDGET_RM`.
- Web Login: the Live Production option shows **Username** and **Password** fields and a **Sign In** button. The API's message shows in the usual note style, never brand red. When Live is disabled, today's message stays.

## 2. Worlds

- Each chat scenario YAML gets `world: telco | ewallet` (default `telco`). `chats` gets a `world` column, in both `schema.ts` and `ddl.ts`.
- A session has a world:
  - simulator mode is `telco`;
  - Live is `ewallet`.
- Each route serves only its own world:
  - `GET /v1/chats`, every `/v1/chats/{id}/…` route, the event stream, availability and assignment serve the session's world only. A chat from the other world is 404.
  - Slots and Available are counted per world, so Simulator mode is unaffected by a Live session.
- In Live the header shows all four screens: **Workbench**, **Caira Survey Insights**, **Quality and ROI** and **Gold Cases**, each serving the Live world only (see the sections below). It also shows a pill **AI Customers · Simulated** in place of "Simulated Data". The queue label reads "Sutera Pay Care".

## 3. Sutera Pay data (YAML, fictional)

### `packages/scenarios/data/live-ewallet.yaml`
- **Brand:** `{ name: Sutera Pay, team: Sutera Pay Care, agentSignature: "Chiew from Sutera Pay" }`.
- **Name pools:** Malay, Chinese and Indian Malaysian given names and family initials, enough for 40 or more unique customers. Use no public figures.
- **Personas**, each with:
  - `id`, `label`, `type` (`abusive | inquiry | waiver`) and `weight`;
  - `goal` and `temperament`;
  - `facts`: what the customer knows, such as amounts, dates and wallet tier;
  - `kbArticles` (ids) and the `caseCheck` verdict, tone and explanation;
  - `handoverSummary` (the same format as the telco scenarios);
  - `openers` (3) and `mockLines` (6 or more), used by the Mock provider and as a fallback.
- **The personas:**

  | id | Type | Story |
  |---|---|---|
  | `abusive_unauthorised` | abusive | RM 249.90 left the wallet at an online merchant at 11:42 pm, and the customer did not make the payment. They are angry and turn insulting after the first answer that doesn't help. |
  | `abusive_reload` | abusive | A RM 100 reload failed but the bank account was charged two days ago. Rude from the first message. |
  | `inquiry_limit` | inquiry | A Basic wallet needs to pay RM 1,800 rent, so the customer asks how to raise the limit. |
  | `inquiry_duitnow` | inquiry | A DuitNow transfer of RM 300 has shown as pending for 40 minutes. |
  | `inquiry_device` | inquiry | A new phone, and the customer can't log in. |
  | `waiver_paylater` | waiver | The first PayLater late fee in 12 months (RM 10). Was travelling, asks for a waiver. Eligible. |
  | `waiver_reload_fee` | waiver | A credit card reload fee of RM 2.50. Asks for a waiver. Eligible. |
  | `waiver_repeat` | waiver | A second late-fee waiver in 4 months. Not eligible without supervisor approval, and the customer pushes back. |
  | `scam_victim` | inquiry | Transferred RM 1,200 to a "parcel agent" after a phone call. Urgent and upset. |

- Weights give about 25% abusive, 40% inquiry and 35% waiver.
- **Identities** are generated per customer:
  - NRIC `YYMMDD-PB-####` with PB one of 18, 19 or 20;
  - phone `+60 1X-000 ####`;
  - masked forms as in the telco scenarios.
  The existing validators in `packages/scenarios` check every generated value. A test generates 1,000 and checks them all.

### `packages/scenarios/data/kb-sutera-pay.yaml`
The knowledge base is Sutera Pay's own policy. It is fictional and written for the demo: the file header says so, and the article viewer shows the caption "Sutera Pay policy · Fictional, for the demo". It names only real public infrastructure (MyKad, DuitNow, FPX, the National Scam Response Centre on 997), and never another e-wallet brand.

Each article has `id`, `title`, `summary`, `keywords` and `body` (short sentence-case points), plus `agentAnswer`, a model reply that uses only the article's facts. The articles:
1. **Wallet Tiers and Verification:**
   - Basic (phone only): wallet limit RM 200, no transfers.
   - Verified (MyKad eKYC, a photo of the MyKad plus a selfie): limit RM 5,000, DuitNow transfers on. An upgrade usually takes 10 minutes.
   - After 3 failed tries, the agent raises a manual review, which takes 2 working days.
2. **Reload Methods and Fees:**
   - FPX online banking and debit cards are free. Credit cards cost 1%, minimum RM 0.50.
   - A failed reload that was charged reverses by itself within 3 working days. If it does not, the agent raises a Reload Investigation, and the refund comes within 7 working days.
3. **DuitNow Transfers and QR:**
   - Instant to a bank or e-wallet by phone number or MyKad number. The daily limit is RM 1,000, and the customer can lower it.
   - Pending for more than 30 minutes: the agent checks the status. The money either arrives or returns within 1 working day.
4. **Unauthorised Transactions:**
   - The agent freezes the wallet at once.
   - Sutera Pay never asks for a PIN or OTP.
   - The customer files a dispute in the app, and the investigation finishes within 14 working days.
5. **Scams and the National Scam Response Centre:**
   - Freeze the wallet.
   - Tell the customer to call 997 (the National Scam Response Centre) as soon as possible, and to make a police report.
   - Never promise the money back.
6. **PayLater Repayments and Late Fees:** instalments are due on the 5th, with a RM 10 late fee per missed instalment.
7. **Fee Waivers:**
   - An agent may grant one goodwill waiver per customer per 12 months: a PayLater late fee up to RM 30, or a reload fee up to RM 10.
   - The account must be in good standing, and this must be the first such request in 12 months.
   - Otherwise the request needs supervisor approval.
   - Never promise a waiver before checking. Record the reason.
8. **Account Suspension and Appeals:** an appeal by in-app form is reviewed within 5 working days.
9. **Merchant Refunds and Disputes:** refunds reach the wallet in 3 to 7 working days. A dispute must come within 30 days of the payment.
10. **Cashback and Rewards:** cashback is credited within 7 days and expires after 90 days.
11. **New Phone or Device:**
    - One device at a time.
    - Moving to a new device needs eKYC again.
    - Transfers are held for 24 hours after a device change.
12. **Closing a Wallet:** one free withdrawal of the balance to the customer's own bank account each month.
13. **Abusive Language:** two respectful warnings, then a polite close under policy, as in Simulator mode.

The articles work like `gold.knowledgeArticles`, so the existing Open Article viewer shows them. The Agent Brief's **Recommended Knowledge Article** for a live chat comes from the persona's `kbArticles`. After that, rules pick it by keyword overlap with the latest customer messages. There is no model call.

## 4. Live customers

- **Arrival:**
  - While the Live agent is Available, the API keeps the e-wallet inbox at slots plus 1, so all slots are in use and one customer waits.
  - It adds at most one customer every 20 to 40 seconds, picking personas by weight.
  - It stops at `LIVE_MAX_CUSTOMERS` per day (default 12).
  - It also stops when today's live AI cost reaches `LIVE_DAILY_BUDGET_RM` (default RM 10, from `ai_usage`). The inbox then shows "Live AI budget reached for today. New customers are paused."
- **The simulator** is the customer side:
  - In a loop it calls `POST /v1/simulator/live/next`. The API creates the customer and chat rows and returns `{ chatId, opener }`, or 204 when none is due.
  - The simulator posts the opener through the WhatsApp webhook.
  - Replies use the existing `POST /v1/simulator/customer-turn`. For `ewallet` chats this is always on, whatever `FREE_TEXT_MODE` says.
  - The realistic reply times of `docs/realistic-replies.md` apply.
- **The persona prompt:**
  - `play_customer` gets the persona's `goal`, `temperament` and `facts`, the masked identity and the transcript, in a Sutera Pay world prompt.
  - The opener is a `play_customer` call with an empty transcript. When the call fails, the opener is a random YAML opener.
  - The customer says goodbye once their goal is met, and pushes back when stonewalled.
  - The abusive personas are rude and insult the agent, but never use slurs, threats or remarks about protected groups. The existing abuse detection, warnings and close run on these messages as usual.
  - At most 12 customer turns per chat. After that the customer says thanks and goes quiet.
- **Provider:**
  - `AI_PROVIDER_LIVE` (default: `AI_PROVIDER`) serves every AI task for `ewallet` chats: the message check, Articulator, abuse, suggest_reply, context analysis and play_customer. Telco chats keep `AI_PROVIDER`.
  - The choice is made inside the AI service from `meta.chatId`'s world, so call sites change little.
  - When the live provider is not ready (no key), Live falls back to Mock. The header pill then reads **AI Customers · Mock, No Model Key**.
- **World prompt:** `COMMON` names Kirana Mobile. For `ewallet` chats, use a Sutera Pay version instead: "a fictional Malaysian e-wallet". `message_check` and `suggest_reply` also get the 2 best-matching KB articles (title and body), so Airis checks and suggests from the policy.
- **The Mock provider:**
  - For `ewallet` chats it plays the persona from `mockLines`, in order.
  - Its suggest_reply returns the top article's `agentAnswer`.
  - Its message check keeps today's rules.
  - Tests and offline runs need no network.

### Case Check, No Next Step and a fixed persona order

- **Case Check.** `GET /v1/customers/{id}/journey` finds a Live customer's scenario from their chat (`findScenario`), so the card shows the persona's verdict, reasons and confidence. `caseCheckOf` also reads the persona's `caseCheck` for Live chats, so the button always matches what Open a New Case accepts. Open a New Case writes a simulated `DEMO-…` ticket to the local database only, and Agent Brief So Far lists it. A persona with no `history` is `New Case`; a persona with a `history` gets Reopen or Follow-Up on its own earlier ticket (see Customer History below).
- **No Next Step.** Every persona has a `nextStep` block (`mustMention`, `demoDraft`, `verified { label, text, source, insert }`) written from its own `facts` and KB articles only, and `liveScenario` puts it on step 0 and step 1. The check is **verified only, until given**: it runs only after Verify Identity has passed, and only until a sent reply has covered the next step (`nextStepGiven` in the chat state, audited `chat.next_step_given`). A reply sent with Send Anyway never counts. The Simulator is unchanged. `liveIssues` checks that every `insert` satisfies its own `mustMention`, that its `demoDraft` does not, that the insert makes no promise the message check would block, and that `source` cites one of the persona's own articles. Details: docs/next-step-audit-trail.md.
- **`LIVE_PERSONA_ORDER`.** An optional comma-separated list of persona ids, for tests and filming. When set, Live arrivals take the Nth id for the Nth Live chat ever created (counted from the database, so a restart carries on), round and round, instead of the weighted pick. Unset keeps the weighted pick exactly. An unknown id stops the API at startup, naming the id and the known ids.

- **Close labels, placement and the suggested reply.** The closed-chat banners are `brand.closeLabels` in `live-ewallet.yaml`: a Live chat closed with reason `abuse_policy` shows "Chat Closed by Airis · Abuse Policy", any other close "Chat Closed · Resolved". A Live chat goes to Active Chats when it is assigned (on arrival or later from the queue); a queued one gets its mood and suggestion at that moment, and Live never uses Pulse Check. Step 1 (after Verify Identity) offers Use Suggested Reply while there is a suggestion; the suggestion is cleared when the agent sends and made again for the next customer message.

## Caira Survey

Live chats get the same Caira survey loop as the Simulator, and it all stays inside the Live world.

1. **Close.** In Live the Airis action becomes **Close Chat** (in place of Use Suggested Reply) once the customer is verified and the next step has been given; with the next-step check off, once the customer is verified and the agent has replied. The reasons are Resolved, Not Resolved and No Response; the abuse policy close stays Airis-only. Closing a Live chat works like a telco close. Resolved sends the survey, a case that stays open (open, or the abuse policy) holds it, and a No Response close with no case sends nothing (`not_sent`). The Workbench's Airis column shows the **Survey On Close** card with Live words: Sent by Email, Held · Case Open or Not Sent. Live tickets are `DEMO-nnnn`, so the case id in the subject matches a reply to its survey.
2. **The email.** Caira sends it by SMTP to Mailpit from its own Live address, `caira-survey@suterapay.demo` (`brand.survey.from` in `live-ewallet.yaml`; a fictional `.demo` domain). The Simulator keeps `SURVEY_FROM`, so each world's mailbox read only sees its own replies. The subject and body come from `brand.survey.ask` (`{first}` and `{case}` are filled in), the held and sent card texts from `brand.survey.heldReason` and `brand.survey.sent`. The recipient is the usual synthetic customer address.
3. **The customer replies.** On `survey.sent` for a Live survey the simulator waits `SIM_SURVEY_REPLY_MS`, calls `POST /v1/simulator/survey-reply { surveyId }` and emails the answer to Mailpit (`{ to, from, subject: "Re: ...", text, inReplyTo, score, source }`). The answer comes from a new AI task, `survey_reply`: the persona answers in their own voice with the score first, judging how the chat really went from the persona, the masked recent transcript and the close reason. Personal values are redacted and the call is audited (`simulator.survey_reply`).
4. **Fallback.** The Mock provider, any failure, a low-confidence answer and a spent Live daily budget (`LIVE_DAILY_BUDGET_RM`) all use the persona's `surveyReply { score, text }` from `live-ewallet.yaml`, so the demo keeps working with Wi-Fi off. Abusive personas score 1 or 2, `waiver_repeat` 3, the plain inquiries 4 or 5, so the Mock path starts an Airis evaluation for some of them.
5. **Reading.** **Read Mailbox** on a Live session reads only the Live address and matches only Live surveys (`POST /v1/surveys/mailbox/read`). It stores the reply and the insight (score, sentiment, themes, effort) and starts an Airis evaluation when the score is 3 or below or the reply says the issue is unresolved. The Simulator read is unchanged and never touches Live mail.
6. **Cost.** The `survey_reply`, `survey_insight` and `evaluate` calls for a Live survey run on the Live provider (`AI_PROVIDER_LIVE`) and count against `LIVE_DAILY_BUDGET_RM` like any other Live call: about three small calls per survey that is answered and one more when it is evaluated. On the Mock provider they cost nothing real.
7. **Isolation.** `GET /v1/surveys`, `GET /v1/surveys/{id}`, `POST /v1/surveys`, the evaluation routes and the survey and evaluation events serve the session's own world; a survey or evaluation of the other world is 404. Live surveys, evaluations and AI usage are left out of Quality and ROI and the QA review queue, so the Simulator figures never move. A Live evaluation that would need a human reviewer stays on its own (there is no Live review queue).
8. **Screen.** Live shows Caira Survey Insights (the Survey Mailbox, the reply, the insight and the evaluation, with the Approve Recommendation button for a high-risk one). A Live survey's topic is the persona's label, such as "Unauthorised Payment · WhatsApp".

Test: `apps/api/src/liveSurvey.test.ts`, the persona and brand checks in `packages/scenarios/src/live.test.ts`, and `tests/e2e/19-live-caira.spec.ts` on the Live stack.

## 5. Tests

### Unit
- **Auth:** 403 when disabled, 403 when not set up, 401 on a wrong user or password, 429 after 5 failures, and success. The password never appears in any `audit_events` row, response or log line. The demo route with production returns 403.
- **`live-setup`:** the hash it writes verifies. A run keeps the other `.env` lines. Run it with stdin, not a TTY.
- **Worlds:**
  - A Live session lists only `ewallet` chats, and a Simulator session only `telco` chats.
  - A chat from the other world is 404.
  - Telco tests are unchanged.
- **Arrival:** slots plus 1, the gap of 20 to 40 s (with a given clock), `LIVE_MAX_CUSTOMERS`, and the budget stop.
- **Data:** 1,000 generated identities pass the validators. Every persona's `kbArticles` exist. Every article has a title, a summary, a body and an agentAnswer.
- **Prompts and providers:**
  - `ewallet` prompts name Sutera Pay and never Kirana. Telco prompts are unchanged.
  - The live provider is used for `ewallet` chats: inject a fake provider and check `ai_usage.provider`.
  - The Mock plays `mockLines`.

### e2e (`tests/e2e/17-live.spec.ts`, own stack `tests/e2e/live-stack.ts`: api 4029, sim 4129, web 5192)
- The stack sets `LIVE_PRODUCTION_ENABLED=true`, a test username, a hash of a test password made in the stack file, `AI_PROVIDER=mock`, quick reply times, and `SEND_PAUSE=off` and `NEXT_STEP_CHECK=off`.
- A wrong password shows the note. The right one opens the Workbench with the pill **AI Customers · Simulated**, the Caira tab, and no Quality and ROI or Gold Cases tab.
- Going Available brings Sutera Pay customers in: slots plus 1. Open one, send a reply, and the customer answers with a `mockLines` line.
- Open Article shows a Sutera Pay article with the fictional-policy caption.
- A Simulator sign-in in a second context still shows the Kirana chats only.
- Nothing leaves this machine and the page throws no errors.
- Screenshots (1366 x 768, deviceScaleFactor 2) to `<E2E_OUT_DIR>/live`: `01-login`, `02-inbox`, `03-chat`, `04-article`.

### e2e (`tests/e2e/18-live-gaps.spec.ts`, the same live stack with `NEXT_STEP_CHECK=on` and `LIVE_PERSONA_ORDER=waiver_paylater,abusive_reload,scam_victim,inquiry_duitnow`)
- Case Check shows the persona's verdict, and Open a New Case gives "Case DEMO-… Opened" with Agent Brief So Far listing it.
- A reply with an unconfirmed promise is blocked, and Use Rewrite sends the rewrite.
- No Next Step: not flagged before Verify Identity; after it the demoDraft is flagged, then Find Verified Details, Add to Reply and Send; the next incomplete reply is not flagged.
- The abusive customer: Respectful Warning 1, Warning 2 with the supervisor alert, then the polite close under policy.
- Screenshots to `<E2E_OUT_DIR>/live-gaps`.

## Real-Model Check

`pnpm live:smoke` (`scripts/live-smoke.mjs`) is a check of Live mode with the real model. Run it by hand, never in the gate; `.fixloop/project.yml` keeps `real_model: skip` and points here.

- **Command:** `ANTHROPIC_API_KEY=<key> pnpm live:smoke`. The key comes only from the environment. With no key the script prints one line and exits 2, and starts nothing. The key is never printed, logged or written; the report is scrubbed for it, and a copy found there is a hard failure.
- **Its own stack:** the API on port 4060 (4160 is reserved for a simulator, which is not needed because the script plays the customer itself through `POST /v1/simulator/customer-turn` and the WhatsApp webhook), a temporary database, `DAIRIS_NO_DOTENV=1`, `AI_PROVIDER=mock` (the telco world stays on the Mock), `AI_PROVIDER_LIVE=anthropic`, Live enabled with a throwaway username and password made in the script, `LIVE_PERSONA_ORDER=abusive_reload,inquiry_duitnow,waiver_repeat`, short arrival gaps and `LIVE_DAILY_BUDGET_RM=3`. The model is whatever `ANTHROPIC_MODEL` and the adapter default to.
- **For each of the three chats:** the opener must come from the model (audit `live.customer_arrived`); verify identity; send a risky reply with an unconfirmed promise and record whether the model's message check blocks it and the rewrite; send a good reply built from the KB article and the persona's verified next step, and record the check and the Articulator verdict; record the suggested reply; let the customer answer three times and record whether the answers respond to what the agent said; for `abusive_reload`, record whether `abuse_detect` flags the insults and a warning follows.
- **Report:** `out/live-smoke/report.md` (the folder is git-ignored) holds the transcript per chat, every AI decision with route, provider, latency and cost (from the `ai.call` audit rows), the total cost in RM, and a PASS, CHECK or FAIL line per expectation. Model behaviour varies, so a surprising answer is CHECK. Hard failures are an error or timeout, the Mock answering a Live call, the key in the output, or a cost over RM 3; they give exit 1. No hard failure gives exit 0.
- **Cost:** about 25 model calls per chat at roughly 700 tokens in and 100 out, so about 55,000 tokens in and 8,000 out for the three chats. At the default model's price in `apps/api/src/ai/prices.ts` that is a few sen (about RM 0.05); the RM 3 budget stops new customers long before it matters.
- **Unit tests:** `tests/live-smoke.test.ts` covers the key guard (no key gives exit 2 and no network), the report builder and the helper functions. The real API is never called in a test.

## 6. Done means
- `pnpm typecheck` shows 0 errors and `pnpm test` passes.
- Spec 17 passes, and specs 01, 06, 08, 09, 12, 13, 14, 15 and 16 still pass.
- `README.md` gets a "Live Mode" section with plain steps for the owner:
  1. Put the Anthropic key in `.env`.
  2. Run `pnpm live:setup`.
  3. Run `pnpm demo`.
  4. Choose Live.
- A real-model smoke test runs once a key is available. It is not part of the gate.

## Chasing: When the Agent Goes Quiet

A Live customer the agent leaves unanswered writes again on their own (`chase` in `live-ewallet.yaml`, code in `apps/api/src/live/chase.ts`):
- **Timing:** the first chase `firstAfterSeconds` (60) after the customer's unanswered message, then one every `everySeconds` (90), at most `max` (3). Any agent message, or an Airis message to the customer, ends the wait; the count starts again from the next unanswered customer message. A held reply that has not gone out yet counts as answered.
- **Tone:** a real model writes each chase in the persona's voice and is told the wait and the chase number: 1 polite with a follow-up question or detail, 2 impatient, 3 frustrated (as rude as the temperament allows). The Mock provider uses `mockLines` in order and moves the mood to each line's `emotion`; a real model's emotion call reads the transcript.
- **Queue:** a customer still waiting for a free slot asks once (`queueLine`), `everySeconds` after the second Kept Warm message.
- **Path:** the simulator polls `POST /v1/simulator/live/chase` with each Live tick (204 when none is due) and posts the text through the WhatsApp webhook, so emotion, abuse checks and the audit run as usual. Each chase is claimed before it is written and audited as `live.customer_chased` `{ number, queued, waitedSeconds, source }`. No chase after `MAX_CUSTOMER_TURNS` or while the customer is quiet.
- Tests: `apps/api/src/live-chase.test.ts`.

## Customer History

A Live customer can arrive with an earlier history, so Case Check is not always New Case. This replaces "every Live verdict is `New Case`" in the Case Check section above: a persona with no history is still a New Case.

- **In the YAML.** A persona in `live-ewallet.yaml` may carry `history` (fictional, never hard-coded in code):
  - `headline`: the Customer Journey headline;
  - `contacts`: earlier contacts, each with `ago` (how long before the customer arrives: `10m`, `20h`, `122d`), `channel`, `summary` and an optional `ticket`;
  - `tickets`: earlier `DEMO-9xxxxx` tickets, each with `id`, `status` (`open`, `resolved` or `disputed`), `category`, `title` (how the Agent Brief lists an open ticket), `opened` and, for a resolved or disputed ticket, `closed`.
  The persona's `caseCheck` names the linked ticket on its Verdict line, as in the Simulator, and its `facts` and `lastConversation` tell the AI customer about it.
- **The personas with history.**

  | Persona | History | Verdict |
  |---|---|---|
  | `abusive_reload` | 2 days ago a self-service status check; yesterday a WhatsApp chat about the same failed reload, Reload Investigation `DEMO-910201` raised and closed as resolved 20 hours ago | Reopened Case: reopen `DEMO-910201` |
  | `waiver_repeat` | 122 days ago the first late fee waived as goodwill, recorded on `DEMO-920401`, which stays open for its 12 month window | Follow-Up on Open Case: attach to `DEMO-920401`; the second waiver needs supervisor approval |
  | `scam_victim` | 10 minutes ago a dispute filed by in-app form for the same RM 1,200 transfer, `DEMO-930301`, still open | Follow-Up on Open Case: attach to `DEMO-930301` |

  Every other persona has no history and stays New Case.
- **On arrival.** When `POST /v1/simulator/live/next` creates a Live customer, the API writes the persona's tickets and contacts to the local database (`tickets` and `contacts`, no schema change), dated back from the arrival time, in the Live world only (the customer is `cus-live-…`). It audits `live.history_created` with the `LiveHistoryCreated` contract (`packages/contracts`): customer id, persona, the number of contacts, and each YAML ticket id with the id the customer got. Ids and counts only, no customer text. Code: `apps/api/src/live/history.ts`.
- **Unique tickets.** History ticket ids sit in the range `DEMO-900000` to `DEMO-999999`, which nothing else uses. The first customer of a persona gets the YAML id; a later customer of the same persona gets the next free id in the range (`DEMO-910202`, …). The customer's own ids are read back from their history contacts (`cus-live-NNNN-hN`), so their Case Check, open tickets and last conversation name their own ticket, also after a restart. Generated New Case ids do not count the history tickets, so the Simulator's ticket ids never move.
- **What sees it.**
  - The Customer Journey card lists the earlier contacts with the ticket and its status, then today's chat; the day count runs to today's real date.
  - Case Check shows the persona's verdict, reasons and confidence, with Previous Case and its status. The button matches it: **Open a New Case**, **Reopen DEMO-…** or **Attach to DEMO-…**. `POST /v1/chats/{id}/case` accepts only the persona's action (409 otherwise) and writes `case.opened`. Reopen puts the closed ticket back to open; Follow-Up leaves the open ticket as it is. The chat's assignment event carries the same Case Check.
  - The Agent Brief lists the customer's open history tickets and the last conversation, and So Far says "Case DEMO-… reopened" or "Attached to case DEMO-…".
  - Close Chat works as in the Simulator: Resolved resolves the linked ticket and sends the survey for it; a case that stays open (Not Resolved, the abuse policy, or a No Response close on a Reopen or Follow-Up) holds the survey.
- **Validation.** `liveIssues` checks that history ticket ids are unique across all personas and in the `DEMO-9xxxxx` range, that every contact cites one of the persona's own tickets and every ticket is cited by a contact, that a resolved or disputed ticket has a `closed` time no earlier than `opened` and an open one has none, that the explanation names only the persona's own tickets, and that the verdict matches the history: a Reopen names a closed (resolved or disputed) ticket, a Follow-Up an open one, and a persona without history can only be a New Case.
- **The Simulator** is unchanged: its seeded history, verdicts and ticket ids are the same.
- **Mock and offline.** Nothing here calls a model, so it works on the Mock provider with Wi-Fi off.

Tests: `apps/api/src/liveHistory.test.ts` and the Case Check tests in `apps/api/src/liveGaps.test.ts`.
## Quality and ROI

The Quality and ROI screen serves the session's world, like every other route. A Live session sees measured Sutera Pay figures only; the Simulator's screen and figures are unchanged. Code: `apps/api/src/quality/live.ts`, `quality/reviews.ts`, `routes/metrics.ts`, `routes/reviews.ts`; contracts under `// ---------- Live Quality and ROI ----------` in `packages/contracts/src/index.ts`.
- **What counts as Live:** `ai_usage` rows of Live chats (`chats.world = ewallet`, WhatsApp cost rows `use-wa-` left out), evaluations whose survey customer or chat is Live (`worldOfEvaluation`), and reviews of those evaluations. Figures are for the month asked (`?month=YYYY-MM`, Malaysia time), the current month by default.
- **Nothing simulated:** no `metrics.yaml` figure reaches Live. Each Live response carries `measured` (`world: ewallet`, `basis: measured`, a "Measured · Live · Month Year" label, and `empty` with a plain `emptyText` while no Live row stands behind it). The headline cards are Live Evaluations, Sent to Human Review, AI Spend (the one red accent) and AI Calls Metered.
- **Spend:** input and output token cost, spend by AI task, provider and model actually used, and the AI cost per Live evaluation. With the Mock provider calls are counted and cost nothing; with a real key the cost is the provider's. The business case (QA staffing) rests on simulated figures, so Live does not show it.
- **Routing:** the routes of the month's Live evaluations (distilled model only, reference model, human reviewer). The distilled-against-reference comparison is simulated and hidden in Live; so are Verified Operational Improvements (always an empty list in Live) and the Post-Call Voice Evaluation tab.
- **Live review queue:** a Live evaluation still below the confidence threshold after the reference model (`apps/api/src/ai/escalation.ts`) lands in the Live Human Review Queue on the QA Calibration and Coaching tab. Uphold or override writes `reviews`, `review_followups` and `audit_events` (`review.upheld` or `review.overridden` with `world: ewallet`, then the follow-up action), and the Live calibration tiles count Live reviews only. On the Mock provider, a Live survey reply that names a regulator, lawyer or court is the one that reaches a human reviewer.
- **Worlds:** `GET /v1/reviews` lists the session's own queue; `POST /v1/reviews/{id}` for an evaluation of the other world is 404. `review.completed` events reach the evaluation's world only. Articulator AI counts are counted from the world's own chats.
- **Not here:** the WhatsApp Cost tab and Gold Cases have their own owners and are unchanged by this.
- Tests: `apps/api/src/liveQuality.test.ts` (measured empty state with no simulated figure, a Live human-review evaluation in the Live queue only, override and uphold changing the Live counts with audit rows, 404 both ways, Simulator figures unchanged, spend totals equal to the Live `ai_usage` rows on a metered fake provider); copy and the measured marker in `apps/web/src/screens/quality/copy.test.ts`.
## WhatsApp Cost

The WhatsApp Cost tab of Quality and ROI serves the session's world only, as every other route does. The Simulator keeps the Kirana figures exactly as they were: the simulated September to December history, the locked baseline, the simulated invoices and this run's Kirana chats. Live shows only what Live chats have measured. Nothing simulated and nothing from the telco world is ever shown in Live, and the other way round.

1. **What is metered.**
   - Each reply delivered to a Live customer (by the agent or by Airis) is one service message. `postMessage` writes it to `ewallet_wa_service_messages`, the same way a Kirana reply goes to `wa_service_messages`.
   - It goes on the fictional Sutera Pay business number (`brand.whatsapp` in `live-ewallet.yaml`: `SP-CARE`, `+60 3-0000 3000`, a 000-block number) and the `Sutera Pay Care` queue.
   - It counts in the month it was really sent, in Malaysia time. Kirana's demo sends count in the December of the history instead.
   - It gets the same avoidable rule as a Kirana reply (greeting only, a waiting note, or within 10 s of the previous reply, unless an exception applies). It uses the same rate and the same 1,000 free messages per number per month from `whatsapp-cost.yaml`.
   - Held and consolidated sends of a Live chat go to `ewallet_reply_interventions`. Reply consolidation is off for Live chats today, so this log stays empty until it is turned on for them.
   - Both tables are append-only, with the same triggers as the telco tables (`packages/db/src/ddl.ts`).
2. **LLM calls.** These are the `ai_usage` rows of Live chats. The calls that play the customer (`play_customer`, `survey_reply`) are left out, because those calls would not exist with real customers. The Kirana figures now leave out every Live chat's `ai_usage` row as well.
3. **Routes.** The routes are the same as in the Simulator (`/v1/whatsapp-cost/...`). In a Live session:
   - `overview` returns `WaLiveOverview`: measured months only, with no months at all until a Live reply has been sent. The copy says the figures are measured from Live chats.
   - `roi` returns `WaLiveRoi`: measured spend only (service messages, messages avoided, Meta cost and LLM spend), each linked to its log rows. There is no saving, payback or break-even.
   - `baseline` returns `WaLiveBaseline`: "There is no baseline for Live yet…". `PUT` returns 409 "There is no baseline for Live" and audits `whatsapp_cost.baseline_change_refused` `{ world: "ewallet" }`.
   - `reconciliation` returns `WaLiveReconciliation`: our counted charges per month, with the status **No Invoice · Live**. Live is a simulation, so there is no provider invoice to reconcile against.
   - `interventions`, `llm-calls` and `service-messages` keep their telco shapes, with Live rows only.
   - The CSV exports hold Live rows only and download as `whatsapp-cost-live-<kind>.csv`. The ROI file holds the measured spend per month. Each export audits `whatsapp_cost.exported` with `world: "ewallet"`.
4. **Screen.**
   - In a Live session `WhatsAppCost` renders `WhatsAppCostLive`. Its sections are Overview by Month, Measured Spend, Baseline (with the pill "No Baseline for Live"), Reconciliation, the logs and the exports. Each figure section carries the pill **Measured From Live Chats**.
   - The words come from `waLiveCopy.ts` and the notes come from the API (`brand.whatsapp` in the YAML).
   - The Simulator view is unchanged.
5. **Tests.**
   - `apps/api/src/live-whatsapp-cost.test.ts` checks four things:
     - the empty state;
     - that Live replies are metered (number, month, avoidable rules and LLM calls);
     - that Live interventions stay in the Live log;
     - world isolation both ways, including every Simulator figure staying unchanged after Live traffic and the Live exports with their audit rows.
   - `packages/scenarios/src/live.test.ts` checks the business number and the copy, and `apps/web/src/screens/quality/waLiveCopy.test.ts` checks the case of the screen words.
## More Chat Actions

The ⋮ **More Chat Actions** button in the chat header was Simulator-only: `Conversation.tsx` rendered it only for `mode === "simulator"`, and its routes (`/v1/simulator/chats/{id}/quiet` and `/another-account`) answer 403 to a Live Production session. Live now has its own menu, with presenter controls that act on the AI customer. Simulator mode is unchanged: same menu, same routes, same simulator process.

| Item | Live behaviour | Route |
|---|---|---|
| Customer Goes Quiet (Demo) | The AI customer stops replying (`live/turn.ts` answers 409) and stops chasing (`live/chase.ts` skips a quiet chat). Chat reminders run as in the Simulator, on the demo minute. | `POST /v1/live/chats/{id}/quiet { quiet: true }` |
| Customer Replies Again (Demo) | Quiet ends. If the simulator asked for the customer's turn while quiet (the reply is owed, `liveQuietOwed` in the chat state), the API plays that turn now, with the model or the Mock's `mockLines`, and posts it through the WhatsApp webhook, so mood, abuse checks and the audit run as usual. Identity answers come one token at a time. If nothing was owed, nothing is sent: a reply the simulator has not asked for yet still comes on its own. | `POST /v1/live/chats/{id}/quiet { quiet: false }` → `{ chatId, quiet, replied }` |
| Agent Types a Technical Reply (Demo) | Puts the persona's `technicalDraft` (`live-ewallet.yaml`) in the reply box. It covers the persona's next step and makes no promise, so only the Articulator AI flags it: Hard to Follow, with at least two glossary terms. | `POST /v1/live/chats/{id}/demo-draft { kind: "technical" }` |
| Agent Types an Incomplete Reply (Demo) | Puts the persona's `nextStep.demoDraft` in the reply box; once the customer is verified, No Next Step flags it. | `POST /v1/live/chats/{id}/demo-draft { kind: "incomplete" }` |

- **Not in Live: Customer Asks About Another Account (Demo).** Multi-inquiry needs another account to find and a simulated holder to answer its checks and authorise it. The Sutera Pay world has no directory accounts, the topics in `accounts.yaml` are Kirana topics, and the inquiry and authorisation turns are Simulator-only routes. The item is left out of the Live menu rather than added half-working.
- **Rules.** Both routes serve Live sessions only: 401 with no session, 403 for a Simulator session, 404 for a chat of the other world, 409 for an ended chat (and a demo draft is 409 while the chat waits for an agent). Shapes are in `packages/contracts` (`LiveQuiet`, `LiveQuietResponse`, `LiveDemoDraft`, `LiveDemoDraftResponse`). Every call is audited: `live.customer_quiet { quiet, previous, replied }` and `live.demo_draft { kind, persona, length }`. The web app only calls the routes and fills the reply box with what they return.
- **Data.** Each persona has `technicalDraft`. Loading the scenarios checks that it covers its own next step, makes no promise the message check would block, and holds at least `fit.hardAt` glossary terms. `articulator.yaml` gains seven Sutera Pay glossary terms (MCC, acquirer, ledger, settlement, liveness check, device binding, mule account) with Bahasa Malaysia and Mandarin plain words in `articulate.yaml`. None of them appears in any Simulator text, so the Simulator's Articulator results do not change.
- **Offline.** On the Mock provider everything works with no network: the resumed reply is the persona's next `mockLines` line.
- **Tests.** `apps/api/src/live-more-actions.test.ts`, the persona check in `packages/scenarios/src/live.test.ts`, and `tests/e2e/20-live-more-actions.spec.ts` on the Live stack (screenshots to `<E2E_OUT_DIR>/live-more-actions`).
## Gold Cases

Gold Cases and Playbooks now serve the session's world, like chats, surveys and evaluations. Live shows Sutera Pay's own Gold Cases, and the Simulator keeps the Kirana Mobile set exactly as before.

- **Worlds.** `gold_cases` and `playbooks` have a `world` column (`telco` or `ewallet`), in both `schema.ts` and `ddl.ts`. Every `/v1/gold-cases*` and `/v1/playbooks*` route reads the world from the session (`sessionWorld`). A Gold Case or playbook of the other world is 404 on every read and write: detail, revision, decision, withdrawal and STP flag. The library, the Review Queue, the taxonomy, the teams, the nomination sources and the prefill also serve one world only. In Agent Assist, a Live chat opens only Live playbooks and Gold Cases, and a Simulator chat only Simulator ones.
- **Seed (`packages/scenarios/data/gold-cases-sutera-pay.yaml`, fictional).**
  - Brand, captions and id prefixes (`GC-SP-` and `PB-SP-`, so Live ids never meet `GC-0nn`).
  - The team: `Sutera Pay Care`.
  - The taxonomy. Each scenario lists the personas it covers and its Sutera Pay article.
  - Two earlier closed Live cases (persona and date only, no customer data).
  - Four Gold Cases: three approved and one, `GC-SP-004`, pending for Aisyah.
  - Two approved playbooks: Fee Waiver Request (`PB-SP-001`) and Scam Transfer Response (`PB-SP-002`).

  `liveGoldIssues` in `packages/scenarios` checks the file when it loads. It must place every persona in exactly one scenario and cite only Sutera Pay articles, people from `staff:` and the Live team. Its ids must use the Live prefixes and never a Simulator id. A playbook may link only approved Live Gold Cases in its own category, and a resolved case must cite a historical Live case. No text may name Kirana or hold an NRIC, phone number, email address or postcode. The seed adds no tickets or customers, so the Simulator's start state and generated case ids are unchanged.
- **Sources.** In Live, a resolved case is a closed Live chat: a resolved `DEMO-…` ticket of a Live customer, mapped to its scenario through the chat's persona. The seeded historical cases are also offered. Live has no QA review, so it lists no QA reviewed interactions. The Simulator never offers a Live ticket.
- **People.** The same demo people work in both worlds. In Live their team reads `Sutera Pay Care`. **Switch Demo User** works in Live too: `POST /v1/auth/live/switch { agentId }` needs a Live session, returns a Live session for that person and is audited `auth.live_switched`. A second person can therefore review a Live submission, and the two-person rule is unchanged.
- **Audit.** Submit, revise, approve, return, withdraw, suspend, STP flag, draft and `gold_case.viewed` write `audit_events` as in the Simulator. Live rows also carry `world: "ewallet"` in the payload. Simulator payloads are unchanged.
- **Agent Brief.** A Live chat is classified by its persona's Sutera Pay scenario (`classifyLive`). The brief recommends the newest approved, unsuspended Live playbook for that scenario, so a fee waiver chat gets Fee Waiver Request. Now and the recommended article still come from the persona and the Sutera Pay knowledge base. The Simulator's `classify` is unchanged.
- **Screen.** `GET /v1/gold-cases/world` returns the brand and the captions from the YAML. In Live, the library and the queue end with "Sutera Pay Care · Fictional, for the demo". Gold Case and Playbook pages show "Sutera Pay policy · Fictional, for the demo". In the Simulator the API returns nulls, and the screen keeps "Simulated data only".
- **Not covered yet.** Draft With Airis for a Live playbook runs on `AI_PROVIDER` (the Mock provider by default), not `AI_PROVIDER_LIVE`. It is metered without a chat, so it does not count against `LIVE_DAILY_BUDGET_RM`.

Tests: `apps/api/src/gold-live.test.ts` (isolation both ways, the seed, closed Live chats as sources, submitting and reviewing with audit, the Agent Brief), `packages/scenarios/src/liveGold.test.ts`, the Live rows in `packages/db/src/db.test.ts`, and `tests/e2e/21-live-gold-cases.spec.ts` on the Live stack.
