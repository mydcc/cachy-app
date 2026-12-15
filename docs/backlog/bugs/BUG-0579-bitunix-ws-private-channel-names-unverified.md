---
id: BUG-0579
title: "Bitunix private WebSocket channel names are unverified and may be silently dead"
type: bug
status: done
priority: P1
area: exchange
assignee: opencode
branch: fix/bitunix-balance-channel
created: "2026-09-28"
milestone: none
editions: ["community", "pro", "private"]
data_class: none
adr: none
depends_on: []
---

# Verify the Bitunix private WebSocket channel names before trusting them

## Symptom

Cachy subscribes to the Bitunix private WebSocket with two channel names that
the vendor's documentation does not use:

```ts
// src/services/bitunixWs.ts:1185
const channels = ["position", "order", "wallet", "tp_sl"];
```

Bitunix documents `balance` and `tpsl` — no underscore in the first, no
underscore in the second. The two sets do not intersect.

If the vendor spelling is correct, the venue never matches the two
subscriptions, and:

- **no balance update ever arrives** through the socket, and
- **no TP/SL update ever arrives** through the socket.

Neither fails loudly. A silently unsubscribed channel produces no error, no
error-log entry, and no UI signal — the push simply never comes, and the code
falls back to whatever REST poll it already does. The result is a *degraded*
socket that looks healthy, not a broken one.

That matters most for TP/SL. A bracket-order TP/SL leg that attaches on the
venue and is never reported back leaves the trader believing they are
unprotected, or — worse — believing a stop moved when it did not.

## Evidence

**The disagreement, both sides quoted.**

Bitunix's own pages, `tpsl` and `balance`:

| Source | Channel name |
|---|---|
| `Tp Sl Channel` — Description | *"Channel name is `tpsl`"* |
| `Tp Sl Channel` — Push Parameters, `ch` row | *"Channel name: tpsl"* |
| `Balance Channel` — Push Parameters, `ch` row | *"Channel name: balance"* |

`docs/bitunix-api/08_websocket.md`, transcribed in PR #3709:

| Location | Channel name |
|---|---|
| Balance-Updates heading | `wallet` |
| Push Parameters `ch` row | `wallet` |
| Tp Sl heading, `ch` row, cross-reference | `tp_sl` |

**The reference is circular, and the code says so itself.** The justification
for keeping `tp_sl` as a channel separate from `order` is written into
`src/services/bitunixWs.ts:1181-1184` and cites the local mirror:

```ts
// "tp_sl" carries bracket TP/SL leg attach/detach as its own event,
// independent of "order" — Bitunix attaches the two legs to a resting
// order asynchronously and does not reliably echo both back on the same
// "order" push (docs/bitunix-api/08_websocket.md:294-326).
```

So the code cites the mirror, and the mirror was transcribed from the docs. No
artefact in the chain observes the venue. The prepare page publishes no
authoritative list of private channel names either, so nothing on the live
site corroborates `wallet` or `tp_sl`.

Worse, the citation has already gone stale. `08_websocket.md:294-326` pointed at
the TP/SL region when the comment was written; after the re-transcription in
PR #3709 that line range is the **Position Channel** section. The code now
cites a passage that says nothing about channel names at all. A citation like
this reads as a checked reference to the next reader whether or not anyone
re-checked it.

**What the prior looks like.** It tilts *toward* the code being right, and this
should be recorded before anyone "fixes" it. If `wallet`/`tp_sl` were wrong,
TP/SL and balance sync would have been visibly broken for every Bitunix user
since the feature landed. Nobody ships a silently-dead socket channel and
leaves it. The likelier origin is that the mirror was written from **working
traffic** rather than from the rendered doc pages, in which case the code is
carrying information the current docs have since lost.

That is an argument against editing the code. It is not evidence, and it is not
a substitute for one authenticated connection.

## Cause

Not a defect in any one artefact — a **missing verification step**. The channel
names were recorded once, from a source whose provenance is unknown, and then
treated as settled because they appeared in a local reference. The reference
gained authority by being written down, and the code gained authority by citing
the reference.

This is the mirror's general failure mode, documented in
[`docs/bitunix-api/12_doc_defects.md`](../../bitunix-api/12_doc_defects.md): the
set silently repaired vendor defects in both directions without marking them,
so transcribed text, local correction and invention are indistinguishable on
the page.

## Fix

**Do not change the code on the strength of the documentation.** Changing
`wallet` → `balance` and `tp_sl` → `tpsl` because a doc page says so risks
breaking a socket that works. Equally, do not leave it as is: the current state
is a money-adjacent silent-failure risk resting on an unverified string.

One authenticated WebSocket connection answers this. A Bitunix API key with
read permission is enough — no orders, no funds, no writes:

1. Connect to the private WebSocket endpoint and authenticate.
2. Subscribe to **both** spellings for both channels:
   `["position", "order", "wallet", "tp_sl", "balance", "tpsl"]`.
3. Read the venue's reply. Bitunix echoes a `subscribe` confirmation per
   channel; a channel it does not know should produce either a distinct error
   or no confirmation at all.
4. Whichever names come back confirmed are the live ones. Compare against
   `bitunixWs.ts:1185` and fix the code **only if** the venue disagrees.

If the venue accepts both spellings, record that in the mirror and close this
as a documentation question. If it accepts neither, the socket has been dead
and this becomes a P0.

**Then correct the mirror, marking the repair.** If the venue confirms the
vendor spelling, `08_websocket.md` is wrong and must be fixed *with a
correction note* — the set's house rule is "transcribe verbatim, mark every
repair", precisely so this kind of change stays visible to the next audit.

**Secondary, worth doing regardless:** break the circular citation. The comment
at `bitunixWs.ts:1181-1184` should not point at a mirror that points back at
it. Once the names are verified, it should cite the observed venue response.

## Live evidence (2026-12-13, dev.cachy.app 1.6.0-beta.674)

*Demonstrated*, credentialed, no order placed. The account holder
transferred 1 USDT Futures→Spot on Bitunix; a probe subscribed to all six
spellings on the authenticated private socket and listened for a push.

- **Login reply:** `{op:"login", data:{nonce, result:true}}` (preceded by
  `{op:"connect", data:{result:true}}`). No `event`/`code`/`msg` field —
  so the code's `event === "login"` check never fired and
  `subscribePrivate()` never ran. Second defect, same session.
- **Balance push:** `{ch:"balance", ts, data:{coin, available, frozen,
  isolationFrozen, crossFrozen, margin, isolationMargin, crossMargin,
  expMoney}}` arrived after the transfer; the UI available balance moved
  149.47 → 148.47 USDT (exactly −1.0). The vendor name `balance` is
  correct; `wallet` was wrong in code and mirror.
- **Subscribe acknowledgement:** none observed for any spelling (no
  per-channel confirm in 20 s idle). Whether explicit subscribe is
  required or the venue auto-subscribes after login is untested — the
  probe subscribed both spellings. The fix subscribes explicitly, which
  works either way. **Mandatory follow-up, must not be forgotten:**
  FEAT-0952 protocol B (no-subscribe phase, then explicit-only phase).
- **`tp_sl` vs `tpsl`:** no TP/SL event occurred (that needs an order,
  which needs the account holder's explicit permission). Still
  unverified. **Mandatory follow-up, must not be forgotten:**
  FEAT-0952 protocol A — the account holder opens the test order
  himself (confirmed willing 2026-12-13); the agent only observes.

## Live evidence II (2026-12-13, later session — both follow-ups closed)

*Demonstrated*, credentialed, agent placed no order. Cachy's own bracket
order path rejected every attempt (venue 10002, then proxy 502 — filed
as BUG-0953), so the account holder opened a small SOL position with a
TP bracket directly on Bitunix web UI. The probe listened on an
authenticated private socket in **no-subscribe mode** (the deployed app
also sends no subscribe — the login defect above), so any push arriving
proves auto-subscribe by itself:

- `balance` ×2, `order` CREATE→CLOSE, `position` OPEN→UPDATE — all
  pushed with zero explicit subscribe frames sent by probe or app.
  **Auto-subscribe proven** (FEAT-0952 protocol B; the no-subscribe
  phase was the test).
- `{ch:"tpsl", data:{event:"CREATE", status:"NEW", tpPrice, tpStopType,
  tpOrderType, …}}` — **the channel is `tpsl`**; `tp_sl` never matched
  (FEAT-0952 protocol A).
- The position stayed open across a browser-window close mid-test
  (BUG-0954: it appeared in History, not Positionen). When the holder
  closed it after the probe re-armed, the close frames **were**
  captured: `order` CREATE (reductionOnly), `balance`, `position`
  CLOSE, and `{ch:"tpsl", data:{event:"CLOSE",
  status:"SYSTEM_CANCELED", tpPrice, …, slPrice, slStopType,
  slOrderType}}` — both legs' fields in one frame. Still unobserved:
  `tpQty`/`slQty`, `tpOrderPrice`/`slOrderPrice` (marked as such in
  the mirror).

Fix updated in this item's PR: subscribe `tpsl` (dispatch/whitelist keep
`tp_sl` as legacy alias, like `wallet`), same test pattern as `balance`.

Fix in this item's PR: parse `{op:"login", data.result}` (fail-closed —
subscribe only on explicit `result:true`), subscribe `balance`, dispatch
and whitelist `balance` (`wallet` kept as legacy alias in dispatch/
whitelist only), tests for all three, mirror + quarantine corrected with
notes, circular citation replaced.

## Acceptance criteria

- [x] One authenticated Bitunix private WebSocket connection is opened and both
      channel spellings are subscribed
- [x] The venue's response is recorded verbatim in the bug for `balance`
      (push frame above; no subscribe ack observed). `tp_sl`/`tpsl` not
      triggered — see FEAT-0952
- [x] `subscribePrivate` corrected to the spelling the venue confirmed
      (`balance`); `tp_sl` likewise corrected to `tpsl` in Live
      evidence II, same PR
- [x] The fix is accompanied by tests asserting the subscribed channel
      names, the observed login-reply shape (success and `result:false`),
      and dispatch of a `balance` push to `updateBalanceFromWs`
- [x] `docs/bitunix-api/08_websocket.md` reflects the outcome with explicit
      correction notes (`balance`, login reply)
- [x] `docs/bitunix-api/12_doc_defects.md` records this item in the
      undeclared-repair table
- [x] The circular citation in `subscribePrivate` is replaced with the
      observed evidence / unverified status
- [x] `tp_sl` vs `tpsl` settled — venue name is `tpsl` (protocol A,
      holder-opened Bitunix-direct order, 2026-12-13; see Live evidence II)
- [x] Auto-subscribe vs explicit subscribe settled — venue auto-
      subscribes after login (protocol B, same capture: pushes with zero
      subscribe frames); explicit subscribe kept, works either way

## Links

- PR #3709 — the Bitunix fidelity audit that surfaced this
- [`docs/bitunix-api/08_websocket.md`](../../bitunix-api/08_websocket.md) —
  the mirror, both sides of the disagreement
- [`docs/bitunix-api/12_doc_defects.md`](../../bitunix-api/12_doc_defects.md) —
  the house rules this bug exists to enforce
- FEAT-0952 — recurring control of both venue doc mirrors; its
  protocols A/B executed the `tp_sl`/`tpsl` and auto-subscribe checks
  recorded above
- BUG-0001 — never guess an exchange's wire format for a call that moves money
