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

Since BUG-1001, a Bitunix close must name its `positionMode` in the
Cachy payload, and the gate (`src/services/orderGate.ts`) and the
server guard (`assertBitunixPlaceOrderCloseContract` in
`src/utils/exchange/bitunixBodies.ts`) believe that claim. A falsely
claimed `HEDGE` on a one-way account would rebuild exactly the adding
shape of BUG-1001 (same side, `reduceOnly: false`) and pass both
checks.

## Evidence

**Derived** — PR #5080 review finding F. No live incident: the claim
is produced by `buildCloseOrderFields`
(`src/services/trade/closeOrderFields.ts`) from the resolved mode, so
today it is only wrong if a caller or a future refactor supplies a
stale or mismatched mode. The unknown-mode refresh (BUG-1001 fix C)
lowers, but does not remove, that risk.

## Cause

The mode in the payload is treated as authoritative downstream instead
of being reconciled against the account's actual position mode.

## Fix

Reconcile the claimed mode against the freshly read account/position
mode at the gate (and mirror the check server-side), refusing when
they disagree. Fail closed: no reconciliation source, no close.

## Acceptance criteria

- [ ] A test submits a one-way close claiming `HEDGE` (same-side shape)
      and the gate refuses it before anything is sent
- [ ] A test submits the matching-mode shapes for both modes and they
      still pass
- [ ] Unknown actual mode still refuses (BUG-1001 behaviour unchanged)

## Out of scope

- Changing the close shapes themselves (BUG-1001 contracts stand).

## Links

- BUG-1001 — mode-aware close fix that introduced the payload claim
- PR #5080 review finding F
