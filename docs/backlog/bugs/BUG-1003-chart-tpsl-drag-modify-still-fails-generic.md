---
id: BUG-1003
title: Dragging a TP/SL line in the chart still fails the Bitunix modify with a generic error
type: bug
status: specced
priority: P1
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: none
depends_on: [BUG-0969, BUG-0983, FEAT-0984]
---

# BUG-1003 — Dragging a TP/SL line in the chart still fails the Bitunix modify with a generic error

## Symptom

2026-12-18, re-test for FEAT-0984 Step 2 / TODO #41: dragging either
TP/SL line in the chart window shows an error toast and the resting
leg does not move. In the same live session a venue rejection
`30006 - Please set at least one of Take Profit or Stop Loss` was also
observed on a chart-drag path. BUG-0969 fixed the equivalent failure
once; it recurs live.

## Evidence

**Demonstrated** — live on Bitunix (`dev.cachy.app`, beta 723):
the account holder dragged both chart TP/SL lines, each attempt showed
the error toast, and the Cachy order audit log
(`localStorage.cachy_order_audit`) records the `modify` attempts as
`failed` with `BitunixApiError` / `apiErrors.generic`. The recorded
payloads carried a single leg (`tpPrice` only, resp. `slPrice` only
on an earlier-round attempt). Drag handling lives in
`src/components/shared/windows/CandleChartView.svelte`
(`handleTpSlDrop`, `dropPassesPrecheck`); the modify call is
`modifyTpSlOrder` in `src/services/trade/tpSlService.ts`.

## Cause

Unknown. Candidates, to be separated by the fix: the single-leg modify
body is rejected by Bitunix (cf. `30006`), the plan order id resolved
for the drag differs from the modal's, or the concrete venue error is
still being collapsed to `apiErrors.generic` before the toast.

## Fix

Find which candidate fires, fix that path only, and make a rejection
surface the concrete venue code/message — never the literal
`apiErrors.generic` — with the `TP/SL drag update failed` log carrying
`rawMessage`, `code` and `orderIdSource` (BUG-0969's contract).

## Acceptance criteria

- [ ] A unit/component test reproduces the failing drag payload
      (single-leg modify for a Bitunix plan leg) and fails without
      the fix
- [ ] After the fix the drag either updates the leg or surfaces the
      concrete venue reason; no path shows literal `apiErrors.generic`
- [ ] Live re-check by the account holder: drag TP and SL lines, each
      updates cleanly on Bitunix (FEAT-0984 Step 2a)

## Out of scope

- The edit modal's prefill/save behaviour (BUG-1002).

## Links

- BUG-0969 — original chart-drag generic-error fix; this is its live
  recurrence
- BUG-0983 — modal leg-id/error companion
- `docs/TODO.md` #41 — stays open until this passes live
