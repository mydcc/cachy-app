---
id: BUG-1002
title: TP/SL edit modal prefills wrong trigger values and changing one leg shows both changed
type: bug
status: done
assignee: opencode
branch: fix/bug1002-tpsl-unset-leg
priority: P1
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: none
depends_on: [BUG-0983, BUG-1003]
---

# BUG-1002 — TP/SL edit modal prefills wrong trigger values and changing one leg shows both changed

## Symptom

2026-12-18 in the earlier same-day live session on `dev.cachy.app`
(pre-beta-723 build, not recorded), Bitunix: opening `TpSlEditModal`
showed trigger values that did not match the resting TP/SL levels
(bogus defaults). Editing the SL or TP field appeared to change both
values, so saving one leg risked overwriting the other leg with a
bogus value.

## Evidence

**Reported live; details not recorded.** The account holder reported
the bogus prefill and the cross-leg change after the session; neither
the prefilled value, the edited leg, the row passed to the modal, nor
the emitted modify body was captured. The beta-723 `modify` failures in
the Cachy audit log (`localStorage.cachy_order_audit`) are chart-drag
attempts, tracked in BUG-1003.

What the code says, to be confirmed by the reproduction:

- `src/components/shared/TpSlEditModal.svelte:50-59` has one
  `triggerPrice` field per open modal, initialised from
  `order.triggerPrice` of the `TpSlOrder` passed in; the title and the
  wire leg follow `order.planType` (`PROFIT` / `LOSS`).
- `src/components/shared/TpSlPriceInput.svelte` renders one `kind`
  ("TP" or "SL") with `price` as the single source of truth.
- `src/services/trade/tpSlService.ts` `modifyTpSlOrder` already sends
  exactly one wire leg (`tpPrice` xor `slPrice`) for the modal's
  `planType`; the save path does not send both legs today.

So the "both legs change" observation cannot come from the modify body
as currently built. It must be reproduced in the displayed form state
or in the row handed to the modal (for example the mounted leg's
`triggerPrice` missing, zeroed, or taken from the other leg via
`normalizeTpSlRow` / the WS split / `TpSlList`), or in
`TpSlPriceInput` computing against the wrong leg or reference. Without
the captured value and row, the cause is unknown.

## Cause

Unknown — values/row not recorded. Candidates above; do not pin one
before the live row shape is captured.

## Fix

1. Reproduce with the captured resting row and modal state first:
   record the leg's `planType`, `triggerPrice`, `qty`, `orderId`
   shape (redacted), the sibling leg's trigger, and what the modal
   shows and emits when one field is nudged.
2. Fix the source of the wrong/cross-leg state so the modal prefills
   each leg from that leg's own resting trigger only.
3. Save must leave the other leg unchanged in effect. Whether the
   emitted modify carries only the edited leg or also the other leg at
   its resting value is decided together with BUG-1003 (whose evidence
   suggests Bitunix may reject the single-leg modify body); the
   requirement here is the other leg's price on the venue stays
   unchanged.

Leave the chart-drag path (`CandleChartView.svelte`) untouched in this
item.

## Acceptance criteria

- [x] A component test mounts `TpSlEditModal` for a PROFIT leg whose
      resting `triggerPrice` differs from the sibling LOSS leg's and
      asserts the initial field equals the mounted leg's own trigger;
      repeated for a LOSS leg. It passes without a code change: the edit
      modal was not the cause (see Resolution), so these tests are pins.
      The test that fails before the fix is in the "Set TP/SL" window
- [x] A component test edits one leg's field and asserts the emitted
      `modifyTpSlOrder` call changes only that leg: the other leg's
      resting value remains in effect (either absent from the body or
      sent at its resting value, per the BUG-1003 payload decision) and
      is never replaced by the edited value or a default
- [ ] The live row shape that produced the wrong prefill is recorded
      in this item (field names and relationship only, no ids/prices)
      before the fix lands. Open: the row was never recorded; tracked
      with the live re-check in `docs/TODO.md` #41
- [ ] Live re-check by the account holder: modal opens with the actual
      resting TP and SL values, and nudging + saving one leg updates
      only that leg on Bitunix. Tracked in `docs/TODO.md` #41

## Resolution

Two windows edit TP/SL. `TpSlEditModal`, which this item names, holds one leg
and has no field for the other. The tests for the first two criteria pass on
it without any code change, for both legs. They stay as pins.

The reported picture, a wrong trigger in both an SL and a TP field, is
reproduced in the other window, "Set TP/SL" (`TpSlCreateModal`), which opens
from the position card. A leg without a position-wide plan reached
`TpSlPriceInput` as price 0 and was drawn as a level. On a 10x long that
showed trigger `0`, a target of `-1000` (TP) or `1000` (SL), and the stop
slider at its far end.

`TpSlPriceInput` now shows a leg that is not set as empty, with the slider at
zero and no profit/loss line. Saving was not affected: an unset leg was never
sent.

**Inferred, not confirmed:** that the account holder was looking at "Set
TP/SL". Neither window nor row was recorded, so the third criterion stays
open. A bracket that names a quantity counts as a partial plan, and this
window does not prefill partial plans; its fields open empty even though the
levels rest.

The payload half of the second criterion is decided in BUG-1003.

## Out of scope

- Chart TP/SL drag failures and 30006 surfacing (BUG-1003).
- Generic open-lane behaviour (BUG-1006).
- Confirmation-policy changes.

## Links

- BUG-0983 — TP/SL edit modal synthetic leg id and code-only error
- BUG-1003 — chart TP/SL drag modify failure and payload-shape
  decision
- FEAT-0984 — same-day live session where this was reported
