---
id: BUG-1037
title: "A live grid position gets its venue stop almost two minutes after the fill"
type: bug
status: specced
priority: P1
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: ADR-0031
depends_on: []
---

# BUG-1037 — A live grid position gets its venue stop almost two minutes after the fill

## Symptom

Live SOLUSDT short grid on Bitunix, 2026-12-25 (trader screenshots):

| Time | Venue |
| --- | --- |
| 19:09:33 | first sell filled, close order placed |
| 19:09:36 | TP/SL (0); the other two sells gone |
| 19:11:18 | position stop, mark at least 65.70 |
| 19:11:20 | the two sells placed again |

The last closed 1m candle at 19:09:36 closed at 60.85, below the trend filter
value 60.90, so the filter does not explain the missing sells.

## Evidence

**Demonstrated:** the venue screenshots and order times. **Inferred:** the first
stop request was refused; in `liveGridEnvironment.ts` a refused stop withdraws
the openings and a later pass places it. No console line was captured, and the
reason for a refusal and for the two minute wait is not known. A stop order time
that a later modification reset would also explain 19:11:18, but not the empty
TP/SL list.

## Fix

Find why the first stop did not go out, retry it at once, and tell the trader
while a position has no venue stop.

## Money consequence

The position had no stop on the venue for about 105 seconds. A closed tab or a
fast move in that time leaves only liquidation.

## Acceptance criteria

- [ ] The cause is recorded here
- [ ] A test with a refused first stop shows the retry within seconds
- [ ] While a position has no venue stop, the grid says so

## Out of scope

The distance of the stop.
