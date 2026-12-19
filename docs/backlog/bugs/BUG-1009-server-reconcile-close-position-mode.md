---
id: BUG-1009
title: Order route cannot check a Bitunix close's claimed position mode against the account
type: bug
status: done
assignee: opencode
branch: fix/bug1009-route-checks-position-mode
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

**Decision: B**, taken on the instruction "choose the option that protects
the user's money best". Recorded 2026-12-19; the account holder may
overrule it.

Why B protects more than A: the route would compare the claim with the
mode the *venue* reports, which no client can alter. The reviewers of
PR #5092 found two things in the first reading of A. (1) "A modified client
could also forge the extra read" is wrong: the client presigns the read,
but the route executes it and judges the venue's answer. (2) The gate's
"actual mode" comes from the same cached stores the close lanes build the
claim from, so a stale value in both passes the gate. B is the only
independent check of the shape that BUG-1001 sent live (an adding close).

What B costs, accepted: a close whose account read fails or is slow is
refused, and the exposure stays open until the trader retries or closes on
the exchange. That is the fail-closed rule of `AGENTS.md`; it must show a
reason, never a silent drop. No lane is exempt without a human decision,
the flash and panic closes included; they are named here so that nobody
adds an exemption quietly.

Options as first written (kept for the record):

- **A. Accept the client gate as the boundary.** Document the boundary
  in the route and close this item. Money: no new way to block a close,
  but no independent check either (see the decision above).
- **B. Second presigned envelope.** The client presigns an account read
  with each Bitunix close; the route reads the mode, compares it with
  the claim and refuses on mismatch or failed read. Money: a failed or
  slow read refuses a risk-reducing close (exposure stays open), plus a
  signing-protocol change and one more venue request per close.

## Acceptance criteria

- [x] Decision recorded: B (see Fix; the account holder may overrule it)
- [x] The route requires the presigned account read for every live
      Bitunix `place-order` that reduces (`reduceOnly`), whatever its
      `tradeSide`, and refuses one that arrives without it
- [x] Route tests refuse both mismatch directions, a failed or slow
      account read, and a missing read; pass matching claims; and the wire
      body still never carries `positionMode`
- [x] Every lane that closes (dialog, flash, panic, grid close, bots)
      shows the refusal reason when the read fails; none is exempt
      (met by construction: the read is attached in `signCachyRequest`, the
      one signing funnel, and the refusal is a locale key; a lane-by-lane
      live check is open, see Resolution)
- [x] The extra read has a deadline shorter than the order's own, so a
      hung read cannot hold a close longer than a hung order

## Resolution

The client signs a second request with every reducing Bitunix `place-order`
(`tradeSide: "CLOSE"` or `reduceOnly`): `GET /account?marginCoin=USDT`, sent as
`accountProbe` next to `venueBody` (`browserSigning.ts`, the one signing
funnel, so no lane can leave it out). The route (`readAccountProbe`) takes the
order's own `apiKey`, requires the server's own rebuild of the query and a
fresh timestamp, and `executeOrder` runs the read with a 4 s deadline (the
order's own is 8 s). The venue's `positionMode` is then compared:

- the mode the order was built for must be the account's;
- on a one-way account the wire must be `reduceOnly: true`, or the close adds
  (BUG-1001). Hedge needs no such rule: `reduceOnly` cannot add exposure.

Refused with HTTP 400 and a locale text, nothing sent: no or malformed read
(`POSITION_MODE_UNVERIFIED`), a failed, refused or slow read, an answer that
holds no valid mode (same code), a mode that does not fit
(`POSITION_MODE_MISMATCH`). `positionMode` still never reaches the wire.

**Cost, accepted in the decision:** one more venue request per reducing
order, and a close whose read fails is refused; the exposure stays open until
a retry or until the trader closes on the exchange.

**Residual:**

- A replayed probe within the 15 min freshness window lets someone read the
  account mode, nothing more; the answer is always the venue's current mode.
- Reduce-only orders with no `tradeSide` are covered too, so a lane that sends
  one now also needs the read.
- Bitget has no such check; its close shapes carry no mode claim.
- **Open, live:** one small live close per lane (dialog, flash, panic, grid
  close) on Bitunix, one-way and hedge if both are at hand, to see the read
  succeed and nothing refused that should pass.

## Out of scope

- The client gate reconciliation (done in BUG-1005).

## Links

- BUG-1005 — gate reconciliation, from which this was split
- BUG-1001 — mode-aware close contracts
