---
id: BUG-1003
title: Dragging a TP/SL line in the chart still fails the Bitunix modify with a generic error
type: bug
status: done
assignee: opencode
branch: fix/bug1003-tpsl-modify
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

- [x] A redacted live request/response capture (or a test built from
      the documented `/api/tpsl` transform) reproduces the beta-723
      failure at the failing layer before the fix
- [x] A test at that layer fails without the fix and passes with it
      (body transform, id resolution, or both-leg payload, whichever
      the capture shows)
- [x] Regression pin: a simulated venue rejection surfaces the
      concrete venue reason in the chart toast (never literal
      `apiErrors.generic`) and logs `rawMessage`, `code`,
      `orderIdSource`
- [ ] Live re-check by the account holder: dragging the TP line and
      the SL line each updates the resting leg on Bitunix cleanly
      (the live update itself is the gate; surfacing errors alone does
      not close this item) — needs a deployed build, so it is tracked in
      `docs/TODO.md` #41 after merge

## Resolution

The client built a body the venue's own documentation rules out.
`POST /tpsl/modify_order` requires at least one of `tpQty`/`slQty`
(`docs/bitunix-api/06_tp_sl.md`); the chart drag sent a price and no
quantity. A position-wide plan has no quantity at all and has a separate
endpoint, `tpsl/position/modify_order`, which the drag never used.

How far this is proven:

- **Demonstrated:** the old drag body violates the documented contract (the
  test fails without the fix with "At least one of tpQty or slQty is
  required").
- **Supported by live evidence:** on 2026-12-15 the same change succeeded
  through the edit modal, which sends the quantity, and failed from the
  chart, which does not (BUG-0969, candidate (c), not followed up then).
- **Not demonstrated:** the venue's raw answer to the beta-723 attempts was
  never captured, so the live re-check stays open.

`modifyTpSlOrder` now reads the resting plan first and builds the request
from it, for the chart and the edit modal alike:

| Resting plan | Request |
|---|---|
| Partial (names a quantity) | `modify_order` with the resting quantity, or the one the trader typed |
| Position-wide (no quantity) | `position/modify_order`, addressed by `positionId` |
| Row or edited leg gone, plan not attributable to one position, quantity typed for a position-wide plan, a partial plan with a leg that has no quantity, the edited leg rests as a limit order, a trigger or order type the client does not know, a typed quantity that is not above zero, the account changed while queued or during the read, read failed or too long or too many rows | refused, nothing sent, reason shown |

**Payload decision shared with BUG-1002:** the leg that was not edited is
sent at its resting value. The venue does not document what it does to an
omitted leg, and its create endpoint cancels one (BUG-0687). Repeating the
resting value is right either way; omitting it could cost the trader a stop.

**The edited leg keeps how it executes.** Only its trigger price changes. Its
trigger type and order type are the resting ones unless the caller names a
trigger type, and a field the venue did not report is left out rather than
filled with a default (an earlier revision sent `MARK_PRICE` and let the
order type fall to the documented market default). A resting limit leg is
refused: its limit price would stay where it was while the trigger moves, so
the stop might not fill.

**What is read, and what is refused.** A trigger or order type this client
does not know is refused, not dropped: dropping it would let the venue's
default (market) apply. A limit price with no order type counts as a limit
leg. A typed quantity must be a finite number above zero; zero reads as none
typed (the modal prefills it from a row that names no amount) and is never
sent.

**Ordering and session.** The plan is read behind an await, so the account is
pinned when the modify is asked for, checked once the queue reaches it and
again before the request goes to the gate (`createSessionPin` from BUG-1007;
this branch is stacked on that one). Modifies of one symbol run one after the
other, so a second drag reads the plan the first one left and cannot put its
leg back. The read has a 10 s deadline, so a read that never answers cannot
hold the queue of its symbol. It pages through up to 500 pending rows; a
symbol with more, or a page that never ends, is refused as unreadable rather
than guessed.

**Residual, not closed here:**

- The gate also checks the untouched leg against the live price. If that
  leg is already on the wrong side of it, edits of the other leg are refused
  until the venue has acted. Nothing wrong is sent.
- The venue's success answer does not prove the change has landed
  (`06_tp_sl.md`). A second drag started right after the first could read
  the plan before it shows the first change.
- The reference price the gate judges against was taken when the drag
  started; the read adds a short wait between that and the send.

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
