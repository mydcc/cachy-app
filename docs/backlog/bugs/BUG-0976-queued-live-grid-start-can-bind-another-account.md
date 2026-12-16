---
id: BUG-0976
title: A queued live grid start can bind an account the trader did not confirm
type: bug
status: in-progress
priority: P1
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: ADR-0031
depends_on: []
assignee: claude
---

# BUG-0976 — A queued live grid start can bind an account the trader did not confirm

Branch: `fix/live-grid-confirmations`

## Problem

The confirmation of BUG-0975 names one account and checks it when the button is
pressed. `startGridBot` takes no account. `startGrid` waits behind the live
lock and reads the executing account only when its turn comes. If the trader
switches to another Bitunix account while the start waits, an unbound grid (a
first start, or a "Run live" copy) is bound to that other account. A resume is
not affected, because the grid is already bound.

Found by code review. Reproduced in `gridRuntime.live.test.ts`; fixed on branch
`fix/live-grid-confirmations`, in the pull request of BUG-0975.

## Money consequence

Real orders on an account the trader did not confirm.

## Acceptance criteria

- [x] A live start or arming refuses, and places nothing, when the executing
      account differs from the one the confirmation named
- [x] A live start, arming or resume whose grid is edited while it waits or
      loads refuses with `grid-changed` and places nothing
- [x] A Run live copy refuses when its paper grid changed after the confirmation

## Out of scope

The confirmation dialog itself.
