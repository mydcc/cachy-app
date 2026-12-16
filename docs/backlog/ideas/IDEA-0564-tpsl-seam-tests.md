---
id: IDEA-0564
title: Seam-level TPSL tests for tick misalignment and position-less drops
type: idea
status: done
priority: P3
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: none
depends_on: []
---

# IDEA-0564 — Seam-level TPSL tests for tick misalignment and position-less drops

Follow-up to the BUG-0550 review (PR #3649). The direction rule itself is
covered at validator, gate, service, paper and component level; what remains
is two seams the review named that only have validator-level proof.

## Proposal

1. **Tick misalignment at the seam.** `validateTpSlPrice` / `checkPositionTpSlPrice`
   refuse off-tick levels. `tradeService.modifyTpSlOrder` already forwards
   `tickSize` into `orderGate`, and `paperExchange` now reads `setPaperTickSizeFeed`
   (wired from active-venue, normalized `marketState.symbolMeta` in
   `paperTradingService`) for position TP/SL plan checks
   (`assertPositionTpSlLevels`). Add both seam tests with a real `tickSize`: a
   misaligned modify refuses with `PAPER_TPSL_INVALID` / `OrderRefusedError`
   before transport.
2. **Position-less chart drop.** `dropPassesPrecheck` in
   `CandleChartView.svelte` toasts `orderGate.invalidTpSlLevel` (updated from
   `orderGate.invalidTpSl` in BUG-0881) when no position backs the dragged line.
   The wrong-side drop has a component test asserting the interpolated values;
   the missing-position drop has none. Add one asserting the toast and no
   adapter call.

## Out of scope

- New validation rules or entry-order tick enforcement — both seams reuse the existing `validateTpSlPrice` / `checkPositionTpSlPrice` rules; this PR wires the active-venue `setPaperTickSizeFeed` from `marketState.symbolMeta` into `paperExchange`'s position TP/SL check without changing entry-order validation.
- The modal-guard internals (`hasInvalidTpSl`): unreachable via UI now that
  the slider gates `onChange`, covered behaviorally (feedback, no-send) and
  at every layer below.

## Acceptance criteria

- [x] A tick-misaligned modify through the paper seam refuses before transport
- [x] A tick-misaligned modify through the live service seam refuses before transport
- [x] A chart drop with no matching position toasts and never calls the adapter
- [x] `npm run backlog:check` passes with this item (the index is generated on demand and never committed)
