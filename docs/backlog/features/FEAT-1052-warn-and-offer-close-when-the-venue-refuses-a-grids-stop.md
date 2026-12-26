---
id: FEAT-1052
title: Warn and offer "Close now" when the venue keeps refusing a live grid's stop
type: feature
status: done
assignee: claude
priority: P1
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: ADR-0031
depends_on: [BUG-1037]
---

# FEAT-1052 — Warn and offer "Close now" when the venue keeps refusing a live grid's stop

Split from BUG-1037, which places the stop within seconds and retries.

## Problem

When the venue keeps refusing the stop, the grid withdraws its openings and tries
again every second. The trader sees none of it: the refusal is only in the log.
The position has no stop on the venue, and a closed tab leaves only liquidation.

## Proposal

**Decided by the owner, 2026-12-26 (ADR-0031 decision 5):** the grid keeps the
openings withdrawn, keeps retrying, warns that the position has no venue stop,
and offers "Close now" at the warning. Nothing closes unasked. The exposure lasts
until the trader reacts; the in-app stop works only while Cachy runs. Rejected:
closing automatically after a time limit, because a short venue fault would
realise a loss nobody asked for.

**"Close now"** closes the position the warning is about, and ends the grid:

- The confirmation names account, symbol, side and quantity.
- At the click Cachy reads the position again. It sends nothing if the executing
  account is not the grid's account (ADR-0031 decisions 3 and 4), if that
  `positionId` is gone, or if a stop rests by now, and says which.
- While the grid still has to reconcile, its close path refuses
  (`liveGridEnvironment.ts`). The click then reconciles first; if that fails,
  Cachy says so and points to closing the position by hand.
- A second click while a close is under way does nothing.
- Afterwards it checks that the position is closed. The grid ends as after a stop
  at the venue and opens nothing new.

## As built

- The warning shows right after a refusal, otherwise once a position has had no
  stop for 10 seconds.
- A neutral grid holding both sides closes both, the unprotected one first: the
  grid ends as after a stop at the venue, and the question names every position.
- A stop list that cannot be read does not block the close: the trader asked to
  get out. An unreadable position book does.
- A close that fails after the click is retried like any stop of the grid, even
  if a stop rests by then: the trader asked to get out, and going back to active
  would lay orders again.

## Acceptance criteria

- [x] While a position has no venue stop, the grid says so
- [x] A test with a lasting refusal keeps retrying, places no opening and closes nothing by itself
- [x] "Close now" closes only on the trader's click, once, and only the positions its question names, on the grid's account; each refusal case has a test
- [x] New texts exist in German and English

## Out of scope

- The distance of the stop, and a stop the trader moved (BUG-1039).

## Links

- [ADR-0031](../../adr/0031-a-live-grid-trades-one-account-inside-the-traders-own-limits.md), decision 5
- `protect` in `src/services/alertEngine/liveGridEnvironment.ts`
