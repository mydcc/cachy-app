---
id: BUG-1016
title: "Take-profit target of the previous symbol survives a symbol change"
type: bug
status: done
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

**Demonstrated in code:** the entry price stays too if the change brings no new
one, and so does an ATR value that was fetched for the old symbol.
`applySymbolRefresh` also adopts whatever symbol its answer names, so a late
answer can switch the form back.

## Cause

No path that changes the symbol clears values that belong to it.
`applySymbolRefresh` even keeps the stop values on purpose
([BUG-0556](BUG-0556-symbol-refresh-changes-atr-mode.md)): right for a price
refresh of the same symbol, wrong for a new one.

## Money consequence

A locked size of 10 SOL becomes 10 BTC, a multiple of the exposure, if balance and
limits allow the order. A foreign target, stop or entry price is
attached to a real order.

## Fix

Decided by the owner, 2026-12-26. When the symbol really changes, clear what
belongs to the old one: entry price, target prices, manual stop, ATR value (typed
or fetched), locked position size. The trader's choices stay: stop mode,
multiplier, target split, risk.

- A refresh of the same symbol clears nothing (BUG-0556).
- All paths use one function, and the form says that values were cleared.
- An answer for a symbol that is no longer selected is dropped.
- Leverage and margin mode read for the old symbol must not count as confirmed
  for the new one. Check whether they are read again on a change.

**To examine before release (owner):** whether there is something better than
empty fields, for example a suggested take-profit of at least 2R after fees. If
so, it becomes its own item and is not built here.

**Built:** the symbol of the trade store is an accessor, so every way of changing it
clears the same fields (`src/lib/symbolInputs.ts`). Entry price and ATR are read
again; the form names the targets, stop and locked size the trader has to enter
again. The leverage in the form is a choice and stays until the read for the new
symbol replaces it.

## Acceptance criteria

- [x] A test per path changes the symbol with entry price, target, manual stop, ATR and locked size set, and fails without the fix
- [x] No order can carry an entry price, target, stop or size entered for a different symbol
- [x] A refresh of the same symbol, in any spelling and on every path, keeps all values
- [x] A failed change to an invalid symbol clears nothing
- [x] Restoring the saved draft on start clears nothing
- [x] A late price or ATR answer for the old symbol neither fills the form nor switches the symbol back
- [x] Leverage and margin mode of the old symbol are not taken for the new one
- [x] New texts exist in German and English

## Out of scope

Preset loading that sets symbol and targets together; suggested targets.
