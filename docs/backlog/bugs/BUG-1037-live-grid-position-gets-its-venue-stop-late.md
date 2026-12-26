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

**Demonstrated:** the venue screenshots and order times.

**Demonstrated in code:** the chain under Cause. **Inferred:** that it is what
happened on 2026-12-25; no console line was captured.

## Cause

1. The venue's WebSocket `position` channel documents no entry price
   (`docs/bitunix-api/08_websocket.md`). `mapToOMSPosition`
   (`src/services/mappers.ts`) turns the missing field into 0.
2. `omsService.updatePosition` keeps id, mode and funding of the known position,
   but not its entry price, and overwrites it with 0. Leverage, liquidation and
   mark price are lost the same way.
3. `protect` in `liveGridEnvironment.ts` refuses a stop without an entry price
   (`venue-position-entry-unknown`) and withdraws the openings.
4. Nothing requests a new REST read. The grid tries again every second against
   the same 0 until some other read brings the price back.

The gap has no upper limit; 105 seconds was one case. The fixture
`__fixtures__/bitunix/position.json` contains an `averagePrice` the channel does
not document, which hides the defect from the tests.

## Fix

- A push without an entry price keeps the known one of the same `positionId`,
  and the other fields it does not name.
- The average entry changes when the position grows. A size increase, a new
  position or an unknown entry triggers a REST read at once. A kept price is not
  presented as current after a size increase.
- While the stop is missing, retry within seconds and say so at the grid.
- Correct the fixture to the documented fields.
- Check the other readers of `omsService.getPositions` (risk limits, TP/SL, close
  paths) for the same 0.

**If the venue keeps refusing the stop — decided by the owner, 2026-12-26:** the
grid keeps the openings withdrawn (ADR-0031 decision 5), keeps retrying, warns
that the position has no venue stop, and offers "Close now" at the warning.
Nothing closes unasked. The exposure lasts until the trader reacts; the in-app
stop works only while Cachy runs. Rejected: closing automatically after a time
limit, because a short venue fault would realise a loss nobody asked for.

## Money consequence

The position had no stop on the venue for about 105 seconds. A closed tab or a
fast move in that time leaves only liquidation. Until this is fixed, no live grid
should run.

## Acceptance criteria

- [ ] A test with a fill followed by a push without entry price places the stop within seconds and fails without the fix
- [ ] A test with a grown position uses the new average entry, not the kept one
- [ ] A test with a refused first stop shows the retry within seconds
- [ ] While a position has no venue stop, the grid says so
- [ ] Fixtures carry only fields the venue documents or demonstrably sends
- [ ] A test with a lasting refusal keeps retrying, places no opening and closes nothing by itself
- [ ] The warning offers "Close now"; it closes the position only on the trader's click
- [ ] Verified live: the stop rests seconds after the first fill

## Out of scope

The distance of the stop.
