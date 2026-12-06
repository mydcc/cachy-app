---
id: BUG-0889
title: An unreadable fill store blocks every grid deletion with no repair
type: bug
status: done
assignee: claude
priority: P2
milestone: none
editions: [community, pro, private]
area: execution
data_class: A
adr: ADR-0031
depends_on: [BUG-0887]
---

# BUG-0889 — An unreadable fill store blocks every grid deletion with no repair

## Symptom

If the stored fill marks cannot be read, or one queued entry names no grid, no
grid can be deleted. The app offers no way to repair it short of clearing the
site's data.

## Evidence

**Derived.** `gridJournalHold`
(`src/services/alertEngine/liveGridFillHold.ts`) answers `unreadable` for every
grid in that case.

## Cause

BUG-0887 fails closed on purpose: an unread fill is not proof there is none.

## Fix

Let the trader see what is stored and discard it with an explicit confirmation
that names the consequence. Never discard it on its own.

Branch `fix/live-grid-unreadable-fill-store`. The engine rewrote its fill marks
on the next fill and so dropped what it could not read. A mark it cannot read now
stays where it is, nothing of that order is booked and its grid places nothing
while the rest of the book goes on (a stored text that cannot be read at all halts
every grid; other damage that names no grid halts one only once its order is
reported); anything else a write
would lose is set aside first, and while that fails nothing is written. The refused delete shows
the damaged data and offers to discard exactly that; readable fills stay. An
unreadable journal is reported as such (BUG-0891).

## Acceptance criteria

- [x] A test with an unreadable store reaches a deletable grid only through the
      explicit confirmation
- [x] Nothing is discarded without it

## Out of scope

- Guessing the contents of an unreadable entry.

## Links

- [`BUG-0887`](BUG-0887-waiting-fill-of-a-deleted-grid-is-never-journalled.md)
