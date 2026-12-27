---
id: BUG-1056
title: "The order gate accepts leverage and margin mode stamped in the future"
type: bug
status: ready
priority: P2
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: ADR-0037
depends_on: []
---

# BUG-1056 — The order gate accepts account state stamped in the future

## Symptom

When the device clock is set back after leverage and margin mode were read, the
order gate treats that reading as current until the clock has caught up and
another 60 s have passed. During that time an order that shows leverage or
margin mode can be sent on old account data.

## Evidence

**Derived**, found in the review of
[BUG-1041](BUG-1041-manual-order-refused-on-hedge-account.md); nobody has seen it
happen.

- `checkAccountState` in `src/services/orderGate.ts` computes
  `age = Date.now() - displayed.accountStateAt` and refuses only when
  `!(age <= MAX_ACCOUNT_STATE_AGE_MS)`. A stamp ahead of the clock gives a
  negative age, which passes.
- `src/components/results/PlaceOrderPanel.svelte` uses the same comparison
  (`Date.now() - at > MAX_ACCOUNT_STATE_AGE_MS`), so the panel does not call the
  reading stale either.
- The position mode check from BUG-1041 (`src/services/trade/openTradeSide.ts`)
  already rejects a negative age.

## Cause

Both checks have an upper limit for the age but no lower one.

## Fix

Treat a stamp ahead of the clock as having no known age: the gate refuses it as
stale, and the panel reads the account again. One shared check for the gate, the
panel and the position mode keeps the three from drifting apart. The refusal must
not show a negative age.

No tolerance for small differences: the stamp and the comparison come from the
same clock, so a negative age always means that the clock was changed.

## Money consequence

The order may run with a leverage or margin mode other than the one shown, which
changes the margin used and the liquidation price. Refusing costs one new read of
the account.

## Acceptance criteria

- [ ] A test with a stamp 1 ms ahead of the clock fails without the fix, for an
      order that opens and for one that adds
- [ ] The refusal text shows no negative age
- [ ] The panel treats such a reading as stale and reads the account again before
      it sends the order; a test covers it
- [ ] A stamp exactly at the clock and one exactly 60 s old are still accepted
- [ ] Paper orders are still not checked

## Out of scope

- The 60 s limit itself
- Other age checks, such as caches for news or prices

## Links

- [ADR-0037](../../adr/0037-a-risk-increasing-order-needs-a-confirmed-current-account.md)
- [BUG-1041](BUG-1041-manual-order-refused-on-hedge-account.md)
