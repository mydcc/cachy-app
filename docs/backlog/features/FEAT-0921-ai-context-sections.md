---
id: FEAT-0921
title: Build the AI chat context from pure section functions
type: feature
status: done
shipped: unreleased
priority: P3
milestone: none
editions: [community, pro, private]
area: ai
data_class: none
adr: none
depends_on: []
---

# FEAT-0921 — Build the AI chat context from pure section functions

## Problem

`aiState.gatherContext()` in `src/stores/ai.svelte.ts` was one 359-line
method with a cyclomatic complexity of 85. It read the stores, fetched CMC
metrics, news and klines, and formatted every section the model sees (order
book spread and imbalance, technicals, portfolio stats, open positions) in the
same body. No section could be tested without mocking every store and service
it touched.

## Proposal

Split reading from shaping, without changing what the model receives.

- `src/lib/ai/contextSections.ts` holds the sections as pure functions of
  their data: `lookupMarketData`, `cmcSection`, `newsSection`,
  `portfolioStats`, `technicalsSection`, `higherTimeframeSection`,
  `marketDetailsSection`, `openPositionsSection`. The spread and imbalance
  buckets become two small lookup functions.
- `gatherContext()` keeps the store reads, the consent gate
  (`aiShareTradeContext`) and the fetches, split into `fetchCmcContext`,
  `fetchNewsContext`, `fetchTechnicalsContext` and `technicalsFor` (cached
  technicals first, else klines).

## Acceptance criteria

- [x] The full `gatherContext()` output is byte-identical before and after for nine scenarios (all inputs present, fetched technicals, consent off, every fetch failing, no market data, no symbol, every spread and imbalance bucket, an empty book side)
- [x] The order of reads and awaits is unchanged: CMC, news, then symbol and market lookup, then technicals
- [x] `gatherContext()` drops from complexity 85 / 359 lines to 17 / 67 lines
- [x] `contextSections.test.ts` pins each section; changing a bucket threshold, the imbalance depth or the win criterion turns it red
- [x] The consent tests (`aiEgressConsent.test.ts`) and every other AI test pass unchanged

## Out of scope

- `sendMessage()` (complexity 52) and `executeAction()` (43); they mix
  streaming, retries and confirmation state and need their own item.
- Any change to the context shape, the prompt or the consent rule.

## Open questions

None.

## Links

- `src/lib/ai/contextSections.ts`
- `docs/adr/0011-ai-context-consent-and-local-boundary.md` (unchanged)
