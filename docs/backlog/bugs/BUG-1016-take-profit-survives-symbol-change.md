---
id: BUG-1016
title: "Take-profit target of the previous symbol survives a symbol change"
type: bug
status: specced
priority: P1
milestone: none
editions: [community, pro, private]
area: calculation
data_class: none
adr: none
depends_on: []
---

# BUG-1016 — Take-profit target of the previous symbol survives a symbol change

## Symptom

After switching the calculator from one symbol to another, TP1 keeps the old symbol's price. R/R and profit become meaningless, and Place Order would attach the foreign target.

## Evidence

**Demonstrated** (2026-12-25, screenshot): symbol LINKUSDT (price about 8) with TP1 = 63 carried over from SOLUSDT; R/R shown as 1962.78. Not sent to the venue. Cause unknown.

Seen again 2026-12-25: after switching from SOLUSDT to LINKUSDT, TP1 stayed 63 at an
entry of 7.99, and the panel showed `+$55.53 R/R: 735.86` with "Place Order"
enabled (screenshot).

**Demonstrated in a test** (2026-12-26): from SOLUSDT to BTCUSDT, all three ways
to change the symbol in `src/stores/trade.svelte.ts` (`setSymbol`,
`applySymbolRefresh`, `update`) keep the target 63, a locked position size of 10,
a manual stop of 61 and a manual ATR of 0.5.

## Cause

No path that changes the symbol clears values that belong to it.
`applySymbolRefresh` even keeps the stop values on purpose
([BUG-0556](BUG-0556-symbol-refresh-changes-atr-mode.md)): right for a price
refresh of the same symbol, wrong for a new one.

## Money consequence

A locked size of 10 SOL becomes 10 BTC, a multiple of the exposure, if balance and
limits allow the order. A foreign target or stop is attached to a real order.

## Fix

Decided by the owner, 2026-12-26. When the symbol really changes, clear what
belongs to the old one: target prices, manual stop, manual ATR value, locked
position size. The trader's choices stay: stop mode, multiplier, target split,
risk. A refresh of the same symbol clears nothing (BUG-0556). All paths use one
function, and the form says that values were cleared.

**To examine before release:** the owner wants a better alternative to empty
fields, for example a take-profit that yields at least 2R after fees. The R/R is
already computed net (`src/lib/calculators/core.ts`). It needs an entry and a
stop of the new symbol, and must be visible as a suggestion the trader accepts.
It would be its own item.

## Acceptance criteria

- [ ] A test per path changes the symbol with target, manual stop, manual ATR and locked size set, and fails without the fix
- [ ] No order can carry a target, stop or size entered for a different symbol
- [ ] A refresh of the same symbol, in any spelling, keeps all values
- [ ] A failed change to an invalid symbol clears nothing
- [ ] Restoring the saved draft on start clears nothing
- [ ] A price or ATR answer for the old symbol that arrives late does not fill the new form

## Out of scope

Preset loading that sets symbol and targets together.
