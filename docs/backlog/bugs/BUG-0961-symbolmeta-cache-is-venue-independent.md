---
id: BUG-0961
title: "symbolMeta cache is venue-independent; a venue switch reuses the other venue's quotePrecision"
type: bug
status: done
assignee: opencode
branch: fix/venue-aware-symbol-meta
priority: P2
milestone: none
editions: [community, pro, private]
area: exchange
data_class: none
adr: ADR-0035
depends_on: []
---

# BUG-0961 — a venue switch reuses the previous venue's `quotePrecision`

## Symptom

After switching `settingsState.apiProvider` (Bitunix ↔ Bitget) on the same
symbol, the calculator rounds bracket prices with the previous venue's
`quotePrecision`. A stop finer than the new venue's step is rejected; a coarser
one moves the level slightly. Risk is preserved (rounding is towards the
entry, ADR-0035), but the order can fail or differ from the venue's tick.

## Evidence

Found in the review of #4964, not reproduced live:

- `normalizeSymbol` no longer carries the venue (BUG-0599), so `symbolMeta`
  holds one entry per contract.
- `shouldFetchMeta` returns `false` for any cached entry, so switching the
  provider does not refetch.
- `bracketPricePrecision` and the calculator trust that number for every
  bracket price and for the TP mask.

## Fix

The cache key stays venue-independent (BUG-0599); the entry and the fetch
attempt carry the venue instead:

- `TradingPairInfo.venue` is required and records which venue wrote the
  entry; the cache is in memory only, so no legacy entry can lack it.
- `shouldFetchMeta(key, venue)` is due when the entry is missing, belongs to
  the other venue, or the same venue's last attempt failed and its cooldown
  passed. Attempts are keyed `venue:key`, so one venue's cooldown never
  silences the other's first read.
- A provider switch in the realtime effect issues one read for the active
  symbol, through the adapter table. `metaRetryDelay(key, venue)` returns
  `0` (due), the remaining cooldown, or `null` (entry current). The order
  panel schedules from it, so a failed read re-arms the timer after the
  write that re-runs the effect — the boolean check it replaced died in its
  own cooldown. The panel drives both venues; the grid runtime asks the same
  gate.
- A response that the switch overtook is dropped before it is written
  (`isActiveVenue`), so the new venue's entry cannot be replaced by the old
  one's precision. Switching back and forth cannot leave the inactive venue's
  entry in place.
- The two consumers on the order path fail closed during the switch window:
  `bracketPricePrecision` returns `undefined` (the calculator refuses,
  ADR-0035 rule 5) and `symbolSteps` returns no step (a live grid refuses to
  start, `SYMBOL_STEPS_UNKNOWN`). The window lasts one read, and its
  consequence is a visible refusal, not a foreign tick. Readers that only
  display or validate with the tick (entry-price stepping, the TP/SL modals,
  the editor's preview) still read the cached number during that window; no
  orderable size exists then, so nothing is submitted with it.

## Acceptance criteria

- [x] A provider switch refetches `symbolMeta` for the active symbol
      (`app_realtimeUpdates.test.ts`; RED without the trigger)
- [x] No bracket price is rounded with the previous venue's precision: the
      entry records its venue, a mismatch is due for a refetch
      (`market.test.ts`, `pairMeta.test.ts`)
- [x] Unit test: the recalc key follows the new venue's precision after a
      switch (`tradeCalculator.test.ts`, `bracketPricePrecision` asserted)
- [x] A failed read retries after its cooldown (store test + component test
      against the real store; RED with the retry branch removed)
- [x] A response from the venue that was active before a switch is dropped
      (`pairMeta.test.ts`)
- [x] During the window, bracket prices and live-grid steps refuse rather
      than rounding with the foreign step (`metaGuards.test.ts`,
      `gridRuntime.test.ts`)

## Out of scope

- Bracket rounding itself (BUG-0953, ADR-0035).
- Bitget's own order path (same audit class, own item if found).

## Links

- BUG-0953 — bracket prices round to `quotePrecision`
- BUG-0599 — removed the venue from `normalizeSymbol`, which made the cache
  venue-independent
- ADR-0035 — rounding direction and the fail-closed precision rule
