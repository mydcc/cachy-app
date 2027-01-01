---
id: BUG-0963
title: "Bot order prices are not rounded to the symbol's price precision (paper today, must be before bots trade live)"
type: bug
status: done
assignee: opencode
priority: P3
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: ADR-0035
depends_on: []
---

# BUG-0963 — bot entries send unrounded prices

## Symptom

An armed bot's entry and stop come from `stopPriceFor`
(`entry ± entry × distance%`) and are sent without rounding to the symbol's
`quotePrecision`. On the paper account any price fills, so nothing fails today.
The moment bots may send live (FEAT-0035), the same request carries a price
finer than the venue's tick and is rejected — or, for a limit, does not rest
where the strategy said.

## Evidence

Found while auditing BUG-0953's remaining price paths, 2026-12-13:

- `botOrders.ts` `stopPriceFor` returns `entryPrice.times(1 ∓ distance/100)`
  with no rounding.
- The bot lane submits only in paper (`paperEnabled`; ADR-0028: live sending
  is FEAT-0035), which is why this has not failed yet.
- The grid lane already rounds: openings in `gridLines` (BUG-0898), stops in
  `liveGridEnvironment.ts` `atTick` towards the position.

## Fix (proposed)

Round the entry and the stop to `quotePrecision` towards the entry
(ADR-0035) before sizing, and refuse when the precision is unknown — the same
shape the calculator uses. A limit entry finer than the tick is refused, never
moved.

## Acceptance criteria

- [x] A bot entry and its stop are formatted at symbol precision (unit test on
      the wire form)
- [x] Rounding is towards the entry; the sized risk cannot grow through it
- [x] Missing `quotePrecision` refuses the submit (fail closed)
- [x] No live path can send an unrounded bot price (test)

## Done

On branch `fix/bug-0963-bot-price-precision`. `pricesAtPrecision` in
`botOrders.ts` rounds the entry against the trader (buy up, sell down) and the
stop towards it, and size and risk are computed from that pair. An unknown
precision refuses with `no-price-precision`, a stop that rounds onto the entry
with `stop-inside-tick`. No live path exists: a bot order with paper trading
off is refused by the lane, the gate and the transport.

## Out of scope

- Making bots live (FEAT-0035).
- The grid lanes (already rounded, see BUG-0953).

## Links

- BUG-0953 — the bracket-order precision defect this audit found
- ADR-0035 — rounding direction, refusal rules
- ADR-0028 — bots are paper-only today
