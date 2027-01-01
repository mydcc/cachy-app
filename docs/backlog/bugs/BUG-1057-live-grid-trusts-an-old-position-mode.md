---
id: BUG-1057
title: "A live grid trusts a position mode of any age"
type: bug
status: done
assignee: opencode
priority: P2
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: ADR-0037
depends_on: []
---

# BUG-1057 — A live grid trusts a position mode of any age

## Symptom

A live grid can start, resume or place an opening order because Cachy remembers
hedge mode, although the account was switched to one-way mode since that was last
read.

## Evidence

**Derived**, found in the review of
[BUG-1033](BUG-1033-refused-live-start-flashes-a-second-grid.md); nobody has seen
it happen.

- `src/stores/liveGridMount.ts` hands the live grid only
  `accountState.positionMode`, without the time or the session it was read in.
- `venueSettings` in `src/services/alertEngine/liveGridWiring.ts` combines it with
  a fresh read of leverage and margin mode. `openingAccountState` then stamps all
  three with the current time, so the 60 s check in the order gate passes however
  old the position mode is.
- An edited API key ends the account session but keeps the mode on display
  (`positionModeSession` in `src/stores/account.svelte.ts`).
- A manual order already checks both: it needs a mode read in the current session
  and at most 60 s ago, reads it again once and refuses otherwise
  ([BUG-1041](BUG-1041-manual-order-refused-on-hedge-account.md),
  `src/services/trade/openTradeSide.ts`).

The balance poll reads the mode every 5 s on Bitunix, so the gap is normally
short. It grows while that poll fails or a background tab slows its timers.

## Cause

The position mode is the only account setting the live grid takes from memory
instead of reading it or checking its age.

## Fix

Give the live grid the mode together with its time and session, and apply the
rule manual orders use: at most 60 s old, same session, one new read if needed,
otherwise refuse with the reason. The stamp passed to the order gate is the older
of the two reads.

The dialog "Run live" shows the same value. It must show "Not read yet" for a
mode the start would not accept.

## Money consequence

A neutral grid needs long and short positions side by side. In one-way mode they
would reduce each other. Whether Bitunix rejects such an order or fills it is not
verified. Refusing costs one new read of the account.

## Acceptance criteria

- [x] A test with a remembered hedge mode older than 60 s fails without the fix,
      for a start, a resume and an opening order of a running grid
- [x] A mode read in an earlier session is not accepted either
- [x] An outdated mode is read again once; if that fails, nothing is sent and the
      reason is shown
- [x] The stamp the order gate checks is never newer than the position mode
- [x] The dialog shows such a mode as not read yet
- [x] Orders that close a position are not held up by this check

## Done

On branch `fix/bug-1057-grid-position-mode`. The live grid and the "Run live"
dialog use the rule of manual orders (`settlePositionMode`,
`currentPositionMode`). The mode is checked for every opening, also while
leverage and margin mode are reused for 30 s. A read stamped ahead of the clock
is no longer reused either.

## Out of scope

- Changing the position mode for the trader
- The 60 s limit itself

## Links

- [ADR-0037](../../adr/0037-a-risk-increasing-order-needs-a-confirmed-current-account.md)
- [ADR-0031](../../adr/0031-a-live-grid-trades-one-account-inside-the-traders-own-limits.md)
- [BUG-1033](BUG-1033-refused-live-start-flashes-a-second-grid.md)
- [BUG-1041](BUG-1041-manual-order-refused-on-hedge-account.md)
