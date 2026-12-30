---
id: FEAT-1090
title: Check position history figures and the synced stop against a live Bitunix trade
type: feature
status: specced
priority: P1
milestone: none
editions: [community, pro, private]
area: exchange
data_class: A
adr: none
depends_on: []
# assignee:            # required while status: in-progress (who is working this)
---

# FEAT-1090 — Live check of position history and synced stop

## Problem

BUG-1046 (History tab, "Positions" view) and BUG-1045 (synced stop) are covered
by automated tests only. Neither has been compared with a real Bitunix account.
The price result is derived as `net + fee - funding`, which is right only if
`realizedPNL` is net of fee and funding, as BUG-1014 records.

## Proposal

The trader runs both checks by hand, with a small position size.

1. Stop: open with a stop, sync, move the stop on Bitunix, sync, close, sync.
2. History: compare one closed position with the Bitunix position history.

## Acceptance criteria

- [ ] Fee, funding and net of one closed position match Bitunix.
- [ ] The price result matches the price difference times the closed quantity.
- [ ] R in the journal still counts with the first stop after the stop was moved.
- [ ] The journal shows the moved stop as the current stop.
- [ ] The field that links an entry order to its position is recorded here.
- [ ] Each mismatch is filed as its own bug with the position's figures.

## Out of scope

Code changes, Bitget, paper trading.

## Links

- [BUG-1046](../bugs/BUG-1046-history-tooltip-cannot-be-reached.md)
- [BUG-1045](../bugs/BUG-1045-synced-position-loses-stop-loss-and-shows-wrong-rr.md)
- PR #5274
