# 2. Gap Analysis

Each requirement of the brief, its status at the baseline (see `01-capability-inventory.md`), the
gap, and the decision: **Reuse** (works, no change), **Enhance** (extend what exists) or
**Build** (nothing to extend). Where it was built and how it was tested is in
`10-feature-readiness-matrix.md`.

Channels: E = Email, L = Live Chat, W = WhatsApp.

## 2.1 Behavioural Intelligence (5.1, 5.2)

| Requirement | Channels | Status Before | Gap | Decision |
| --- | --- | --- | --- | --- |
| Focus time per interaction | E L W | Not Available | No focus signal at all | Build: Workbench collector, `focus_signals`, focus sessions in the API |
| Focus sessions (start, end, reason) | E L W | Not Available | | Build |
| Focus switching | E L W | Not Available | | Build: switches per agent and hour |
| Focus without response | E L W | Not Available | | Build: each session marked responded or not from the API's own send records |
| Observed focus kept apart from confirmed activity | E L W | Not Available | | Build: active seconds only from audited actions and typing |
| Effort to Resolution breakdown, no double counting | E L W | Not Available | Message times only | Build: one partition of elapsed time per interaction |
| Prolonged focus is not evidence of poor performance | E L W | n/a | | Build into the struggle rule: focus alone never raises a level |
| Email and Live Chat as channels | E L | Not Available | Every chat was WhatsApp | Build: `chats.channel`, Live Chat webhook, inbound email, simulator routes |
| Monitoring dashboard and report | E L W | Not Available | Quality and ROI after the fact only | Build: Agent Monitoring screen and CSV report |

## 2.2 Conversation Pacing (5.3)

| Requirement | Channels | Status Before | Gap | Decision |
| --- | --- | --- | --- | --- |
| Disable Send after a successful send | L W | Available | WhatsApp only | Enhance: Live Chat too; never Email |
| Default 30 s, independent per conversation | L W | Available | | Reuse |
| Encourage attending to others; show remaining time | L W | Available | Countdown only | Enhance: the pause line names the customer waiting longest |
| Authorized configuration | L W | Incomplete | Any signed-in person could change it | Enhance: `settings.manage` permission, audited history |
| Controlled exceptions | L W | Not Available | | Build: override with reason; essential messages bypass |
| Backend enforcement | L W | Available | | Reuse (409 from the API) |
| Never delay urgent or essential messages | L W | Not Available | | Build: payment, legal, link and document exceptions go out at once |
| Whether agents move to another conversation during the cooldown, and whether attention spreads | L W | Not Available | | Build: cooldown effectiveness figures from focus sessions and messages |

## 2.3 Pending Party (5.4)

| Requirement | Channels | Status Before | Gap | Decision |
| --- | --- | --- | --- | --- |
| Awaiting agent or customer | E L W | Available | | Reuse the waiting switch |
| Awaiting internal investigation | E L W | Not Available | | Enhance the switch: third state |
| Awaiting external dependency | E L W | Not Available | | Enhance the switch: fourth state |
| Real-time detection | E L W | Incomplete | Rule and manual only | Build: detection from the agent's message ("I have escalated this to our billing team") |
| Waiting time attributed to the correct party | E L W | Not Available | | Build: wait spans per party in Effort to Resolution |

## 2.4 Customer Message Burst (5.5)

| Requirement | Channels | Status Before | Gap | Decision |
| --- | --- | --- | --- | --- |
| Detect consecutive customer messages | L W | Not Available | | Build: burst per chat, shown in the inbox and conversation |
| Prevent premature responses without unnecessary delay | L W | Not Available | | Build: one warning per burst while the customer is still typing, Send Anyway always allowed |

## 2.5 Contextual Response Validation (5.6)

| Criterion | Status Before | Gap | Decision |
| --- | --- | --- | --- |
| Relevance | Not Available | | Build: topic-word rule plus model check |
| Completeness | Incomplete | No Next Step covers one part | Build: rule (unanswered customer questions) plus model |
| Accuracy | Not Available | | Build: rule against scenario facts plus model |
| Redundancy | Incomplete | Greeting-only rule, WhatsApp only | Enhance: near-repeat rule on every channel |
| Professionalism | Available | Message Check | Reuse as a criterion |
| Compliance | Incomplete | Sensitive data rule | Enhance: sensitive data plus abuse and legal phrase lists |
| Unauthorized commitments | Available | Message Check (unconfirmed promise) | Reuse as a criterion |
| Survey-rating solicitation | Not Available | | Build: phrase rule |
| Contribution to resolution | Available | No Next Step | Reuse as a criterion |
| Guidance, warning or hard stop per configurable governance | Incomplete | Block only | Build: per-criterion governance setting |

## 2.6 Message Optimization (5.7)

| Requirement | Channels | Status Before | Gap | Decision |
| --- | --- | --- | --- | --- |
| Identify unnecessary or fragmented responses | L W | Available | WhatsApp only | Enhance: Live Chat too |
| Recommend consolidated responses | L W | Incomplete | Merged automatically | Enhance: advice with a recommendation |
| No hidden message collection bucket | L W | Conflict | The hold collected replies and merged them | Enhance: Recommend mode (nothing held) is the default; the hold remains a switchable option |
| No unauthorized AI reconstruction | L W | Conflict | Merged text sent without approval | Build: substantive rewrites need the agent's choice |
| Preserve facts, conditions and commitments | L W | Not Available | | Build: preservation check refuses a recommendation that drops one |
| Retain originals, recommendations and finals | L W | Incomplete | Originals and final kept | Enhance: advice rows linked by advice id |
| Confirmed avoidance vs estimated opportunity | W | Not Available | One number | Build: savings split |
| Configurable rates and billing rules | W | Incomplete | YAML only | Build: WhatsApp Rates setting |

## 2.7 Struggle Detection (5.8)

| Signal | Status Before | Decision |
| --- | --- | --- |
| Repeated focus without response | Not Available | Build |
| Excessive focus vs comparable cases | Not Available | Build: median of comparable ended cases, else a configured baseline |
| Repeated switching | Not Available | Build |
| Prolonged preparation | Not Available | Build: long compose without sending |
| Increasing customer frustration | Incomplete (current mood only) | Enhance: mood history and a rising-trend signal |
| Unresolved customer questions | Not Available | Build |
| Knowledge gaps | Not Available | Build: from validation accuracy or completeness flags and Articulator use |
| Proactively trigger assistance | Incomplete (Agent Brief on request) | Enhance: an assistance offer when the level rises, with feedback |

## 2.8 Gold Case Intelligence (5.9)

| Requirement | Status Before | Decision |
| --- | --- | --- |
| Similar resolved cases, approaches, articles, playbooks | Available (Agent Brief) | Reuse |
| Step-by-step guidance | Available (playbook items) | Reuse |
| Approval governance and version control | Available (two-person rule, versions) | Reuse |
| Relevance assessment | Incomplete (strong match or none) | Enhance: relevance score and reasons |
| Protection against outdated resolutions | Incomplete (superseded versions hidden) | Enhance: review date; a case past it is never recommended |

## 2.9 Platform, Demo and Governance (6, 7, 8, 10)

| Requirement | Status Before | Decision |
| --- | --- | --- |
| API-first: Daisy events, Airis decisions | Available | Reuse; every new behaviour is a route or event in `packages/contracts` |
| Scenario sets A to D (Email, Live Chat, WhatsApp, Complex) | Incomplete (WhatsApp run only) | Build: scenario sets played by the simulator |
| Demo Control Center | Incomplete (presenter menu) | Build: `/demo` |
| Correlation ids | Not Available | Build |
| Behavioural audit trails | Available | Enhance with focus, pacing and validation actions |
| AI decision logging | Incomplete | Build: validation and assistance decisions with rule version, provider, model, prompt version |
| Prompt and model versions | Incomplete (model only) | Build: prompt version per AI call |
| Human approval records | Incomplete (Gold Cases only) | Enhance: optimization approvals |
| RBAC | Incomplete | Enhance: settings, monitoring and demo permissions |
| Configuration management | Incomplete | Enhance: settings history |
| API latency monitoring | Not Available | Build |
| Live Daisy, Meta WhatsApp, ticketing | Integration Required | Not connected: forbidden until approved |
