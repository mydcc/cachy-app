---
id: FEAT-0868
title: Split a grid run's PnL into grid profit, realised, unrealised and total
type: feature
status: done
priority: P2
milestone: none
editions: [community, pro, private]
area: alerts
data_class: none
adr: none
depends_on: []
assignee: opencode
branch: feat/grid-pnl-split
shipped: unreleased
---

# FEAT-0868 — Split a grid run's PnL into grid profit, realised, unrealised and total

## Problem

A grid row showed one number, the unrealised PnL of the position it holds, and
only while it holds one. The profit of completed cycles, which is what a grid
is for, appeared nowhere. Neither did the fact that the closed cycles can be
green while the inventory still held is deep in loss. One number on its own
misleads in either direction.

## Proposal

A pure function (`gridRunPnl`) reads the current run's fills. It pairs each
closing fill with the newest opening fill of the same level, using the
deterministic `grid:<id>:s<k>:open|close` client ids, and returns:

- **Grid profit:** completed cycles, net of the opening and the closing fee,
  with the number of cycles.
- **Realised:** every close of the run (net of its fee) less every opening
  fee.

The grid row shows grid profit (with the cycle count), realised, unrealised
(the existing figure, now labelled as such) and total = realised + unrealised.
The total is shown only while the unrealised part is priced.

## Acceptance criteria

- [x] Completed cycles are matched per level and net of both fees, for long
      and short (`gridRunPnl.test.ts`)
- [x] The realised figure counts the opening fee of a level that is still open
- [x] Only the current run and only this grid's fills count, with the start
      time as fallback once the boundary fill is evicted
- [x] The row shows the split in both languages, and the cycle count is
      pluralised. A component test pins the numbers and that no total is
      claimed without a price.

## Out of scope

- Funding: the paper account books none.
- Closes nobody attributed to the grid (a flash close). Their bot share is
  recorded once BUG-0865 is merged and can then be added to the realised
  figure.
- Fills evicted by the 500-fill cap: their cycles drop out of the figure.
- Max drawdown and per-run history.

## Open questions

None for this scope.

## Links

- Related: FEAT-0867, BUG-0864, BUG-0865
