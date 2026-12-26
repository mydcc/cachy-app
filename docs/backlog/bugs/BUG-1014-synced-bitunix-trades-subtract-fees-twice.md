---
id: BUG-1014
title: "A synced Bitunix position counts trading fee and funding twice"
type: bug
status: specced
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
- Live grid entries are computed from fills, not from `realizedPNL`; they must
  not change.

**Already synced entries — decided by the owner, 2026-12-26:** corrected only
when the trader asks for it, with a before/after preview and a backup first.
Never silently, never on the next sync. Known ids are never synced again and the
history read is one page of 100, so this needs its own path:

- The true net can be recomputed from the stored values:
  `net - fundingFee + totalFees - |fundingFee|`.
- A corrected entry carries a marker, so that it cannot be corrected twice.
- Entries re-imported from CSV are rounded; they need the venue's data or stay
  as they are, and the preview says which.
- Status, R, efficiency, fees and funding are corrected together.

## Acceptance criteria

- [ ] A test with the figures above yields net +0.0322, `Won`, gross 0.0657, fees 0.0368, funding received, and fails without the fix
- [ ] Paid funding is shown as a cost; its sign is confirmed on a real closed position, or named here as unproven
- [ ] Open positions: funding is not part of the fees and has the right sign
- [ ] Drawer, table, leakage statistics and CSV export and import agree
- [ ] Live grid entries are unchanged
- [ ] The correction of old entries shows a preview, takes a backup, runs only on the trader's click, and a second run changes nothing
- [ ] The daily loss uses the corrected net
- [ ] `docs/bitunix-api/05_position.md` records the observed meaning of `realizedPNL`

## Out of scope

Bitget sync; paper and manual entries; grid funding in the journal
([FEAT-0904](../features/FEAT-0904-grid-funding-in-pnl.md)); synced positions that never leave "Open"
([BUG-1047](BUG-1047-synced-open-position-never-closes-in-the-journal.md)).
