---
id: BUG-1037
title: "A live grid position gets its venue stop almost two minutes after the fill"
type: bug
status: done
assignee: claude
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
4. The refusal requests no new read. The grid tries again every second against
   the same 0 until some other read brings the price back.

The position the grid reads is the one in `omsService`. The account panel has its
own store (`accountState`). That one already keeps the entry price and asks for a
read on a new position, but on Bitunix this read does not reach `omsService`. A
fix there would look right on screen and leave the stop missing.

The same mapping turns other missing fields into wrong values: a push without
`qty` becomes 0 and deletes the position, a push without `side` becomes long.
That such pushes occur is assumed in the code and in a fixture
(`position_update.json`, BUG-0001), not observed here.

The gap has no upper limit; 105 seconds was one case. The fixture
`__fixtures__/bitunix/position.json` contains an `averagePrice` the channel does
not document, which hides the defect from the tests.

## Fix

All of this concerns the position in `omsService`.

- **Missing is not zero.** A field the push does not name stays unknown. Only an
  explicit quantity of 0 or the `CLOSE` event removes a position.
- **Keep only for the same position.** The known entry price and the other
  fields are kept if the push names the same `positionId`. Without an id it
  counts as the same only if side and quantity are unchanged. Nothing is carried
  over to another position or across an account switch.
- **Read again** at once for a new position, a grown one, an unknown entry price
  or a push that cannot be matched. The read must reach `omsService`: the grid's
  own reconcile does (`markGap`, then `syncOmsPositions` in `liveGridWiring.ts`).
  Several pushes in a row lead to one read.
- **The stop does not wait longer than needed.** Its price comes from the grid;
  the entry price only serves the order gate's check. A stop that rests stays
  while the position grows.
- While the stop is missing, retry within seconds.
- Correct the fixture to the documented fields. `adapterConformance.test.ts`
  expects the entry price 50000 from it for both exchanges and has to change
  with it.
- Check the other readers of `omsService.getPositions` (risk limits, TP/SL, close
  paths) for the same 0.

**If the venue keeps refusing the stop**, the grid keeps the openings withdrawn
and retries. The warning and "Close now" the owner decided on for that case are
FEAT-1052.

## Money consequence

The position had no stop on the venue for about 105 seconds. A closed tab or a
fast move in that time leaves only liquidation. Until this is fixed, no live grid
should run.

## What the reviews added

- `exitAccountSnapshot` (`src/stores/alerts.svelte.ts`) valued a position with an
  unknown entry at 0. A short showed a loss of its whole value, and a stop on
  unrealised PnL would have closed it. It now shows no PnL until the entry is known.
- The risk limits count such a position at the ladder's highest price.
- A position the venue's read contradicts within 5 seconds of its push is kept and
  read again; a read requested later than that wins. Keeping the push for longer
  would hold back the stop and the closes with it.
- A refused stop has the position read again: the one held may be gone.
- A position the grid opened and closed before a stop went on no longer halts the
  grid.

## Acceptance criteria

- [x] A test with a fill followed by a push without entry price places the stop within seconds and fails without the fix
- [x] The same for a new position the store has never seen
- [x] A push without quantity or side neither deletes nor turns the position; quantity 0 and `CLOSE` remove it
- [x] The entry price of one position is never used for another one or after an account switch
- [x] After the position grew, the new average entry is read; until then the kept one is not shown as current
- [x] Many pushes in a row do not lead to many reads
- [x] A test with a refused first stop shows the retry within seconds
- [x] Fixtures carry only fields the venue documents or demonstrably sends
- [ ] Verified live: the stop rests seconds after the first fill
- [x] New texts exist in German and English

## Out of scope

- The distance of the stop.
- The warning and "Close now" for a lasting refusal (FEAT-1052).
