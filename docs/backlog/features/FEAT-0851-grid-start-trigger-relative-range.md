---
id: FEAT-0851
title: Start a grid once on a trigger, with a range relative to the start
type: feature
status: in-progress
priority: P1
milestone: none
editions: [community, pro, private]
area: execution
data_class: A
adr: ADR-0027
depends_on: [FEAT-0850]
parent: FEAT-0842
assignee: opencode
branch: feature/grid-one-shot-trigger
---

# FEAT-0851 — One-shot start trigger and relative range for grids

Phase 4b of FEAT-0842. Decided in the ADR-0027 amendment (points 11 and 12).

## Problem

A grid starts only by hand and only at a fixed range. "Start a ±5 % ladder
once BTC closes above 60 000" means watching for the close and retyping the
range at that moment.

## Proposal

- **Document.** Optional `start_trigger` (a `Condition`, trigger site).
  Optional `relative_range` (`below_pct`, `above_pct`, `stop_pct`) instead of
  `lower_price` / `upper_price`. With a relative range the `stop_out` list may
  be empty. Existing grids keep their content hash.
- **Core.** Validates both; resolves a relative range from an anchor price into
  `lower`, `upper` and a stop price; evaluates the trigger and the stop on the
  evaluation timeframe and returns the anchor candle's close.
- **Runtime.** New status `waiting`. Starting a grid with a trigger arms it;
  disarming returns it to `armed`. A true trigger starts the grid with the
  trigger candle's close as anchor; a refused triggered start closes the grid
  with `start_refused`. A manual start of a relative grid anchors on the last
  closed candle. The anchor lives in the runtime record; reloads rebuild from
  it. A close through the resolved stop stops the grid like a stop-out.
- **UI.** The grid editor chooses absolute or relative range and may add a
  start trigger. The desk shows "Waiting for trigger", arms and disarms, and
  shows a refused start.

## Acceptance criteria

- [ ] A grid with a start trigger waits after "Start" and holds no orders, no
      slot and no budget; it can be disarmed and cannot be edited while waiting.
- [ ] The first close on which the trigger reads true starts the grid; an
      indeterminate reading neither fires nor consumes the trigger.
- [ ] A refused triggered start writes nothing to the book and closes the grid
      with `start_refused`; it is not retried.
- [ ] A relative grid resolves its range and stop from the anchor close in the
      core, keeps the anchor across reloads, and stops on a close through the
      stop.
- [ ] A relative range without `stop_pct` beyond the range is refused; a
      document with both an absolute and a relative range is refused.
- [ ] Absolute grids without a trigger keep their content hash and behaviour.
- [ ] DE/EN locale parity; core and runtime tested against the real core.

## Out of scope

- A trigger that re-fires within a run, or a range that follows the price
  during a run.
- Live execution (FEAT-0035).

## Open questions

None — decided in the ADR-0027 amendment.

## Links

- ADR-0027 (amendment, points 11–12), FEAT-0842, FEAT-0850
- `technicals-wasm/src/rule/grid.rs`, `technicals-wasm/src/rule/evaluate.rs`
- `src/services/alertEngine/gridRuntime.ts`, `src/services/alertEngine/gridStore.ts`
- `src/components/alerts/bots/GridBotEditor.svelte`
