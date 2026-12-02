# WhatsApp transport decision

> Plan Phase 4 §8.1: *"Select and document the provider before implementing it.
> The adapter must isolate library-specific behavior."* This document is that
> decision record. It is written **before** any adapter code, and it is the
> input to `src/providers/whatsapp/`.

**Status:** decided — **Baileys, on a dedicated number** (operator, 2026-11-28).
**Constraint from the spec:** do not assume a WhatsApp library; respect platform
rules on messaging windows, templates, and recipient permission.

---

## 1. What the adapter has to satisfy

[`src/providers/contracts.ts`](../../src/providers/contracts.ts) already fixes the
shape. A real adapter must provide:

```ts
interface MessagingProvider {
  readonly meta: { name; mode: 'production'; simulated: false };
  sendMessage(input: OutgoingMessage): Promise<SendMessageResult>;   // sent | failed | uncertain
  queryMessage(providerMessageId: string): Promise<SendMessageResult | null>;
  onMessage(handler: (m: IncomingMessage) => void): void;
  getConnectionStatus(): Promise<{ status: 'connected' | 'disconnected' }>;
}
```

Three consequences that drive the choice:

1. **`uncertain` must be real.** `MessageDispatchService` already survives a
   provider that cannot confirm delivery: it records `uncertain`, schedules a
   `reconcile_send`, and refuses to blind-retry. The adapter must report
   ambiguity honestly rather than pretending a send succeeded.
2. **`queryMessage` needs a lookup.** Cloud API can fetch a message by id;
   Baileys cannot — it must derive the outcome from its local store or return
   `null`, and then reconciliation has to lean on delivery receipts.
3. **`simulated: false` is load-bearing.** The registry rejects a production
   bundle containing a simulated provider, and vice versa.

---

## 2. The options

| | **Cloud API** (official) | **Baileys** (unofficial) | **whatsapp-web.js** (unofficial) |
|---|---|---|---|
| What it is | Meta-hosted API; you send HTTP, receive webhooks | TypeScript WebSocket implementation of the WhatsApp Web protocol | Puppeteer driving the real WhatsApp Web page |
| Account needed | Meta business portfolio + WhatsApp Business Account + dedicated number | Any WhatsApp account, linked as a device by QR / pairing code | Same, by QR |
| Runtime cost | none locally | ~200 MB, Node ≥ 20 | ~400 MB (Chromium), Node ≥ 18 |
| Latest release (Nov 2026) | n/a (versioned by Meta) | v7.0.0-rc14 (Jul 2026); v6.7.24 stable; v7 in RC since Sep 2025 | v1.34.7/1.34.8 (2026) |
| Licence | Meta terms | MIT *(libsignal dep. is GPLv3 per the rc11 notes)* | Apache-2.0 |
| First message to a stranger | **Only an approved marketing template** (Meta requires opt-in for marketing templates) | Free-form, as from a normal phone | Free-form, as from a normal phone |
| Ban risk | None for compliant use | Account ban / device-link restriction — highest for cold outbound | Same |
| Inbound delivery | Webhook → needs a **public HTTPS URL** | Local socket, no inbound port | Local, no inbound port |
| `queryMessage` | Supported | Not directly | Not directly |
| Test story | Auto-created test WABA + test number, relaxed limits | Real number, real (small) ban exposure | Same |

Sources: Meta template/customer-service-window docs, WhatsApp Business Policy,
Twilio and Meta pricing notices (Oct 2026), Baileys releases, whatsapp-web.js
docs, and three 2026 library comparisons.

---

## 3. What the actual constraint is

The product's premise — a CSV of businesses, contacted **without prior contact**
— is the pattern WhatsApp polices hardest, but not by asking for a consent
checkbox.

**Consent is not a gate on sending.** A normal WhatsApp account messages any
number it has, first contact included; that is how small businesses have always
used it. Opt-in is a **Cloud API** rule: outside the 24-hour customer-service
window only an approved template may be sent, and Meta requires opt-in for
marketing templates. It is a limitation of the *official* route, and it is why
that route cannot carry this app's free-form outreach text (§5) — not a
precondition the Baileys route has to satisfy.

What is actually at stake on an unofficial client:

- **Account restriction, not a policy check.** WhatsApp's help centre says an
  unofficial client can suspend the account, and Baileys' own disclaimer says
  the same. There is no inspection that fails at send time; the failure mode is
  blocks and reports accumulating until the number is restricted.
- **Volume is the trigger**, which is why the pacing in §7.1 exists: a 500-row
  CSV at one message per second is a very different risk from ten per minute.
- **Opt-out is handled in code**, not by the provider: Phase 3 already suppresses
  a recipient permanently the moment they ask to stop, and the pipeline never
  re-contacts a suppressed number.

So the honest framing is: this transmits fine, and the number carries restriction
risk in proportion to how many recipients block it. That risk is the operator's
to accept — it is recorded here and in `IMPLEMENTATION_PROGRESS.md` rather than
buried in a code comment.

---

## 4. Fit with this codebase

| Requirement | Cloud API | Baileys | whatsapp-web.js |
|---|---|---|---|
| Runs on this machine without Docker | ✅ | ✅ | ⚠️ needs Chromium download (~300 MB) |
| No public inbound URL | ❌ needs a tunnel for webhooks | ✅ | ✅ |
| Matches Node 24 / ESM | ✅ HTTP + webhooks | ✅ | ✅ |
| Maps cleanly onto `uncertain` / `queryMessage` | ✅ best | ⚠️ receipts only | ⚠️ receipts only |
| Survives a dependency update without re-linking | ✅ | ⚠️ session may need re-QR | ⚠️ session may need re-QR |
| Passkey-linked accounts (from 19 Oct 2026) | ✅ | ❌ not supported | ❌ unfixed |

The local-first design (§D-02: the app runs on a persistent host) already
implies a tunnel would be an extra moving part for Cloud API — but webhooks can
also be **polled**: `queryMessage` plus a periodic template/status pull is not
enough for *inbound* messages, so Cloud API genuinely needs the tunnel.

---

## 5. Decision

**Baileys, on a dedicated number — chosen by the operator on 2026-11-28.** The
reasoning below is kept because it is why the choice is defensible. The caveat
stands: an unofficial client is outside WhatsApp's terms, and the operator
accepts the number's restriction risk.

Reasons, in order of weight:

1. **Cloud API cannot send what this app already sends.** Outside a 24-hour
   customer-service window only an *approved template* may be sent, and template
   review rejects arbitrary promotional prose. `DEFAULT_OUTREACH_TEMPLATE` in
   `src/config/outreach.ts` is exactly that prose. Cloud API would move the
   message text out of the config file and into WhatsApp Manager as a Meta asset,
   with only `{{1}}`-style parameters left to vary per business. That is a
   redesign of the outreach model, not an adapter swap.
2. **Cloud API needs a public inbound URL**; this app is local-first on Windows
   with SQLite (§D-02), so it needs a tunnel that must stay up for every reply.
3. **Baileys fits the host**: one MIT dependency, Node ≥ 20, ~200 MB, no browser,
   no account beyond the number itself.

Mitigations if Baileys is chosen (non-negotiable, they are cheap now and
impossible to add after a ban):

- a **dedicated number**, never the operator's personal one;
- per-recipient and per-number token buckets (§7.1), so a 500-row CSV cannot
  become a 500-message burst;
- immediate opt-out suppression — already built and tested in Phase 3;
- a documented acceptance of risk in `IMPLEMENTATION_PROGRESS.md`, plus
  `completion_missing` / restriction monitoring, because the failure mode is the
  number silently losing the ability to link devices.

**Choose Cloud API instead** if first contact must happen on the official route
(sign-up form, inbound enquiry, existing customer, or a number with template
approval). Then the system needs
template storage, template approval status, and window tracking — a deliberate
change to the outreach model, planned as its own step. `queryMessage` and the
`uncertain` → `reconcile_send` path already exist for that adapter, so the
switch stays one file plus config.

`whatsapp-web.js` is not recommended either way: Chromium weight, no functional
advantage over Baileys for this workload, and the same terms exposure.

---

## 6. Decisions taken

| Question | Answer |
|---|---|
| Cloud API or unofficial library? | **Baileys** — the only option that can send the existing free-form outreach text from a local host |
| Which number? | A **dedicated** number, linked as a device. Never the operator's personal number |
| Acceptable volume? | `WHATSAPP_SENDS_PER_MINUTE=10` by default, plus a 60 s per-recipient cooldown and a 30 s send timeout |
| Is opt-in required to send? | **No.** Consent is a Cloud API template rule, not a gate on a normal account (§3). Opt-out is enforced in code: a "stop" reply suppresses the recipient permanently (Phase 3) |
| What is the accepted risk? | Account restriction if recipients block or report. Mitigated by pacing (§7.1), a dedicated number, and suppression — not removable |

The pipeline itself still runs with the simulated provider: the classifier,
agent, and deployment adapters arrive in later phases, so `APP_MODE=production`
correctly refuses to boot (§8). No real message is sent by accident.

---

## 7. Adapter plan (independent of the choice)

Both adapters share these, so they can be built now:

1. `src/providers/whatsapp/rate-limit.ts` — token-bucket per recipient and per
   number, so a CSV cannot become a burst. Required by plan §8.3.
2. `src/providers/whatsapp/normalize.ts` — provider payload → `IncomingMessage`;
   provider-specific types never leave this directory.
3. `src/providers/whatsapp/provider.ts` — the chosen adapter, plus a
   `connection` state that `getConnectionStatus()` reports and
   `/health` can surface.
4. `src/config/env.ts` — new keys, validated at boot, absent by default so
   simulation stays the default.
5. `registry.ts` — the production bundle is assembled **only** when the required
   keys are present; otherwise boot fails with `ConfigError` (never a fallback).
6. Tests: adapter unit tests against a fake transport; one real send to a
   controlled number, including a forced timeout to exercise `uncertain` →
   `reconcile_send`.

---

## 8. Implementation as built

| Piece | File |
|---|---|
| Adapter | `src/providers/whatsapp/baileys.provider.ts` — `BaileysWhatsAppProvider` |
| JID and payload normalisation | `src/providers/whatsapp/normalize.ts` |
| Pacing | `src/providers/whatsapp/rate-limit.ts` — `SendRateLimiter` |
| Env-to-adapter factory | `src/providers/whatsapp/index.ts` |
| Production assembly | `src/providers/production.ts` — names the missing adapters instead of falling back |
| Operator CLI | `scripts/whatsapp.ts` — `npm run whatsapp:link` / `:status` / `:send` |
| Config | `src/config/env.ts` — `WHATSAPP_*` keys, all defaulted so simulation stays the default |

**Send outcomes** — the part that matters more than the transport:

| Situation | Result | Consequence |
|---|---|---|
| WhatsApp returned a message id | `sent` | Business advances; recipient cooldown starts |
| Provider refused (400/401/403/404/…/410) | `failed` with `recipient_rejected` | Safe to retry: nothing was delivered |
| Local timeout with no id yet | `uncertain` with a `wa_…` correlation id | `reconcile_send` runs; the real id is attached if the promise resolves later |
| Network/protocol error (408, 428, 5xx) | `uncertain` with `send_error` | Reconciled, never re-sent |
| Rate limiter refused | `failed` with `rate_limited` | Retried later by the task policy |
| Not linked / disconnected | `failed` with `not_connected` | Nothing was transmitted |

`queryMessage()` is a **local** lookup: WhatsApp has no "did you deliver this?"
API. It answers from sends this process made plus delivery receipts
(`messages.update`, status ≥ 2), and returns `null` for anything unknown so
reconciliation waits instead of guessing. The cache is in-memory on purpose —
after a restart an uncertain message stays unresolved rather than duplicate.

**Inbound handling**: only `messages.upsert` with `type: 'notify'`, never our
own messages, never groups/broadcasts/channels, never media without a caption.
Everything else is logged at debug with a reason (`from_me`, `group`, `broadcast`,
`no_text`, `no_sender`) and dropped. A handler failure is logged, never allowed
to kill the socket.

**Linking had two defects, both fixed and covered by tests:**

- The pairing code was requested immediately after `makeWASocket`, before the
  socket was live. The request goes through `sendNode` → `waitForSocketOpen`,
  which throws `Boom('Connection Closed', statusCode 428)`; the CLI printed that
  and exited with no QR. The code is now requested on the first QR event, once
  (D-41).
- Nothing reconnected. Baileys never reconnects on its own, so an idle 428 or the
  515 `restartRequired` that follows a successful pairing ended the flow while
  `waitUntilConnected` sat until its timeout. The adapter now replaces the socket
  with exponential backoff for 408/428/500/503/515 and stops on logout (D-42).
- A half-written `creds.json` from the aborted attempt then failed every retry
  with `401 Connection Failure` before a QR was even requested — verified by
  probing a copy of it, and reproduced by seeding one. `whatsapp:link` now
  discards credentials whose `registered` flag is false on startup (D-43), so an
  interrupted pairing heals on the next run instead of poisoning it. `--fresh`
  remains for forcing a reset of a registered device.
- Disconnect reasons were logged as structured JSON, which put the only
  actionable field (the status code) out of an operator's reach. The CLI's
  operator logger now prints them as a sentence, and a 401/403/411/428/515
  legend is printed when linking times out.

**Verification performed** (2026-11-28):

- 26 adapter tests — `tests/providers/` — all passing, including timeout →
  uncertain → late id, definite refusal vs ambiguous error, burst limiting,
  inbound normalisation, receipt confirmation, handler failure.
- Live socket: `makeWASocket` connected to WhatsApp, requested registration, and
  delivered a QR payload to `onQr`; `waitUntilConnected(15s)` timed out and
  reported `disconnected`, which is the correct state for an unlinked device.
- Real socket through the CLI: with an empty auth directory the adapter printed
  a `2@…` QR payload; replaying it through the probe on a copy of the aborted
  credentials reproduced `401 Connection Failure` and no QR, which is the failure
  the operator saw.
- No real message was sent: linking requires scanning that QR with the dedicated
  handset, which only the operator can do.

**Still undone**: `APP_MODE=production` refuses to boot because the classifier,
agent runner, and deployment adapters do not exist yet. That is deliberate
(§5 of `IMPLEMENTATION_PROGRESS.md`, D-36).
