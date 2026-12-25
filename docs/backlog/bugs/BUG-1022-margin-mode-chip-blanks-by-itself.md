---
id: BUG-1022
title: "Margin mode chip loses the word Isolated and gets it back without user input"
type: bug
status: specced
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

## Fix

Reproduce first and confirm which read updates which stamp. Then refresh the
older half before it crosses the limit, or keep the last value visibly marked as
being re-read. The pairing protection of BUG-0409 stays: never show two halves
from different eras as current.

## Acceptance criteria

- [ ] A test with skewed stamps reproduces the blank chip and fails without the fix
- [ ] An idle, connected panel does not blank and restore the margin mode by itself
- [ ] A half that cannot be re-read is still not shown as current

## Out of scope

The order gate's account-state freshness rule.
