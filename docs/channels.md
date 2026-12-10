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
