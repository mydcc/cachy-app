---
id: BUG-0884
title: After an account switch a live grid asks for the previous account's cached orders
type: bug
status: done
priority: P2
milestone: none
editions: [community, pro, private]
area: execution
data_class: A
adr: ADR-0031
depends_on: [BUG-0883]
assignee: claude
branch: fix/live-grid-cache-per-account
---

# BUG-0884 — After an account switch a live grid asks for the previous account's cached orders

## Symptom

After switching away from an account on which a live grid left closes
resting, live grids on the new account place nothing.

## Evidence

**Derived.** The live book's order cache lives as long as the mount
(`src/services/alertEngine/liveGridWiring.ts`) and is not cleared or split on
an account switch. Leaving an account withdraws openings only (ADR-0031
decision 12), so resting closes stay cached. The next read asks their detail
under the new account's keys (`readVenueSnapshot`), and an unanswered one
keeps the book owed. BUG-0883 deliberately offers no settlement for it there.

## Cause

The cache carries no account.

## Fix

The book caches orders per account, so only the executing account's orders are
read and asked for. What was cached for the other account survives until it
executes again, so its fills are not lost.

A queued fill is journalled only under the account its grid is bound to, an
order answered after a switch is not listed in the new account's book, and a
rotated account session drops the read in flight. A start or an arming
that binds a grid to another account drops, and logs, the fills still queued
from the previous one. A failed read and a run of refusals delay only the
account session they happened in.

## Acceptance criteria

- [x] A test reproduces the halt on the second account and fails without the fix
- [x] Switching back still books a fill that happened in between
- [x] The second account's slot check sees none of the first account's orders
- [x] A fill still queued at the switch is not journalled under the second account

## Out of scope

- Trading two accounts at once.

## Links

- [`BUG-0883`](BUG-0883-live-grid-stalls-on-an-order-the-venue-forgot.md)
- [ADR-0031](../../adr/0031-a-live-grid-trades-one-account-inside-the-traders-own-limits.md)
