---
id: BUG-1043
title: "A synced Bitunix position counts fee and funding twice"
type: bug
status: specced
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

Take `realizedPNL` as net. Keep funding signed (positive = received) and out of
the fees. Correct gross and the drawer's funding sign. Check open positions, the
grid's run PnL, CSV import and statistics for the same assumption, and decide
how already synced entries are repaired.

## Money consequence

Every synced Bitunix position is understated by its fee, winners can show as
losers, and all journal statistics inherit the error.

## Acceptance criteria

- [ ] A test with these figures yields net +0.0322, gross 0.0657, fees 0.0368, funding received, and fails without the fix
- [ ] A paid funding fee is shown as a cost
- [ ] Already synced entries are repaired or the trader is told

## Out of scope

Grid funding in the journal (FEAT-0904).
