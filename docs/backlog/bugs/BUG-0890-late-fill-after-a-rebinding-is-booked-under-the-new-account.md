---
id: BUG-0890
title: A fill reported after a rebinding is booked under the new account
type: bug
status: done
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

## Cause

Orders are not remembered per account.

## Fix

Owner decision, 2026-12-06: a grid belongs to one account for good, and an
account's grids are invisible under any other. A stored binding is never
replaced — not by the trader's own start or arming either
(`liveGridPrecheck`, `src/services/alertEngine/liveGrid.ts`): a start on another
account is refused with `account_unavailable`. A grid never bound still takes
the executing account on its first confirmed start. To use another account the
trader makes a new grid there.

This removes the cause instead of guarding the booking: with no rebinding, a
fill of an account's order can only ever be booked under that account (the fill
book already holds another account's fills, BUG-0884). The release and
re-binding hooks of BUG-0888 stay for the never-bound case. No per-order account
memory is needed.

## Acceptance criteria

- [x] A start or an arming on another account than the stored one is refused, and fails without the fix (`liveGrid.test.ts`, `gridRuntime.live.test.ts`)
- [x] Nothing moves on the refusal: binding, waiting fills, openings, orders
- [x] A grid never bound still binds on its first confirmed start

## Out of scope

- Trading two accounts at once.

## Links

- [`BUG-0888`](BUG-0888-rebinding-a-live-grid-drops-its-waiting-fills.md)
