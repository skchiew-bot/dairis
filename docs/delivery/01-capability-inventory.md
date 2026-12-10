# 1. Capability Inventory

What the Daisy and Airis demonstration platform could already do **before** this work (baseline:
commit `c5f33d7` on branch `claude/quirky-brown-a188wd`, which is `main` at `5b5c274` plus 18 earlier commits for Live mode,
Articulate and Caira surveys), classified against the brief. The classification decides what was
reused, what was enhanced and what was built; nothing that worked was rebuilt.

Status key:

- **Available and Functional:** works today for every channel the brief names.
- **Available but Incomplete:** works, but not for every channel or case the brief names.
- **Available but Requires Enhancement:** works, but the brief asks for behaviour it lacks.
- **Not Available:** nothing exists.
- **Integration Required:** needs a connection to another system.

## 1.1 Interaction Platform (Daisy Role)

| Capability | Where | Status | Note |
| --- | --- | --- | --- |
| WhatsApp conversations | `routes/webhook.ts`, `chats/*`, simulator | Available and Functional | Webhook-shaped customer messages, agent replies, SSE events |
| Live Chat conversations | none | Not Available | Every chat was WhatsApp; no channel column |
| Email conversations | none | Not Available | Mailpit was used only for Caira surveys |
| Routing, slots, queue, Kept Warm | `chats/assign.ts`, `routes/agents.ts` | Available and Functional | Three slots for the demo agent, per world |
| Agent Workbench (inbox, conversation, Airis column) | `apps/web/src/screens/workbench` | Available and Functional | WhatsApp only |
| Send button cooldown | `chats/sendPause.ts` (`docs/send-pause.md`) | Available but Requires Enhancement | 30 s per chat, backend-enforced; no exceptions, no override, no effectiveness figures |
| Waiting for Agent or Customer switch | `chats/waiting.ts` (`docs/waiting-switch.md`) | Available but Incomplete | Two parties only; no internal or external dependency |
| Reminders and auto-close | `airis/reminders.ts` | Available and Functional | |
| Identity verification and masked reveal | `routes/chats.ts` reveal | Available and Functional | 3 s, one field, 403 before verification |
| Focus or activity signals | none | Not Available | No record of which conversation an agent was looking at |
| Event stream | `events/*`, `GET /v1/events` | Available and Functional | Contract-validated SSE |
| Audit trail | `audit/*`, `audit_events` | Available and Functional | Append-only; per-chat Audit Trail dialog |

## 1.2 Intelligence Engine (Airis Role)

| Capability | Where | Status | Note |
| --- | --- | --- | --- |
| Message Check (unconfirmed promise, unprofessional language) | `airis/check.ts` | Available but Requires Enhancement | Pass or block with rewrite; not the nine criteria of 5.6; no configurable governance |
| No Next Step check | `airis/nextStep.ts` | Available and Functional | Covers part of "contribution to resolution" |
| Articulator (writing for the customer) | `articulator/*` | Available and Functional | Readability and tone help, agent-invoked |
| Reply rules: greeting-only, waiting note, exceptions | `replies/rules.ts` | Available and Functional | WhatsApp queues only |
| Reply hold and merge | `replies/*` (`docs/reply-consolidation.md`) | Available but Requires Enhancement | Holds agent replies and merges them without the agent approving the merged text: the brief forbids a hidden collection bucket |
| WhatsApp cost dashboard | `routes/whatsappCost.ts`, Quality tab | Available but Requires Enhancement | Counts avoided messages; does not separate confirmed avoidance from estimated opportunity; rates in YAML only |
| Customer sentiment (nine moods) | `airis/engine.ts` | Available and Functional | No mood history |
| Gold Cases with two-person approval and versions | `gold/*` (`docs/gold-cases.md`) | Available but Requires Enhancement | No relevance score, no review date, no outdated-case protection beyond superseded versions |
| Resolution playbooks with step confirmation | `gold/*`, Airis column | Available and Functional | |
| Agent Brief (similar cases, playbook, article) | `gold/brief.ts` | Available but Requires Enhancement | Shown on request; not triggered by struggle |
| Effort to Resolution | none | Not Available | Only message times and close reason |
| Agent struggle detection | none | Not Available | |
| Customer burst detection | none | Not Available | |
| Pending party detection from message text | none | Not Available | |
| Monitoring dashboard of agent activity | none | Not Available | Quality and ROI reported after the interaction only |

## 1.3 Platform and Governance

| Capability | Where | Status | Note |
| --- | --- | --- | --- |
| AI providers: Mock (offline), OpenAI, Anthropic | `ai/*` | Available and Functional | Fallback to Mock when a key is missing |
| AI token and cost tracking | `ai_usage`, Quality and ROI | Available and Functional | |
| Prompt versions in the AI log | none | Not Available | Model recorded; prompt version not |
| Correlation ids | none | Not Available | |
| API latency monitoring | none | Not Available | |
| Role-based access | Gold Case permissions only | Available but Incomplete | Settings changeable by any signed-in person |
| Configuration management | `settings` table, audited | Available but Incomplete | No change history view |
| Privacy controls | masking, redaction in audit and AI prompts | Available and Functional | |
| Isolated synthetic data | `packages/scenarios` validation | Available and Functional | Unissued NRIC codes, 000 phone block |
| Live Daisy, Meta WhatsApp, ticketing | none | Integration Required | Out of scope until approved (`CLAUDE.md`) |
| Demo control center | presenter menu in the Workbench | Available but Incomplete | No scenario sets, customer view or event stream |
