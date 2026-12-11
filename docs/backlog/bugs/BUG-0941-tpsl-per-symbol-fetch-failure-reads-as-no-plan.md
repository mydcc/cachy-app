---
id: BUG-0941
title: A failed per-symbol TP/SL read on Bitunix reads as "no plans"
type: bug
status: done
priority: P1
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: none
depends_on: []
assignee: claude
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

**Decided (money first, each at the option whose worst case loses least):**

- Unknown stop after an entry: place the stop once, then report unknown
  (`protectionKnown: false`, `unprotected` stays true when a stop was wanted).
  No further reads. Worst case: a second stop, or a replaced position-wide plan.
- A whole failed read marks every symbol unknown, so no resting stop reaches the
  risk limit. Worst case: add-to-position is refused until the next read.
- The create dialog of a stale symbol places a new plan and says that saving
  replaces any existing one. Worst case: an unread take-profit is lost.
- "Symbol not found" is exactly Bitunix code 2, not any text containing
  `code: 2`; every other failure counts as unreadable.

Not covered yet: the Quint model of the placement protocol (P2) does not model
the unknown outcome. That `code: 2` means "symbol not found" on this route is
inferred from the route's error text and the earlier heuristic; the error-code
table lists `20001 Market not exists`.

## Acceptance criteria

- [x] One failing symbol keeps its rows and is the only one marked stale
- [x] The placement confirmation does not report "protected" from stale rows

## Out of scope

The warning without a position (BUG-0942).

## Links

- BUG-0942, BUG-0661
