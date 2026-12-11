---
id: BUG-0941
title: A failed per-symbol TP/SL read on Bitunix reads as "no plans"
type: bug
status: specced
priority: P1
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: none
depends_on: []
---

# BUG-0941 — A failed per-symbol TP/SL read looks like "no stop"

## Symptom

If the plan read for one symbol fails (rejected key, IP allowlist, proxy or
network error), its stop and target lines disappear with no warning. The
placement confirmation sees "no stop" for a position that may be protected.

## Evidence

**Derived.** `fetchTpSlOrders` in `src/services/trade/tpSlService.ts` catches
each symbol's error, logs `logger.warn` and returns nothing for it.
`TpSlManager.ensureFresh` then treats the shortened list as a complete, fresh
success.

## Cause

The result has no way to say which symbols could not be read.

## Fix

Return the failed symbols with the rows. Keep the previous rows for a failed
symbol, mark it stale, and let the chart banner ask per symbol. Add a retry
pause and a release-visible log of the cause at the same time.

**Needs a human decision:** what `orderPlacementService.readOrders` reports for
a stale symbol. Recommendation: "unknown", never "protected" — held rows can
predate the placement being confirmed, and counting them risks reporting an
unprotected position as protected.

## Acceptance criteria

- [ ] One failing symbol keeps its rows and is the only one marked stale
- [ ] The placement confirmation does not report "protected" from stale rows

## Out of scope

The warning without a position (BUG-0942).

## Links

- BUG-0942, BUG-0661
