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

- `TradingPairInfo.venue` records which venue wrote the entry. An entry
  without one (a cache written before this fix) counts as stale and refetches.
- `shouldFetchMeta(key, venue)` is due when the entry is missing, belongs to
  the other venue, or the same venue's last attempt failed and its cooldown
  passed. The other venue's cooldown never silences the first read.
- A provider switch in the realtime effect issues one read for the active
  symbol. The order panel and the grid runtime now ask the store whether a
  read is due instead of treating any cached entry as current, so a failed
  switch read retries after its cooldown.
- The previous entry stays until the new one lands: no window without a
  precision. During that window the old venue's step is still used, which can
  have the venue reject an order (fail closed) but never moves a level in the
  risk-growing direction.

## Acceptance criteria

- [x] A provider switch refetches `symbolMeta` for the active symbol
      (`app_realtimeUpdates.test.ts`; RED without the trigger)
- [x] No bracket price is rounded with the previous venue's precision: the
      entry records its venue, a mismatch is due for a refetch
      (`market.test.ts`, `pairMeta.test.ts`)
- [x] Unit test: the recalc key follows the new venue's precision after a
      switch (`tradeCalculator.test.ts`)

## Out of scope

- Bracket rounding itself (BUG-0953, ADR-0035).
- Bitget's own order path (same audit class, own item if found).

## Links

- BUG-0953 — bracket prices round to `quotePrecision`
- BUG-0599 — removed the venue from `normalizeSymbol`, which made the cache
  venue-independent
- ADR-0035 — rounding direction and the fail-closed precision rule
