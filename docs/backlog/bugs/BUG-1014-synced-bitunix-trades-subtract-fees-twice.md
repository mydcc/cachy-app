---
id: BUG-1014
title: "A synced Bitunix position counts trading fee and funding twice"
type: bug
status: done
assignee: claude
priority: P0
milestone: none
editions: [community, pro, private]
area: journal
data_class: A
adr: none
depends_on: []
---

# BUG-1014 — A synced Bitunix position counts trading fee and funding twice

Includes the findings of BUG-1043, which was dropped as a duplicate.

## Symptom

- The journal's net result is lower than the venue's by the trading fee, and off
  by the funding. A trade that is slightly positive after fees is booked `Lost`.
- Received funding is shown as a cost and added to the fees.

Live example (SOLUSDT short, 0.73, 60.12 to 60.03): the venue made +0.0322 USDT
net. The journal shows net -0.0012, `Lost`, gross 0.04 (real 0.0657), fees 0.0402
(real 0.0368) and received funding as a cost of 0.0034.

## Evidence

**Demonstrated** (live, 2026-12-25, two positions without funding): journal net =
venue PnL minus the fee a second time, to the last digit.

**Demonstrated** (live, 2026-12-26, venue details and journal CSV): closed PnL
0.0657, fees 0.03683799, funding received 0.00336559, CSV net -0.001244796.

**Demonstrated in a test:** `syncService` fed with these figures
(`realizedPNL` 0.0322276) books net -0.0012448, fees 0.04020358, `Lost`.

**Derived:** the history `realizedPNL` was 0.0322276, the only value that gives
the CSV figure. It already includes fee and funding, although
`docs/bitunix-api/05_position.md` says it excludes both. The open position's
"Realized PnL" (-0.0184, then -0.0151 after funding) agrees.

**Not observed:** a closed position with *paid* funding. That paid is negative
follows from the received case (FEAT-0913).

## Cause

`src/services/syncService.ts` computes `netPnl = realizedPNL + funding - |fee|`
from a value that is already net, `totalFees = |fee| + |funding|`, and stores
the venue's funding sign, while the journal reads a positive `fundingFee` as a
cost (drawer gross, table colours, leakage statistics).

## Money consequence

Every synced position is wrong by `funding - fee`. The daily-loss limit sums the
journal's net results, so it is measured wrongly too: normally too strict
(losses look larger), but too late when the received funding exceeds the fee.
Winners can show as losers, and all journal statistics inherit it.

## Fix

- Take `realizedPNL` as net. Keep the stored convention (`fundingFee` positive =
  cost) and flip the venue's sign once, at sync, in the open and the closed
  branch. Keep funding out of `totalFees`. The drawer's gross formula, the table
  colours, the leakage statistics and the CSV round trip then stay as they are.
- Mark every entry written this way as net. The mark survives reload and CSV
  export and import. Without it nobody can later tell a corrected or new entry
  from an old one.
- An open entry stores the venue's `unrealizedPNL` as its result, and the drawer
  shows it as the gross. That it excludes the fee is demonstrated (BUG-0060: 9.1
  pieces, 0.02639, exactly 0.0029 each, with the fee in `realizedPnl`). That it
  excludes funding is **derived**: `realizedPNL` of the open position already
  contains the funding, so it would count twice at the venue. Not observed on a
  position with funding.
- A result the trader enters by hand (BUG-1047) on an entry from an older version
  also gets the right funding sign, the fees without funding, and the mark.
- A closed position whose result the venue does not name, or names unreadably, is
  kept as an entry without a result (the mark of BUG-1047) instead of a measured
  zero. It holds the day it closed until the result is known. The costs and the exit
  price the venue does name are kept, also on an entry synced while it was open.
- Setting a synced open position to Won, Lost or Closed by hand asks for the result.
  Before, the last unrealised amount stayed as the result, and the mark would have
  called it right. The drawer asks first, because only a sync or a result lifts the hold.
  An open entry from an older version is covered once a sync has refreshed it.
- The table shows funding like the drawer: received with a plus, paid with a minus,
  four decimals. The fee chart draws only costs, so received funding has no slice,
  and it finds the trading fee of a synced trade.
- The position card said funding is not part of the realized PnL; it now says it is.
- Live grid entries are computed from their fills (`liveGridOps.ts`), not from
  `realizedPNL`; they must not change.

Entries synced before the fix stay as they are here. Their correction is
[FEAT-1051](../features/FEAT-1051-correct-already-synced-bitunix-entries.md).

**Known limit:** a position closed on the UTC day of the update and synced before
it keeps its wrong result in that day's loss sum. From the next UTC day on, the
limit counts only entries with the right net.

## Acceptance criteria

- [x] A test with the figures above yields net +0.0322, `Won`, gross 0.0657, fees 0.0368, funding received, and fails without the fix
- [x] Paid funding (negative at the venue) is shown as a cost, by test
- [ ] That sign is confirmed on a real closed position. **Still unproven;** the release note says so. The net does not depend on it
- [x] Open positions: funding is not part of the fees and has the right sign, and the gross equals the price result (that the venue's `unrealizedPNL` is one is derived, see Fix)
- [x] Drawer, table, leakage statistics and CSV export and import use the same sign and sums
- [x] The mark is set on every new entry and survives reload and a CSV round trip
- [x] A test shows that live grid, bot, paper and manual entries are unchanged
- [x] The daily loss uses the right net for entries synced after the fix
- [x] `docs/bitunix-api/05_position.md` and `08_websocket.md` record the observed meaning of `realizedPNL`

## Out of scope

Entries synced before the fix
([FEAT-1051](../features/FEAT-1051-correct-already-synced-bitunix-entries.md));
Bitget sync; paper and manual entries; grid funding in the journal
([FEAT-0904](../features/FEAT-0904-grid-funding-in-pnl.md)); synced positions that never leave "Open"
([BUG-1047](BUG-1047-synced-open-position-never-closes-in-the-journal.md)).
