---
id: BUG-0890
title: A fill reported after a rebinding is booked under the new account
type: bug
status: specced
priority: P3
milestone: none
editions: [community, pro, private]
area: execution
data_class: A
adr: ADR-0031
depends_on: [BUG-0888]
---

# BUG-0890 — A fill reported after a rebinding is booked under the new account

## Symptom

A fill of the previous account's order that is only reported once the grid is
bound to another account is journalled under the new one.

## Evidence

**Derived.** The fill book stamps a fill with the account executing when it is
seen (`src/services/alertEngine/liveGridVenue.ts`), and the run books it under
the executing account (`src/services/alertEngine/liveGridEnvironment.ts`).
Nothing ties an order id to the account it was sent on. Whether a venue message
can still arrive that late has not been observed.

**Reviewed 2026-12-06, still unobserved.** A rebinding needs a grid that is
`armed` or closed (`GridRunningError` otherwise), and a running live grid acts
only on its own bound account (`checkLiveRun`, `account_unavailable`). A stop
cancels first and closes only once every order is gone, so the window is a venue
fill that races the cancel and is reported after the grid is closed and bound
elsewhere. No journal or log shows it; the owner has not met it. It stays
`specced` and outside the "complete GridBot" goal until a trace exists, or until
the owner decides to close the window defensively (hold a fill whose order is not
known to the executing account, instead of booking it).

**Reviewed 2026-12-06, still unobserved.** A rebinding needs a grid that is
`armed` or closed (`GridRunningError` otherwise), and a running live grid acts
only on its own bound account (`checkLiveRun`, `account_unavailable`). A stop
cancels first and closes only once every order is gone, so the window is a venue
fill that races the cancel and is reported after the grid is closed and bound
elsewhere. No journal or log shows it; the owner has not met it. It stays
`specced` and outside the "complete GridBot" goal until a trace exists, or until
the owner decides to close the window defensively (hold a fill whose order is not
known to the executing account, instead of booking it).

## Cause

Orders are not remembered per account.

## Fix

Remember the account each grid order was sent on, journal its fills under it
and price a close off that account's set-aside opening (`<slot>@<account>`).
Without the opening the close books only its fees as realised PnL.

## Acceptance criteria

- [ ] A test reports an old order's fill after a rebinding and fails without the fix
- [ ] The fill is journalled under the account the order was sent on
- [ ] A late close is priced off that account's opening

## Out of scope

- Trading two accounts at once.

## Links

- [`BUG-0888`](BUG-0888-rebinding-a-live-grid-drops-its-waiting-fills.md)
