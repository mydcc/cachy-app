---
id: FEAT-0880
title: Backtest a grid document on historical candles, honestly
type: feature
status: specced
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
- **A stated fill model.** A level fills when a later candle's range trades
  through it; within one candle the adverse order is assumed (a stop touched
  in the same candle as a level counts first). Maker fee per fill from the
  paper fee model; funding as the paper account books it. The model is
  written in the report, not implied.
- **Both truths.** Realised closed-level PnL and mark-to-market equity, plus
  the liquidation path check of ADR-0027 point 17 over the replayed window.
- **Data.** Public klines from the venue's public API (Class C, no user
  identity attached), cached locally in IndexedDB with venue, symbol,
  timeframe and fetch date; the strategy and the results stay on the device.

## Acceptance criteria

- [ ] An ADR states the fill model, the intra-candle order and what the
      backtest cannot know (queue position, partial fills, outages)
- [ ] The replay evaluates only closed candles; a test with a future candle in
      the input proves it is never read
- [ ] The runtime and the backtest share the ladder, sizing and stop-out code;
      a test fails if they diverge for the same document
- [ ] A candle touching a level and the stop books the stop first
- [ ] Fees and funding appear as their own lines in the report
- [ ] The report shows realised PnL, mark-to-market equity and the
      liquidation path check, and names document hash, window and data source
- [ ] Fetched candles are cached locally and carry no user identity; the
      backtest runs offline on cached data
- [ ] The report makes no return promise and labels itself a simulation
- [ ] German and English strings

## Out of scope

- Rule bots (IDEA-0827).
- Parameter optimisation or sweeps: they invite over-fitting.
- Order-book or tick-level replay.

## Links

- [`IDEA-0827`](../ideas/IDEA-0827-backtesting-engine.md)
- [ADR-0012](../../adr/0012-a-strategy-is-checkable-data-not-code-and-not-a-model-s-opinion.md)
- [ADR-0027](../../adr/0027-a-grid-bot-owns-an-order-set-and-its-position.md)
