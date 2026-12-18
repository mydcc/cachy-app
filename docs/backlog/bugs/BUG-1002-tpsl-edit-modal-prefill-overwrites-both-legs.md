---
id: BUG-1002
title: TP/SL edit modal prefills bogus values and saving one leg overwrites both legs
type: bug
status: specced
priority: P1
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: none
depends_on: [BUG-0983, FEAT-0984]
---

# BUG-1002 — TP/SL edit modal prefills bogus values and saving one leg overwrites both legs

## Symptom

2026-12-18 during the FEAT-0984 live verification on Bitunix, the TP/SL
edit modal (`TpSlEditModal`) opened with prefilled values that did not
match the resting TP/SL legs, and saving an edit to one leg overwrote
both legs. Editing a single leg must never silently rewrite the other
leg's price.

## Evidence

**Demonstrated** — observed live by the account holder in the FEAT-0984
session. The exact bogus prefill values and which leg was edited were
not recorded, so they must be captured again when this is fixed.
Code entry points: `src/components/shared/TpSlEditModal.svelte`
(`handleSave`, `dispatchSave`) and the `modify` path in
`src/services/trade/tpSlService.ts` (`modifyTpSlOrder`), fed by the
plan rows normalised in `src/services/tpslNormalize.ts`.

## Cause

Unknown. Candidates: the modal seeds its fields from a different leg or
order than the one being edited, or the save path always sends both
legs built from the modal's fields instead of only the changed leg.

## Fix

Prefill each leg field from that leg's resting value only, and send
only the leg(s) the user actually changed. Do not change the chart
drag path (BUG-1003) in the same change.

## Acceptance criteria

- [ ] A component test mounts the modal with known resting TP and SL
      values and shows both fields prefilled with exactly those values
- [ ] A component test edits only the SL field and asserts the emitted
      modify carries the new SL and leaves TP untouched (and vice
      versa for TP)
- [ ] The tests fail without the fix and pass with it
- [ ] Live re-check by the account holder: modal opens with the resting
      values and a one-leg nudge + Save updates only that leg

## Out of scope

- The chart-drag modify failure (BUG-1003) and the generic error
  surfacing in `CandleChartView`.

## Links

- BUG-0983 — TP/SL edit modal synthetic leg id and code-only error
- FEAT-0984 — live session where this was observed
