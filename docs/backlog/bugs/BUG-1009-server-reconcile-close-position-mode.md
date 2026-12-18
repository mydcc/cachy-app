---
id: BUG-1009
title: Order route cannot check a Bitunix close's claimed position mode against the account
type: bug
status: specced
priority: P2
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: none
depends_on: [BUG-1005]
---

# BUG-1009 — Order route cannot check a Bitunix close's claimed position mode against the account

## Symptom

The server half of BUG-1005. `assertBitunixPlaceOrderCloseContract`
(`src/utils/exchange/bitunixBodies.ts`, called from `executeOrder` in
`src/utils/server/venues/bitunix.ts`) checks a close's `reduceOnly`
against the `positionMode` the Cachy payload claims, without knowing the
account's actual mode. The client gate reconciles the claim since
BUG-1005; the route still trusts it.

## Evidence

**Derived** from the code at HEAD:

- `executeOrder` receives a `PresignedEnvelope`, the payload and the
  client-signed `venueBody`; per FEAT-0405 A5 "nothing here signs", so
  the route cannot issue its own signed account read.
- No order-route action reads the account's position mode before a
  `place-order`.

## Cause

The route has no trustworthy source for the actual mode: only the
client can sign a read of it.

## Fix

Open question — needs a human decision, because each option changes
what happens to a close when the check cannot run:

- **A. Accept the client gate as the boundary (recommended).** The
  payload and the gate run in the same client; a server check only adds
  protection against a modified client, which could also forge the
  extra read. Document the boundary in the route and close this item.
  Money: no new way to block a close.
- **B. Second presigned envelope.** The client presigns an account read
  with each Bitunix close; the route reads the mode, compares it with
  the claim and refuses on mismatch or failed read. Money: a failed or
  slow read refuses a risk-reducing close (exposure stays open), plus a
  signing-protocol change and one more venue request per close.

## Acceptance criteria

- [ ] Decision A or B recorded here by a human
- [ ] A: route doc comment states that the client gate owns the
      mode reconciliation; no behaviour change
- [ ] B: route tests refuse both mismatch directions and a failed
      account read, pass matching claims, and the wire body still never
      carries `positionMode`

## Out of scope

- The client gate reconciliation (done in BUG-1005).

## Links

- BUG-1005 — gate reconciliation, from which this was split
- BUG-1001 — mode-aware close contracts
