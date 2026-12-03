---
id: FEAT-0872
title: Trail a grid's range in its profitable direction, bounded
type: feature
status: ready
priority: P2
milestone: none
editions: [community, pro, private]
area: alerts
data_class: none
adr: ADR-0027
depends_on: [BUG-0875]
---

# FEAT-0872 — Trail a grid's range in its profitable direction, bounded

## Problem

When the price leaves a grid's range on the profitable side, every level is
closed and the grid stops earning while it still runs.

## Proposal

ADR-0027 point 15: `trailing { max_shifts, limit_price }` in the document; on a
close beyond `upper + step` (long) or `lower − step` (short) shift by one step,
fixed base quantity per level, shift count in the runtime record, relative stop
moves along, both bounds required. Editor fields and a shifted-range display.

## Acceptance criteria

- [ ] Core refuses trailing without both bounds, and on a neutral grid.
- [ ] A long grid shifts up exactly one step per qualifying close and never on a live tick.
- [ ] The withdrawn lowest level is only one that holds nothing; a held level keeps its close.
- [ ] A shifted level has the base quantity of the level it replaced.
- [ ] Shifting stops at `max_shifts` and before the outer line passes `limit_price`.
- [ ] A reload rebuilds the shifted ladder from the runtime record.
- [ ] A relative range's stop moves with the shifts; `stop_out` conditions do not.

## Out of scope

Trailing against the grid's direction, moving-average triggers, neutral grids.

## Open questions

None.

## Links

ADR-0027 points 12 and 15
