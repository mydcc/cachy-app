---
id: BUG-1034
title: "A live grid places no orders and does not say why"
type: bug
status: specced
priority: P1
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: ADR-0027
depends_on: []
---

# BUG-1034 — A live grid places no orders and does not say why

## Symptom

A live short grid (SOLUSDT, 3 levels, 25 USDT, Bitunix in hedge mode) showed
"Active" but no order appeared in Cachy or on Bitunix. After a pause, "Resume
live" is refused with only "The grid action was refused." (trader report and
screenshots, 2026-12-25).

## Evidence

**Derived:** `gridRefusalKey.ts` maps every unlisted reason to that sentence,
including the message of a failed order placement (`firstError` in
`gridRuntime.ts`). The sidebar does not log the reason.

Second start the same day: "Active", price 60.92 inside the range
60.63 to 61.84, no resting order, no order request sent (network tab, screenshot).

**Inferred, not confirmed:** with a price inside the range, only the trend filter
is left to hold the openings back. The filter (close at most 61.5) should pass,
so its candle was possibly never read, as in
[BUG-1032](BUG-1032-grid-backtest-reads-a-single-candle.md). No trend hint was
shown, although the sidebar has one for an unread or blocking filter. That speaks against the guess, unless the view was stale. Test: start the same grid
without the filter.

Third attempt, trend filter removed: "Start live" is refused with the generic
sentence and no order request is sent. **Inferred:** the placement now runs and
fails inside Cachy before anything reaches the venue.

**Derived:** the placement warning uses the log category `alerts`, which the
default `logSettings` do not list, so it is only printed in debug mode.

Later start of the same grid, filter in place: the grid shows "Trend filter not
read yet (data missing): no new entries". **Demonstrated:** the filter's candle
is missing for SOLUSDT 1m, which holds back every opening. Why it is missing is
open. A link to [BUG-1032](BUG-1032-grid-backtest-reads-a-single-candle.md) is
less likely than first thought, but not ruled out until that cause is tested.

Same session, console (screenshot): "[LiveGrid] The venue's book could not be
read; placements wait — apiErrors.missingCredentials" from
`readVenuePositions`. When it was logged and whether it still applies is not
known.

**Cause found** (console in debug mode, 2026-12-25): every opening order was
refused with `OrderRefusedError: Order refused: killSwitch`. The kill switch was
engaged. Neither the start dialog, the refusal nor the active grid said so.

## Fix

Name the kill switch and every other refusal, or the venue's own message, in the
start dialog and at the grid; show on an active grid why it has no resting order.

## Money consequence

The trader believes a grid is trading when it is not, and cannot tell whether
repeating the action is safe.

## Acceptance criteria

- [ ] With the kill switch engaged, the start dialog and the grid say so; a test
      covers it
- [ ] A refused placement names its reason at the grid
- [ ] An active grid without resting orders says why
- [ ] New texts exist in German and English

## Out of scope

The grid's placement rules.
