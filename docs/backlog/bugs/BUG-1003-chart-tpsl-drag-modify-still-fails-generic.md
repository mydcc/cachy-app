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
depends_on: [BUG-0969, BUG-0983]
---

# BUG-1003 — Dragging a TP/SL line in the chart still fails the Bitunix modify with a generic error

## Symptom

2026-12-18 on the beta-723 re-test (FEAT-0984 Step 2): dragging either
the TP or the SL line in the chart window shows an error toast and the
resting leg does not move. In the earlier same-day live session
(pre-beta-723 build, not recorded) a chart-drag attempt also surfaced
`Bitunix Error: 30006 - Please set at least one of Take Profit or Stop
Loss`.

## Evidence

**Demonstrated live** for the failure; the cause is not yet localized.

- **beta-723 re-test (build `1797619424022`, `dev.cachy.app`):** the
  account holder dragged both lines in `CandleChartView`; both attempts
  failed with an error toast. The Cachy order audit log
  (`localStorage.cachy_order_audit`) records three failed `modify`
  attempts against `/api/tpsl` from the same session: one
  `slPrice`-only and two `tpPrice`-only single-leg payloads. Each
  audit record carries `name: "BitunixApiError"` and
  `message: "apiErrors.generic"` — the raw error key stored by the
  audit trail, not necessarily the toast text. The toast text and the
  `TP/SL drag update failed` warn log were not captured.
- **Earlier same-day run:** the venue response
  `30006 - Please set at least one of Take Profit or Stop Loss` was
  observed on a chart-drag path; the build, endpoint/venue body, and
  exact request were not recorded.
- Single-leg is the shape `modifyTpSlOrder` already emits: the chart
  drag and the modal both call `modifyTpSlOrder` in
  `src/services/trade/tpSlService.ts` (`planType` selects `tpPrice`
  xor `slPrice`, which matches that endpoint's documented
  "at least one of tpPrice/slPrice" requirement). A venue `30006`
  therefore points downstream of the client payload — the `/api/tpsl`
  request transform, the venue body, or an id mismatch — and not at
  "single-leg is wrong" by itself. Confirm against the actual venue
  body/response before choosing a payload change.
- The surfacing contract from BUG-0969 is present at HEAD:
  `CandleChartView.svelte` resolves the drag error through
  `resolveTpSlDragErrorMessage` / `formatVenueActionError` (concrete
  venue code fallback plus translation of generic keys) and the catch
  logs `rawMessage`, `code`, and `orderIdSource`. Whether the live
  toast/log matched that contract was not captured; the audit's
  `apiErrors.generic` row only reflects the raw stored message.

Relevant code: `src/components/shared/windows/CandleChartView.svelte`
(`handleTpSlDrop`, `dropPassesPrecheck`, drag error handling),
`src/services/trade/tpSlService.ts` (`modifyTpSlOrder`), and the
`/api/tpsl` route transform in `src/utils/server/venues/bitunix.ts`.

## Cause

Unknown. To separate by reproduction, not guess: (a) the venue body
lost/renamed the dragged leg (`tpPrice`/`slPrice`) between the route
request and Bitunix, (b) the `orderId` sent differs from the resting
plan's real order id, (c) the venue rejects a single-leg modify and
needs the sibling leg at its resting value (the open question shared
with BUG-1002), or (d) the toast/log surface did not show the concrete
venue error even though the audit recorded the raw one.

## Fix

1. Reproduce first with the actual request/response: capture the
   `/api/tpsl` request body, the venue-bound body, and Bitunix's
   response for one live drag (redacted). Compare against the resting
   plan's real order id and leg fields before changing anything.
2. Fix only the layer the comparison isolates:
   - if the venue body loses the leg, fix the route/body transform;
   - if the id is wrong, fix the id resolution;
   - if Bitunix requires both legs in a modify, align the drag payload
     (and BUG-1002's modal payload) with that contract and document it.
3. Keep the BUG-0969 surfacing contract as a regression pin: a
   rejection shows the concrete venue code/message (never the literal
   `apiErrors.generic`) and the `TP/SL drag update failed` log carries
   `rawMessage`, `code`, and `orderIdSource`.

Coordinate the payload decision with BUG-1002 (same
`modifyTpSlOrder` path); do not change the modal in this item beyond
what that shared decision requires.

## Acceptance criteria

- [ ] A redacted live request/response capture (or a test built from
      the documented `/api/tpsl` transform) reproduces the beta-723
      failure at the failing layer before the fix
- [ ] A test at that layer fails without the fix and passes with it
      (body transform, id resolution, or both-leg payload, whichever
      the capture shows)
- [ ] Regression pin: a simulated venue rejection surfaces the
      concrete venue reason in the chart toast (never literal
      `apiErrors.generic`) and logs `rawMessage`, `code`,
      `orderIdSource`
- [ ] Live re-check by the account holder: dragging the TP line and
      the SL line each updates the resting leg on Bitunix cleanly
      (the live update itself is the gate; surfacing errors alone does
      not close this item)

## Out of scope

- Modal prefill / cross-leg UI state (BUG-1002) beyond the shared
  payload decision.
- Generic open-lane CLOSE handling (BUG-1006).

## Links

- BUG-0969 — original chart-drag generic-error fix; this is its live
  recurrence
- BUG-0983 — modal leg-id/error companion
- BUG-1002 — modal prefill and shared payload-shape decision
- `docs/TODO.md` #41 — stays open until this and the modal pass live
