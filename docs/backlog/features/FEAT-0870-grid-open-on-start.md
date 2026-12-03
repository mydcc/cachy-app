---
id: FEAT-0870
title: Let a grid open the levels beyond the start price at once, opt-in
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
branch: feat/grid-open-on-start
---

# FEAT-0870 — Let a grid open the levels beyond the start price at once, opt-in

## Problem

Since BUG-0875 a long grid holds back every level at or above the start price
until the price falls below its line (short grids mirror this). That is the
safe default, but a trader who wants the grid to hold its share of the range
from the first minute — the "open position on creation" option of exchange
grid bots — has no way to say so. Doing it silently was the bug; doing it on
request needs its own field and its own warning.

## Proposal

- Grid document gains `open_on_start: bool`, optional, off unless set. `false`
  normalises to absent, so stating the default keeps the strategy hash.
- On the start of a run only, the runtime places the opening orders of the
  held-back levels anyway, each at its own line. They fill at the price or
  better, at the taker fee, and are countered like any filled level. Every
  later pass (fills, reconciles, resume) holds those levels back as before.
- The editor gets a checkbox, off by default, with a side-specific hint. While
  on, the pre-start summary states how many levels open at once at the current
  price, their notional and their taker fee.

## Acceptance criteria

- [x] Core accepts `open_on_start`, refuses a non-boolean, and `false` hashes
      like an absent field.
- [x] A long grid started at 42500 with the option buys the 43000 level once
      and counters it at 44000; the levels below rest as before.
- [x] A short grid mirrors this below the price.
- [x] After the counter-order fills and the price returns below the line, the
      level is held back, not bought again.
- [x] Without the option nothing fills at the start.
- [x] The editor defaults to off, saves no field when off, saves `true` when
      checked, and shows the immediate entry (or that nothing opens).

## Out of scope

- Opening through the price on resume or after a trailing shift.
- A market order type: the limit at the level's own line caps the fill price.

## Open questions

None.

## Links

- ADR-0027 point 13
- BUG-0875
- `src/services/alertEngine/gridRuntime.ts`, `src/lib/calculators/gridEditorPreview.ts`,
  `src/components/alerts/bots/GridBotEditor.svelte`
