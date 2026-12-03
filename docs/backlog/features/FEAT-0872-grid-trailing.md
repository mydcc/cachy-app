---
id: FEAT-0872
title: Trail a grid's range in its profitable direction, bounded
type: feature
status: done
priority: P2
milestone: none
editions: [community, pro, private]
area: alerts
data_class: none
adr: ADR-0027
depends_on: [BUG-0875]
assignee: opencode
branch: feat/grid-trailing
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

- [x] Core refuses trailing without both bounds, and on a neutral grid.
- [x] A long grid shifts up exactly one step per qualifying close and never on a live tick.
- [x] The withdrawn lowest level is only one that holds nothing; a held level keeps its close.
- [x] A shifted level has the base quantity of the level it replaced.
- [x] Shifting stops at `max_shifts` and before the outer line passes `limit_price`.
- [x] A reload rebuilds the shifted ladder from the runtime record.
- [x] A relative range's stop moves with the shifts; `stop_out` conditions do not.

## Notes

- Lines past the start range continue the ladder's own step (arithmetic) or
  ratio (geometric) and are rounded to the nearest price step; slot `k` keeps
  the quantity of base slot `k mod n`.
- A short grid trailing down owns slot indices below 0; the client-ID parser,
  the run PnL and the chart overlay accept them.
- The core still reads a relative range's stop where the run started, which
  lies further away; the moved stop is read by the runtime on the same close
  and by the mark-price stop inside the candle.
- The liquidation gate (FEAT-0874) checks the ladder at start; it does not
  re-check a window that trailed into larger notional.

## Out of scope

Trailing against the grid's direction, moving-average triggers, neutral grids.

## Open questions

None.

## Links

ADR-0027 points 12 and 15
