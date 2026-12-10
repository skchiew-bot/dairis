# Channels: Accounts, Adapters and the Common Inbound Message

Started 11 Dec 2026 on branch `platform/channels`. The APICTA demo on `main` is untouched. This is the first step from demo to real platform: the simulator is replaced by channel connectors.

## Decisions

- Every connected channel is a **channel account** (`ChannelAccount` in `packages/contracts`): a WhatsApp number, a mailbox, a web form or a live chat widget. Several of each can run at once, on different providers.
- Every inbound message becomes one **common message** (`InboundMessage`). The workbench and Airis only see that shape, with the account id and channel on it.
- Each reply leaves through the same account it came in on.
- A WhatsApp account names its **provider adapter** (`simulator`, `meta_cloud`, `ada`). Each adapter owns its payload format, request verification, outbound calls, status callbacks and template rules.
- **Web forms post straight into Daisy** and create the chat or ticket, with each field saved as data. No email step.
- **Every web form makes the customer choose how to be reached back**, from the channels Daisy supports (`ReplyChannel`). There is no "no preference" option. The form also takes the matching contact detail and the customer's consent to be contacted that way. The list is not fixed: a reply channel is the id of a registered, reply-capable connector, so adding LINE, KakaoTalk or another connector makes it available to forms. Each form is configured with the reply channels it offers, picked from the registered connectors. The API refuses a channel that is not registered, not enabled, or not offered by that form. If a delivery on the chosen channel fails, the case shows the failure to the agent instead of silently switching channel.
- **Every web form also asks how the customer wants to be notified** (case received, updates, resolved, survey). Notifications are messages only (WhatsApp, SMS, email, LINE and so on), never a voice call. This is separate from the reply channel and can be one or several channels, each with its own contact detail (`notifyVia`). The form can pre-fill it as "same as above". A form offers `notifyChannels`, which defaults to its reply channels. The customer's choices are saved on the case and respected by every automated message.
- Secrets never sit on an account. An account holds a `secretRef` that names the secret in `.env` or the secret store.
- Social channels (Facebook, Instagram, X, LinkedIn) come later as more adapters, using the Suara design.

## Decisions Added 11 Dec 2026 (Later)

- **Daisy is rebuilt here.** The new platform does not connect to the old production Daisy. It owns its customers, cases and tickets. The channel layer feeds straight into it.
- **Web forms create cases** (confirmed).
- **One pipeline in and out.** A message follows the provider's rules on the way in and on the way out, and the flow builder is built around those rules. Every outgoing message, whether a flow, the AI or an agent wrote it, goes through one **outbound policy check** for its channel account before it is sent. For WhatsApp (Meta) the check covers: the 24-hour customer service window, approved template messages outside it, opt-in and consent on record, the account's messaging limits and quality rating, and Meta's rules on automated and AI replies. A message that fails the check is not sent. It is turned into the allowed alternative (for example a template) or held for a person, and the reason is audited.
- **The flow builder knows each channel's limits.** Each adapter declares what its channel allows (free-form text, templates, window length, media types, length limits). The flow builder reads this when a flow is edited and published, so a flow that would break a provider rule, such as free text to a WhatsApp customer outside the window with no template fallback, is flagged before it can go live.
- **Real traffic and the APICTA demo stay apart.** Where the platform lives (a new repo from a frozen demo tag, or this branch) is still to be decided.

- **Message consolidation with a readability check, for every provider that charges per reply.** The outbound pipeline merges quick follow-ups into one message (the demo already does this for agents: `docs/reply-consolidation.md`, `docs/send-pause.md`), and the flow builder uses the same rules for flow and AI messages. Cost is only half the reason. **Customer experience wins over cost:**
  - A merged message must stay easy to read on a phone. Each channel has a readability limit (length and lines), set in the channel account's settings. WhatsApp's own maximum is a hard ceiling, not a target, and the default limit is far below it. The default numbers are to be calibrated with real conversations.
  - If merging would pass the limit, the pipeline does not send one long block. It sends a short set of ordered messages, or asks the Articulator to tighten the text, or lets the flow ask one question at a time. It never drops content just to save a message.
  - The flow builder checks this when a flow is edited: it flags a message step that is too long, and several send steps in a row that could be one short message.
  - Reports show both sides: messages saved, and experience (average message length, how often customers ask for the same thing again, drop-off after a long message).
  - Providers that do not charge per reply still get the readability check.

- **Every recommendation is tracked, and so is what it saves.** The consolidation check, and any other cost or experience recommendation the flow builder makes, is logged from the moment it is raised. This follows the demo's intervention log (`docs/reply-consolidation.md`):
  - **Raised:** what was recommended, where (flow, step, channel account, provider), and the potential saving.
  - **Outcome:** accepted, declined (with the reason if given), auto-applied by a rule, or expired.
  - **Saved:** for each accepted or auto-applied recommendation, the **messages prevented** (messages that would have gone out individually, minus the messages actually sent) and the **cost saved** (messages prevented at that provider's rate for the account). Only messages that actually would have been charged are counted.
  - **Potential and realised are kept apart.** A recommendation that is raised but not accepted shows as potential. It becomes realised only when it takes effect and real traffic proves it. A flow change is measured from live runs, not from the estimate.
  - **Experience is tracked next to savings,** so a saving that hurt the customer is visible (message length, repeat questions, drop-off).
  - **Reports** show raised, accepted and declined counts, messages prevented, cost saved, and the experience figures, by period, flow, channel account and provider, with a list of the recommendations behind each number.

- **Customer verification is the client's choice, per flow** (design notes; the research behind it is still running).
  - **Who does it:** the flow does it automatically, or the agent does it by hand in the console. A flow that sends an OTP costs money, so the client opts in or skips it for each flow.
  - **What the client misses by skipping:** the observatory tracks manual versus automated verification (handling time, cost, risk, outcomes), so the client can see whether automation would pay off over time.
  - **Where the answer is checked:** against the client's own system through an API, or through RPA where there is no API, using the client's business rules.
  - **How much is compared** (`VerificationMatch`): the full value, only the first N characters, or only the last N (for example the last 4 of an ID or the first 6 of a card). The client sets N. The API or RPA result is cut to the same part before comparing, and the full value is never shown to the customer or stored in the chat.
  - **How strictly:** capital and small letters must match or not; symbols such as `'`, `-` and `/` must be typed as stored or are ignored; spaces count or are ignored; accents match plain letters or not. Names with symbols are the reason these are separate settings.
  - **Records:** every verification is audited with the method, the rule used and the result, and the verified flag is passed on to later flows.

- **Attachments are read where the client chooses** (`AttachmentPolicy`), set per flow with a client default above it.
  - **Route:** `local_only` (the file never leaves the client's own environment: an AI farm running Ollama or another locally hosted model), `local_first` (local, with an external fallback only if the client allows it), or `external_only` (an external AI provider).
  - **Personal data stays local.** With `piiAlwaysLocal` on, an attachment found to hold personal data is read locally whatever the route says, and never falls back to external.
  - **Tasks:** malware scan, read text (OCR), classify, extract fields, summarise, check validity. The flow picks which run.
  - **Limits:** allowed file types and a size cap are checked before any AI sees the file.
  - **Endpoints are named secrets,** never addresses or keys on the flow.
  - **Result:** the output comes back into the flow as variables and onto the case (`AttachmentResult`), with the confidence and whether personal data was found. Low confidence or a failure hands the item to a person. Every result records which route handled it, and the audit trail keeps it.
  - **Fits the existing farm design:** the data warden sits after Airis, sends attachments and personal data to the farm, and workload management picks a free machine and the model that tested best for that file type. This is not in the repo yet.

- **A data warden node the client can place in a flow** (`DataWardenConfig`). It sits wherever a message, image or file may go to an AI, and decides by the client's rules:
  - **Where it goes:** the local farm, an external AI provider, blocked, or held for a person. Rules look at the kind of content (text, image, file), whether personal data was found, and labels. The first matching rule wins, and the client sets the default.
  - **Masking, mandatory or not.** When masking is mandatory, personal data in **text** is replaced with tokens such as `[NRIC_1]` before it leaves, and the tokens are put back in the answer. The client picks built-in kinds (NRIC, passport, phone, email, card, bank account, address, name, date of birth) and adds their own patterns. The client also writes a **guidance prompt** that the local model uses to find anything else to mask and how to treat the content. It is plain text and is never run as code. Client scripts are not accepted in version 1; if ever allowed, they would run only in a sandbox with no network.
  - **Images and files cannot be reliably masked.** If masking is mandatory and an image or file is headed for an external provider, the data warden **always raises a visible warning**, in the flow editor when the flow is edited and published, and at run time, and it is audited. The client chooses what happens next: send it to the local farm instead (the default), block it, hold it for a person, or allow it after the client has confirmed in writing that unmasked content may leave.
  - **The audit shows what happened without showing the data:** where each item went, whether it was masked, the counts per kind, and any warning. Masked values and the token map are held securely for a short time only.
  - The attachment policy above sets the tasks and limits; the data warden is the node that decides the route for each item.

## Found in the current webhook

`POST /v1/channels/whatsapp/webhook` answers 404 for any number that is not already a customer. A real channel must find or create the customer from the sender. This is the first behaviour to change.

## Build Order

1. Contracts (done): `ChannelAccount`, `InboundMessage`.
2. A `channel_accounts` table (`schema.ts` and `ddl.ts`), a settings screen, and audit on every change.
3. One `ingest(InboundMessage)` function pulled out of the webhook: find or create the customer, find or open the chat, store the message, assign, tell Airis.
4. WhatsApp adapters: simulator (keeps the demo working), Meta Cloud, then ADA once their API docs arrive.
5. Outbound sending through the account's adapter.
6. Email in and out, with threads kept by the Message-ID headers.
7. Web form intake.
8. The flow builder between connectors and the workbench, reusing the DAISY flow builder design.

## Open

- ADA's inbound webhook format, send-message API, authentication and status callbacks are needed for the ADA adapter.
- `CLAUDE.md` forbids connecting to live Daisy, WhatsApp or real customer data. Before any real connection, that rule needs the owner's approval to change on this branch.
