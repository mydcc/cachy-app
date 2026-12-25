---
id: FEAT-0914
title: Test the live grid's sidebar stop and trend withdrawal on a real account
type: feature
status: done
priority: P1
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: ADR-0027
depends_on: []
---

# FEAT-0914 — Test the live grid's sidebar stop and trend withdrawal on a real account

Manual check by the owner, on a real account with the smallest size. No agent can do it.

## Problem

The sidebar control of a live grid (#4843) and the trend withdrawal (#4846, #4848) are covered by tests against a stand-in venue only.

## Proposal

1. Start a live grid with a trend filter and compare its resting orders with the venue.
2. Switch to another account: the sidebar must not control the grid there (BUG-0910).
3. Switch back and stop the grid from the sidebar. Check on the venue what is left.
4. Run a grid until its trend filter turns false at a candle close: the openings must be gone on the venue, the closes of held steps must stay.
5. Stop that grid: it must not fail with `cancel-failed`.

Run 2026-12-25 (Bitunix, SOLUSDT short, 25 USDT, hedge mode): the grid showed
"Active" without any resting order, "Resume live" was refused
([BUG-1034](../bugs/BUG-1034-live-grid-places-no-orders-and-hides-why.md)).
Stopping it from the sidebar succeeded; with no resting order this does not
prove the cancel. All steps stay open.

Later the same day, after releasing the kill switch, a new short grid with
trend filter placed 3 resting orders on Bitunix (trader report). Prices and
quantities were not compared yet.

Step 1 passed (2026-12-25, screenshots): Cachy and Bitunix both show three
post-only "open short" orders at 61.04, 61.45 and 61.85, 0.13 SOL each, about
23.96 USDT at 2x isolated.

Step 2 passed, with paper mode as the other account (the trader has no way to
switch to a second account): the three orders left Bitunix at once, the live
grid read "Account unavailable" without pause or stop.
Back in live mode the grid was active at once and had its three orders again
about 20 seconds later (trader report).

Step 3 passed (2026-12-25, trader report): "Stop" in the sidebar removed the
three orders on Bitunix at once, with a notification and sound in Cachy and no
error. Placing the orders after a start took up to about ten seconds; the cause
of the delay is not known.

Step 4 passed (2026-12-25, screenshots and trader report): short grid with
trend filter "close at most 60.90". After the filter turned false, the two
resting sells were gone from Bitunix; position (0.13 SOL), close order at 60.48
and position stop at 65.70 stayed, and the grid showed the trend filter hint.
The way back passed too: with the price below 60.90 again, both sells were
placed again (Bitunix order time 20:19:01, history also shows 20:12).
The late stop after the fill is
[BUG-1037](../bugs/BUG-1037-live-grid-position-gets-its-venue-stop-late.md).

Step 5 passed (2026-12-25, trader report): stopping the grid with an open
position removed every order and the position on Bitunix and in Cachy; no
failure was reported.

Deviations found and filed: BUG-1034, BUG-1035, BUG-1036, BUG-1037, BUG-1038,
BUG-1039, BUG-1040.

A refused cancel cannot be provoked reliably. Its retry (BUG-0912) is checked only if the venue refuses one.

## Money consequence

An opening that stays on the venue can fill into a position the trader believes withdrawn.

## Acceptance criteria

- [x] Steps 1 to 5 recorded here with their result
- [x] Every deviation is filed as its own bug

## Out of scope

Fixes for what the test finds.
