---
id: BUG-1005
title: Order gate and server trust the payload-claimed Bitunix position mode
type: bug
status: specced
priority: P1
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: none
depends_on: [BUG-1001]
---

# BUG-1005 — Order gate and server trust the payload-claimed Bitunix position mode

## Symptom

Since BUG-1001, a Bitunix close names its `positionMode` in the Cachy
payload, and both the gate and the server guard believe that claim. A
falsely claimed `HEDGE` on a one-way account would rebuild exactly the
adding shape of BUG-1001 (same side, `reduceOnly: false`) and pass both
checks. No wrong send is known to have happened.

## Evidence

**Derived** — from reading the checks at HEAD (PR #5080 review finding
F):

- `src/services/trade/closeOrderFields.ts` (`buildCloseOrderFields`,
  `resolveClosePositionModeFresh`) puts the resolved mode into the
  payload as `positionMode`.
- `src/services/orderGate.ts` (`OrderGate.checkSide` and
  `OrderGate.checkCloseAndIdentity`, BUG-1001 branch) read
  `payload.positionMode` from the intent to decide the expected side
  and `reduceOnly`; nothing compares it against the account's actual
  mode.
- `src/utils/exchange/bitunixBodies.ts`
  (`assertBitunixPlaceOrderCloseContract`, lines 94–136) takes only the
  payload/body and `scope`; for `scope: "payload"` it validates
  `reduceOnly` against `orderData.positionMode`, again without an actual
  account mode to compare against.

Today the claim is produced by the lane that resolved the mode, so it is
wrong only if a caller, stale state, or a future refactor supplies a
mismatched mode (the fresh-mode refresh reduces, but does not close,
that risk). The checks still trust the thing they should verify.

## Cause

The payload-claimed mode is treated as authoritative downstream
instead of being reconciled against the account's actual mode.

## Fix

- **Gate:** reconcile the claimed `positionMode` with the actual
  account/position mode available at approval time (the same freshly
  read source the close lanes use); refuse when they disagree or when
  the actual mode is unknown. Fail closed.
- **Server:** pass the actual mode from the route's account read into
  `assertBitunixPlaceOrderCloseContract` (or a sibling check called by
  the route) and refuse both mismatch directions; never read the actual
  mode from the payload/body. The venue body still must not carry
  `positionMode`.
- State the actual-mode source explicitly in the implementation (which
  account read feeds the gate and the server guard) so a missing source
  refuses rather than falls back to the payload.

## Acceptance criteria

- [ ] Gate test: actual `ONE_WAY` + payload claims `HEDGE` with the
      same-side `reduceOnly: false` shape → refused before send; fails
      without the reconciliation check
- [ ] Gate test: actual `HEDGE` + payload claims `ONE_WAY` with the
      opposite-side `reduceOnly: true` shape → refused before send
- [ ] Gate tests: matching `ONE_WAY` and `HEDGE` claims still pass;
      unknown actual mode still refuses
- [ ] Server test: the guard called with the actual mode refuses both
      mismatch directions and passes matching ones; the wire body still
      never carries `positionMode`
- [ ] A test where the actual-mode source is unavailable refuses
      (fail closed), not falls back to the payload claim

## Out of scope

- Changing the close shapes themselves (BUG-1001 contracts stand).
- The account-switch window between resolution and dispatch (BUG-1007).

## Links

- BUG-1001 — mode-aware close fix that introduced the payload claim
- BUG-1007 — account-switch race around mode resolution
- PR #5080 review finding F (derived from the code above; no GitHub
  review comment exists for that PR)
