---
id: BUG-0961
title: "symbolMeta cache is venue-independent; a venue switch reuses the other venue's quotePrecision"
type: bug
status: ready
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

## Fix (proposed)

Key the cache by venue again, or refetch when the cached entry's venue differs
from the active provider. A refetch must keep the old entry until the new one
lands (fail closed, no flicker, no empty-precision window).

## Acceptance criteria

- [ ] A provider switch refetches `symbolMeta` for the active symbol
- [ ] No bracket price is rounded with the previous venue's precision
- [ ] Unit test: switch provider, assert refetch and the new precision in the
      recalc key

## Out of scope

- Bracket rounding itself (BUG-0953, ADR-0035).
- Bitget's own order path (same audit class, own item if found).

## Links

- BUG-0953 — bracket prices round to `quotePrecision`
- BUG-0599 — removed the venue from `normalizeSymbol`, which made the cache
  venue-independent
- ADR-0035 — rounding direction and the fail-closed precision rule
