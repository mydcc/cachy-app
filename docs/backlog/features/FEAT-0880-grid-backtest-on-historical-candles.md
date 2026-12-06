---
id: FEAT-0880
title: Backtest a grid document on historical candles, honestly
type: feature
status: in-progress
assignee: opencode
branch: feature/grid-backtest-ui
priority: P3
milestone: none
editions: [community, pro, private]
area: core
data_class: A
adr: required
depends_on: [FEAT-0819]
size: L
---

# FEAT-0880 — Backtest a grid document on historical candles, honestly

## Problem

A grid can only be judged by running it forward on the paper account. A
trader cannot ask what this exact document would have done over the last
months before committing paper time, let alone money (FEAT-0879).

## Proposal

The grid-only first stage of [`IDEA-0827`](../ideas/IDEA-0827-backtesting-engine.md),
decided by the owner on 2026-12-04. Rule bots stay in IDEA-0827.

- **The same document.** The input is the validated, hashed `GridDocument`;
  the report names its hash. No parallel semantics: ladder, sizing, spacing,
  stop-out, trend filter, trailing and leverage come from the same core code
  the runtime uses.
- **Closed candles only.** The replay sees a candle once it is closed; warmup
  follows the live rules.
- **A stated, pessimistic fill model.**
  - A resting order fills only when a later candle trades *through* its price
    (a buy needs a low below it, a sell a high above it): touching it is not
    enough, because the queue position is unknown.
  - The stop counts on *touch*, and within one candle before any level fill.
  - An order created by a fill is eligible from the next candle on, never in
    the candle that created it.
  - A candle that opens beyond a resting order or the stop fills it at the
    open, not at its price.
  - Fees per fill from the paper fee model: maker for a resting fill, taker
    for a crossing one, for `open_on_start` and for the stop-out's close.
  - Funding is not modelled, as the paper account books none; the report
    says so instead of showing a zero line.
  - Slippage beyond the open-on-gap rule is not modelled, and the report
    says so.
- **Both truths.** Realised closed-level PnL and mark-to-market equity, plus
  the liquidation path check of ADR-0027 point 17 over the replayed window.
- **Data.** Public klines from the venue's public API (Class C, no user
  identity attached), read and cached through the existing kline cache
  (`src/services/storageService.ts`, IndexedDB `klines_chunks`, ADR-0022).
  Its key is `symbol:timeframe` today; whether the venue joins it is decided
  in this item's ADR, because it changes the chart's cache too. The strategy
  and the results stay on the device.

## Acceptance criteria

- [x] An ADR states the fill model above, the intra-candle order and what the
      backtest cannot know (queue position, partial fills, slippage, funding,
      outages)
- [x] The replay evaluates only closed candles; a test with a future candle in
      the input proves it is never read
- [x] The runtime and the backtest share the ladder, sizing and stop-out code;
      a test fails if they diverge for the same document
- [x] A candle touching a level and the stop books the stop first
- [x] A candle that only touches a resting order's price does not fill it
- [x] A counter-order created by a fill does not fill in the same candle
- [x] A candle that gaps beyond a resting order or the stop fills at the open
- [x] Fees appear as their own line, split by maker and taker; the report
      states that funding and slippage are not modelled
- [x] The report shows realised PnL, mark-to-market equity and the
      liquidation path check, and names document hash, window and data source
- [x] Candles are read through the existing kline cache, carry no user
      identity, and the backtest runs offline on cached data
- [x] The report makes no return promise and labels itself a simulation
- [x] German and English strings

## Progress

Stage 1 (engine): `src/lib/calculators/gridBacktest.ts` replays slots, stops
and closed candles under the ADR-0033 fill model. The ladder, sizing and stops
it takes are the runtime's own pure functions (`gridSlots`, `counterOrderOf`,
`gridPriceStops`), so no extraction of the runtime was needed. Stage 2: `planGridStart` splits the openings at the start price as the runtime does
(resting / held back until a closed candle passes the line / taken at once with
`open_on_start`, at the level's own line as taker); the engine replays held-back
and taker openings. Stage 3: a trailing window (`GridReplayTrail`) moves one
step per closed candle through `gridTrailShiftDue`/`gridTrailedSlots`, cancels
the resting openings, places the new window against the close, keeps the closing
order of a level it left and moves the price stops with it. Stage 4:
`deriveGridReplay` builds the replay input from a `GridDocument` (neutral grids
included) through the runtime's own range, ladder (`buildGridLadder`, extracted
from `GridRuntime.ladderOf`, which now calls it), start split, stops and trailed
window, and names what candles cannot read (`start_trigger`, `trend_filter`,
indicator `stop_out`). Stage 5: `runGridBacktest` returns the replay, the live liquidation gate
(`gridLiquidationGate`, same inputs as a live start), the candles that reached its worst-case
liquidation price, and the unmodelled factors. Stage 6: a divergence test in `gridRuntime.test.ts` starts long, short and neutral grids in the real runtime and requires the opening orders it rests to equal the replay's resting openings (slot, price, quantity). Venue-aware kline cache key: `venue:symbol:tf:chunk` (ADR-0033 point 8). Stage 7: the editor's backtest panel (`GridBacktestPanel`) runs `backtestGridOnCache` on the venue-keyed cache, shows the replay, the liquidation verdict and every unmodelled factor, and hides the report as soon as the draft changes. Open: none known beyond the acceptance criteria review. Branch: `feature/grid-backtest-ui`.

## Out of scope

- Rule bots (IDEA-0827).
- Parameter optimisation or sweeps: they invite over-fitting.
- Order-book or tick-level replay.

## Links

- [`IDEA-0827`](../ideas/IDEA-0827-backtesting-engine.md)
- [ADR-0012](../../adr/0012-a-strategy-is-checkable-data-not-code-and-not-a-model-s-opinion.md)
- [ADR-0022](../../adr/0022-cache-key-from-normalized-request.md)
- [ADR-0027](../../adr/0027-a-grid-bot-owns-an-order-set-and-its-position.md)
- [ADR-0033](../../adr/0033-a-grid-backtest-is-a-stated-pessimistic-simulation-of-the-same-document.md)
