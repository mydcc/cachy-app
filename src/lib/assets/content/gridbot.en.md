# How the GridBot works

A grid bot places a ladder of limit orders between a lower and an upper price. Every filled opening order gets a closing order one step away. This page states the rules the bot follows; each is enforced in code and covered by a test.

## One cycle

On a long grid the cycle runs: buy on line k, sell on line k+1, buy again on line k. A short grid is the mirror image: sell on line k, buy back on line k−1, sell again on line k.

- The line the price touched last carries no opening order. Buys rest only below it, sells only above it. After a sell on k+1 the rebuy on k rests; a rebuy on k+1 never does.
- Each cycle earns one step, minus fees on both legs.
- A level that fills keeps its base quantity. The bot does not resize a level after it filled.

## Long, short, neutral

| Mode | Opens | Closes | Reserves |
|---|---|---|---|
| Long | buys | sells one step up | `(symbol, long)` |
| Short | sells | buys one step down | `(symbol, short)` |
| Neutral | longs below the start price, shorts above it | one step toward the start | both sides |

A neutral grid keeps the line nearest the start price empty on both sides, so no opening order meets a closing order. A grid refuses to start while a position or another bot holds a side it needs.

## Budget and sizing

- The quote budget is split evenly across the levels. Each quantity is rounded down to the symbol's quantity step, so the ladder never exceeds the budget.
- Sizing by percent risk is refused: a ladder has no single stop distance.
- Before the start the editor shows the worst case: every opening level filled, the stop executed, fees on both legs included.

## Start

- A grid places a level's opening order only on the maker side of the live price. Levels on the other side are held back and placed once the price has passed the line they would close on.
- Without a live price the start is refused.
- A start where every cycle loses to fees is refused. The check uses the taker fee, which protects against a fill at taker rates.
- "Open position on start" buys (long) or sells (short) the levels on the wrong side at once, each at its own line and at the taker fee. It is available on paper grids only.
- A grid may wait for a start trigger. The trigger fires once, on the first close that reads true. A start that is refused when the trigger fires closes the grid with the reason `start_refused`; it does not retry.

## Range

- An absolute range states lower and upper price.
- A relative range states percentages around the close of a closed candle: the close of the trigger candle, or of the last closed candle on a manual start. It must state a stop beyond the range on the losing side.
- A running grid does not recompute its range, except by trailing.

## Trailing

A long grid may trail up, a short grid down. A neutral grid does not trail.

- After a close beyond the range by one more step the window moves by exactly one step. The farthest level on the losing side is withdrawn if it holds nothing.
- A shifted level keeps the base quantity of the level it replaces.
- Trailing stops after `max_shifts` shifts or at `limit_price`.
- A shift must pass the same liquidation check as the start. If the shifted window fails it, the grid keeps the old window and tries again on the next close.
- `stop_out` conditions do not move with the window; the stop of a relative range does.

## Stops and the trend filter

- A pure price stop fires on the mark price, not on the close. Stops on indicators or account values are read on the close of the evaluation timeframe.
- The trend filter withdraws resting opening orders while it reads false. Closing orders and stops stay. When it reads true again, the ladder is rebuilt.
- Pause stops new placements; protective exits keep running.
- Stop cancels the resting orders and closes the position the grid owns. No orphaned orders remain.

## Liquidation check

Every grid states its own leverage. Start, resume and every trailing shift run the check at that leverage.

- Liquidation before the price stop, or a leverage above the venue's limit for the ladder's notional: refused. The editor names the highest whole leverage that passes.
- No price stop derivable, or tiers unknown: the start needs your explicit confirmation naming the reason.
- A confirmation covers the risks it named. A risk that appears later is asked again.

## Data

Grids, their runtime state and your keys stay on this device. Orders go to the exchange only when you start a live grid.
