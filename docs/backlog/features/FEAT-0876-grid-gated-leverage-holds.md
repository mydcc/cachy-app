---
id: FEAT-0876
title: Require every grid to state its own leverage and gate a resume
type: feature
status: done
priority: P2
milestone: none
editions: [community, pro, private]
area: alerts
data_class: none
adr: ADR-0027
depends_on: [FEAT-0874]
assignee: opencode
branch: feat/grid-required-leverage
---

# FEAT-0876 — Require every grid to state its own leverage and gate a resume

## Problem

The liquidation gate (FEAT-0874) checks a grid at start, at the leverage it
will fill at. A grid that states no `leverage` of its own fills at the
account's leverage when each level fills, not when it started. Raising the
account leverage after start books later fills at a leverage the gate never
checked, so the liquidation can move in front of the stop. A resume is not
gated either.

## Decision

Every grid states its own leverage; the account fallback of FEAT-0869 goes.
This is how the futures grid bots of the large venues work: the leverage is a
parameter of the bot, set when it is created, not read from the account. The
leverage is then part of the checked document — hashed, visible, in the
backup — and any change to it is an edit, which the gate checks again.

Pinning the gated leverage in the runtime record was the alternative. It was
dropped: it keeps the number the bot really uses out of the document and
needs its own rules for edit, restart and restore.

The document schema keeps `leverage` optional, so a stored grid from before
still loads, evaluates, reconciles and stops. The requirement is enforced
where new exposure begins: saving in the editor, and start, arming and resume
in the runtime.

## Acceptance criteria

- [x] The editor requires a leverage, prefilled with the account's leverage
      for the symbol, and refuses to save without one.
- [x] Start and arming refuse a grid without its own leverage with
      `leverage-required`; the list names the reason.
- [x] A running grid without its own leverage withdraws its resting opening
      orders and places no new one; its counter-orders and stops keep
      working, and the list says why it opens nothing.
- [x] Opening fills are always booked at the grid's own leverage; the runtime
      no longer reads the account's.
- [x] A resume runs the liquidation gate on the run's current window and
      its moved stop, and refuses or asks like a start; a risk accepted at
      start for the same strategy is not asked again.
- [x] A confirmation covers the risks the trader was shown; an offer to
      confirm lapses once the grid's state changes.

## Out of scope

Re-gating a running window on every trail shift (FEAT-0872), live exchange
leverage.
