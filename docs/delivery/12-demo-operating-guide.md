# 12 · Demo Operating Guide

How to run the Daisy and Airis demonstration for judges or customers. Plain steps, in order. Everything shown is simulated: every
customer is fictional, and nothing connects to live Daisy, WhatsApp, a mail provider or a ticketing system.

## 1. The Day Before

1. On the demo laptop, open a terminal in the `dairis` folder and run these, one at a time:

   ```bash
   pnpm install
   ```

   ```bash
   docker compose up -d
   ```

   ```bash
   pnpm demo
   ```

   `pnpm demo` rebuilds the demo database and starts the web app (5173), the Airis API (4000) and the customer simulator (4100).
2. Open http://localhost:5173 in Chrome. Use a window of at least 1366 x 768.
3. Run one full set (section 3) from start to finish, then press **Reset**.
4. Turn Wi-Fi off and run a set again. The demo must work offline: the Mock provider plays the AI. The header pill shows the provider.
5. Optional: put a model key in `.env` for live AI judgements. Without it, everything still works with the Mock provider; the
   validation card then marks criteria that need a model as Not Assessed instead of pretending they passed.

## 2. Who to Sign In As

| Person | Role | Use for |
| --- | --- | --- |
| Chiew | Agent and presenter | The Workbench and the Demo Control Center. Sees Settings read only. |
| Rina K. | Team Lead | Agent Monitoring for the whole team, Settings changes, Gold Case approval. |

Switch person from the name chip at the top right (**Switch Demo User**). A change of person is a fresh sign-in and is audited.

## 3. Running a Set

1. Sign in as Chiew. Open **Demo Control Center** from the header.
2. Pick a set and press **Start Set**. The world is reset and Chiew is set to Offline.
3. Press **Open Agent Workbench**. It opens in a new window. Put the two windows side by side.
4. In the Workbench, press **Go Available**. The set's customers arrive one by one, on their own channels.
5. Follow the set's steps (shown in the Demo Control Center). Pick a chat on the left of the Demo Control Center to watch its state, and
   type in the Customer View to write as that customer.
6. Press **Reset** to play the same set again.

### What to Point Out in Each Set

| Set | Show this | Where it shows |
| --- | --- | --- |
| A · Email | Three emails assigned at once, no chat slots used; no send pause on Email; set Mei Ling to Waiting for Internal Team and watch the wait move to the internal party | Workbench inbox; Demo Control Center state panel; Effort to Resolution |
| B · Live Chat | Three chats at once and Priya in the queue; Send pauses for 30 s after each reply and names the customer waiting longest; switch chats during the pause; close one and Priya gets the slot | Composer; focus timeline; Priya's queue time in Effort to Resolution |
| C · WhatsApp | Type three quick messages as one customer: the burst note. Try "Hi" alone: reply advice. Try "I guarantee you won't pay anything extra": Message Blocked with a rewrite. Jason's abuse warnings and supervisor alert. Quality and ROI, WhatsApp Cost: confirmed savings apart from estimated | Composer cards; Audit Trail; Quality and ROI |
| D · Complex | Open Mei Ling's chat, leave and come back without replying: the struggle level rises and **Airis Can Help** offers the closest Gold Case, playbook and article | Airis column; Demo Control Center state; Agent Monitoring (as Rina K.) |

### Showing Governance

- **Audit Trail** button in any chat: every send, check, reveal and decision, newest first, with what checked it.
- **Event stream** in the Demo Control Center: every audit row and AI call since the run started, with correlation id and latency.
  Click a correlation id to see the whole trace of one request.
- **API Execution Status** in the Demo Control Center: calls, errors and latency per route, and AI calls with cost.
- **Settings**: as Chiew, read only with the reason. Switch to Rina K. to change one (for example Response Validation: relevance from
  Warning to Guidance), then show **Settings History** with the value before and after.
- **Masked fields**: click a masked NRIC before verification (refused), then after verification (shows for 3 seconds, one at a time, audited).

## 4. If Something Goes Wrong

| What you see | What to do |
| --- | --- |
| No customers arrive | Make sure you pressed **Go Available** in the Workbench. Then press **Reset** in the Demo Control Center and start again. If the terminal shows "the API refused the simulator's key", the API and the simulator hold different keys: remove `SIMULATOR_KEY` from `.env` (or give both the same value) and run `pnpm demo` again. |
| "Not available yet" in a panel | The API is still starting or stopped. Wait five seconds. If it stays, stop the terminal (Ctrl+C) and run `pnpm demo` again. |
| Send stays grey | Read the line above Send: the pause countdown, a warning to confirm with **Send Anyway**, or a hard stop to fix with **Use Rewrite**. This is the demo working. |
| The page looks stuck | Reload the browser tab. The state lives in the API, so nothing is lost. |
| A model call is slow or fails | Airis falls back on its rules; criteria that need a model show Not Assessed. Turn the model key off (remove it from `.env`) to stay on the Mock provider. |
| Anything else | Stop with Ctrl+C, run `pnpm demo` (it resets everything), sign in again. |

## 5. What Not to Claim

Be accurate with judges. These are true of this demo:

- It runs on simulated data in a demonstration build of Daisy and Airis, not on live Daisy.
- WhatsApp, Live Chat and Email are played by the local simulator. No message reaches Meta, a chat vendor or a mail provider.
- With the Mock provider, AI judgements are fixed rules and canned answers. Say "rule check" or "Mock provider" when that is what
  the card shows; the card labels each result's source.
- Social messaging is out of scope (planned for Q1 2027).
- What is complete, partial or not done is listed honestly in `10-feature-readiness-matrix.md`.
