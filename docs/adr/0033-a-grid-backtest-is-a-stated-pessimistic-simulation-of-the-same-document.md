# ADR-0033: A grid backtest is a stated, pessimistic simulation of the same document

- **Status:** Proposed
- **Date:** 2026-12-06
- **Deciders:** opencode (proposal), owner to confirm
- **Amended:** 2026-12-07 — funding may be estimated on its own line (FEAT-0904)

## Context

A grid can only be judged today by running it forward on the paper account
(ADR-0027). FEAT-0880 adds a replay of one `GridDocument` over historical
candles. The risk is not that the replay is wrong in an obvious way; it is that
it is wrong in a flattering way. A backtest that fills every touched level, or
that counts a profit the venue would never have paid, makes a trader size a
live grid on a number that was never available. This app manages real money, so
the replay must err against the trader, and must say where it cannot know.

Facts that shape the decision:

- A candle carries open, high, low, close. It does not carry the order inside
  the candle, the queue position of a resting order, partial fills, outages or
  funding payments. Any replay on candles guesses these.
- ADR-0027 defines the grid's ladder, sizing, spacing, trailing (point 15), the
  mark-price stop (point 16) and the liquidation gate (point 17). A second
  implementation of those rules for the backtest would drift from the runtime
  without anyone noticing, and the divergence would only show as a live result
  that differs from the report.
- The kline cache (`src/services/storageService.ts`, IndexedDB store
  `klines_chunks`) keys its entries by `symbol:tf` and does not name the venue.
  Candles from two venues for one symbol differ; a backtest that reads one
  venue's candles under another venue's name reports on prices that were never
  traded there. ADR-0022 concerns the server's request cache, not this store.
- Klines are public market data (Class C). The document and the result are the
  trader's strategy and stay on the device (Class A, ADR-0001, ADR-0012).

## Decision

**1. The input is the validated, hashed document.** The backtest takes the
`GridDocument` the runtime would run and names its hash in the report. It
accepts no parameter the document does not carry.

**2. One implementation of the grid rules.** Ladder, sizing, spacing, trailing,
stop-out and the liquidation path check are the same functions the runtime
calls. Where they are entangled with the paper exchange today, the
implementation extracts them into a pure core that both use; it does not copy
them. A test runs the same document through both and fails if they diverge.

**3. Closed candles only.** The replay reads a candle after it has closed.
Warmup follows the live rules. A candle later than the evaluation point is
never read.

**4. The fill model is pessimistic and fixed.** Within each candle, in this
order:

1. **Gap at the open.** If the candle opens beyond a resting order or beyond
   the stop, it fills at the open, not at the order's price.
2. **The stop before any level.** The stop counts on *touch* (high or low
   reaches it). If the candle touches both the stop and a level, the stop is
   booked first and no level fills in that candle.
3. **A level fills only when traded through.** A buy needs a low strictly below
   its price, a sell a high strictly above it. Touching the price is not
   enough, because the queue position is unknown.
4. **No same-candle chaining.** An order created by a fill is eligible from the
   next candle on, never in the candle that created it.

If a candle could fill several levels, all that were traded through fill, each
at its own price (or the open under rule 1); the replay never picks a
favourable order among them.

**5. Fees are their own line.** Each fill pays the paper fee model's rate:
maker for a resting fill, taker for a crossing one, including `open_on_start`
and the stop-out's close. The report shows fees split by maker and taker.

**6. What is not modelled is stated, not zeroed.** Funding, slippage beyond
rule 1, partial fills, queue position and venue outages are not modelled. The
report names each as "not modelled". It does not print a zero line for funding
or slippage, because a zero reads as a measurement. For funding, see the
amendment below.

**7. Two truths, plus the liquidation path.** The report shows realised PnL of
closed levels and mark-to-market equity, and the liquidation path check of
ADR-0027 point 17 over the replayed window. A window in which the liquidation
price is reached is reported as such, whatever the PnL.

**8. Data comes from the existing kline cache, and the cache names the venue.**
The backtest reads and fills candles through `storageService`. The cache key
becomes `venue:symbol:tf`. The backtest never reads an entry whose venue is not
named; entries under the old key are left untouched and are not used for a
backtest. A window the cache and the public API cannot cover completely is
refused with the missing range named; it is not shortened silently. With a
fully cached window the backtest runs offline. Because this changes the key the
chart also reads, the chart migrates to the same key in the same change.

**9. Privacy.** Only public candle requests leave the device, carrying no user
identity. Document, hash, fills and report are never sent anywhere.

**10. The report is a simulation and says so.** It names the document hash, the
window, the data source (venue, symbol, timeframe) and the fill model version.
It states that it is a simulation and makes no return claim: no annualised or
"expected" figure.

## Consequences

### What this enables

- A trader can test a document against history before spending paper time or
  money, and can compare the report with the later paper run on the same
  document hash.
- Divergence between replay and runtime is caught by one test, not by a surprise.

### What this costs

- The pessimistic model understates profit for fast, tight grids. That is
  intended, and it will look worse than competitors' backtests.
- Extracting the shared core (point 2) touches the grid runtime, a money path,
  and needs its own review.
- The venue-aware key invalidates the chart's existing cache entries for the
  new key; they refetch once. Old entries remain until evicted.
- No parameter sweeps and no tick-level replay: the model cannot say anything
  inside a candle beyond rules 1 to 4.

### What is now forbidden

- A second implementation of ladder, sizing, trailing, stop or liquidation
  logic for the backtest.
- Reading a candle that has not closed, or one after the evaluation point.
- Filling a resting order on a touch, filling in the candle that created the
  order, or letting a level fill before a stop touched in the same candle.
- Printing a zero or an estimate for slippage, or a zero for unknown funding,
  instead of "not modelled". A funding estimate is bound to the amendment below.
- Using candles from a cache entry that does not name its venue for a backtest.
- Sending the document, the hash or the report off the device.
- Any return, yield or "expected profit" figure in the report.

## Alternatives considered

- **Optimistic touch-fill model.** Fills when price touches a level. Rejected:
  it books fills the queue would not have given and flatters every grid.
- **Estimating funding and slippage.** Rejected: an invented number looks like
  a measurement. A stated gap is honest. The amendment below reopens funding.
- **A separate backtest implementation of the grid rules.** Rejected: it drifts
  from the runtime (point 2).
- **Leaving the cache key as `symbol:tf`.** Rejected: it reports on another
  venue's prices under a venue's name.
- **Parameter sweeps in the same stage.** Rejected: they invite over-fitting;
  out of scope for FEAT-0880.

## Amendment (funding estimate)

**Amendment status:** Accepted
**Amendment deciders:** owner, 2026-12-07. The rest of this ADR stays Proposed.

The owner decided for FEAT-0904 that the backtest states funding. This narrows
point 6, point 9 and the ban on estimating funding; slippage is unaffected.

- The estimate is net position times the settlement's mark price times its
  rate, read from the venue's funding history. A positive rate means longs pay
  (Bitunix Help Center, "Introduction of Funding Rates").
- It is its own line, labelled as an estimate. Realised PnL, equity and fees do
  not include it.
- The report shows paid and received. The trader can switch to costs only, where
  a received or zero sum reads as "no funding costs estimated".
- A settlement inside a candle takes the costliest position that candle's fills
  could have left: all its buys first, or all its sells first.
- A history that does not cover the whole replay evenly spaced (a hole, or a
  changed interval), or a held settlement without a mark price, gives no figure: the report says so and keeps
  funding listed as not modelled. No zero is printed for it.
- Beyond candles, public funding-history requests for the symbol leave the
  device, carrying no user identity.

