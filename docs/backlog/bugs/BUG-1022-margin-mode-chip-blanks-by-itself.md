---
id: BUG-1022
title: "Margin mode chip loses the word Isolated and gets it back without user input"
type: bug
status: done
assignee: opencode
priority: P2
milestone: none
editions: [community, pro, private]
area: ui
data_class: none
adr: none
depends_on: []
---

# BUG-1022 — Margin mode chip blanks by itself

## Symptom

The chip `Isolated • One-way` briefly lost the word `Isolated`, which then came
back. The trader had not touched anything.

## Evidence

**Demonstrated** (2026-12-25, trader observation on a live Bitunix account; the
screenshot shows the normal state, not the blank one).

**Derived** from `components/inputs/ExchangeAccountControls.svelte`: the older of
the two halves is replaced by `—` when the margin and position mode stamps differ
by more than 120 s (`MODE_PAIR_MAX_SKEW_MS`, BUG-0409). The two halves are
stamped by different reads.

**Inferred, not reproduced:** the position mode is re-stamped by account and
position reads while the margin mode stamp ages, until another read refreshes it.

Seen again 2026-12-25 in two screenshots (`— • One-way`, with open positions),
including while the Close All dialog was open.

**Demonstrated** (2026-12-27, live Bitunix account, 1.6.0-beta.748): the margin half
went blank 121 s after it was read, in one-way and in hedge mode, although nothing had
changed on the account. Clicking the chip or changing the symbol brought it back for
two minutes.

## Cause

The position mode is stamped again by the account read that repeats every 5 s
(`src/stores/liveBalanceSync.svelte.ts`). The margin mode is read only on a symbol
change, on focus, when the chip is opened or when a push disagrees with it. So the gap
between the two always reaches the limit.

## Fix

Read the older half again before the gap reaches the limit, while the chip is visible.
This narrows the "read on events only" rule of
[BUG-0409](BUG-0409-mode-chip-stale-after-change.md) for this half. Its protection
stays: two halves from different times are never shown as current. If the read fails,
the half goes blank as today and the chip says why.

## Money consequence

The trader cannot see whether the next order is isolated or cross.

## Acceptance criteria

- [x] With mocked reads and fake timers, stamps that start 60 s apart and time that advances 180 s, the older half is read again before the gap reaches 120 s and the chip never blanks; the test fails without the fix
- [ ] Verified live: an idle panel keeps both halves for five minutes
- [x] An idle, connected panel does not blank and restore the margin mode by itself
- [x] A half that cannot be re-read is not shown as current, and the reason is available to a screen reader
- [x] No extra read runs while the page is hidden, the chip is not on the screen, in paper mode or for an exchange without account settings
- [x] A margin mode changed on Bitunix is shown after the next read

## Done

On branch `fix/bug-1022-margin-chip`. Once the two stamps are 90 s apart the
older half is read again, at most once per 10 s while that fails.

**Open:** the live check, after the next beta is deployed.

## Out of scope

The order gate's account-state freshness rule.
