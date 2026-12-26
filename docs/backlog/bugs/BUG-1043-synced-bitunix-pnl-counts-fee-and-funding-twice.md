---
id: BUG-1043
title: "A synced Bitunix position counts fee and funding twice"
type: bug
status: dropped
priority: P0
milestone: none
editions: [community, pro, private]
area: journal
data_class: none
adr: none
depends_on: []
---

# BUG-1043 — A synced Bitunix position counts fee and funding twice

## Symptom

A SOLUSDT short (0.73, 60.12 to 60.03) made +0.0322 USDT net. The journal shows
net -0.0012, status "Lost", gross 0.04 (real 0.0657), total fees 0.0402
(real 0.0368) and received funding as a cost of 0.0034.

## Evidence

**Demonstrated** (2026-12-26, venue position details, journal CSV): closed PnL
0.0657, fees 0.03683799, funding received 0.00336559. CSV net -0.001244796.

**Demonstrated in code:** `syncService.ts` computes
`netPnl = realizedPNL + funding - fee` and `totalFees = fee + |funding|`;
`TradeDetailDrawer.svelte` computes gross as `net + totalFees + funding`.

**Derived:** the history `realizedPNL` was 0.0322276, the only value that gives
the CSV figure. It already includes fee and funding, although
`docs/bitunix-api/05_position.md` says it excludes both. The open position's
"Realized PnL" (-0.0184, then -0.0151 after funding) agrees.

## Fix

Take `realizedPNL` as net. Keep the journal's stored convention (`fundingFee`
positive = cost) and flip the venue's sign once, at sync, in both the open and
the closed branch. Keep funding out of `totalFees`. The drawer's gross formula,
the table colours, the leakage statistics and the CSV round trip then stay as
they are. Check the grid's run PnL for the same `realizedPNL` assumption.

## Money consequence

Every synced Bitunix position is wrong by its fee minus the funding received
(paid funding adds to the error). Winners can show as losers, and all journal
statistics inherit it.

## Acceptance criteria

- [ ] A test with these figures yields net +0.0322, gross 0.0657, fees 0.0368, funding received, and fails without the fix
- [ ] A paid funding fee is shown as a cost
- [ ] Open positions: funding is not part of the fees and has the right sign
- [ ] Drawer, table, leakage statistics and CSV export and import agree
- [ ] Already synced entries are repaired, including status, R/R, efficiency, fees and funding, or the trader is told

## Resolution (2026-12-26)

Dropped as a duplicate by owner decision.
[BUG-1014](BUG-1014-synced-bitunix-trades-subtract-fees-twice.md) already
described the double fee; it now carries these findings, the criteria and P0.

## Out of scope

Grid funding in the journal (FEAT-0904).
