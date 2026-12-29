---
id: BUG-1081
title: An import in a stale tab can overwrite what another tab saved to the journal
type: bug
status: in-progress
assignee: opencode
branch: fix/journal-restore-tab-fence
priority: P1
milestone: none
editions: [community, pro, private]
area: data
data_class: A
adr: none
depends_on: []
---

# BUG-1081 — An import in a stale tab can overwrite what another tab saved to the journal

## Symptom

With two tabs open, a CSV import in the older tab can remove entries the other
tab saved, including a booked loss that the daily loss limit counts.

## Evidence

*Derived*, not reproduced. Reported by the money-safety review of FEAT-1079.
`importFromCSV` builds the new journal from the tab's own `journalState.entries`
and passes it to `journalState.set`, which replaces the stored journal. A search
of `journal.svelte.ts` and `journalStorageService.ts` found no `storage` listener
or `BroadcastChannel` that refreshes another tab.

## Cause

A whole-journal write from a snapshot that may be out of date.

## Fix

CSV import (branch `fix/journal-cross-tab-fence`): the journal is read again
before the review and before the plan, and the import is written as upserts.

Open: the restore, see the note from BUG-1083 below.

## Acceptance criteria

- [ ] A test reproduces the defect and fails without the fix
- [ ] The test passes with the fix

## Out of scope

The store of unresolved import rows, which is read from storage on every check.

## Note from BUG-1083

The restore fence is per tab. Another open tab is not fenced: it can commit, or
append to its own WAL, while this tab restores a backup, and those writes then
sit on top of the restored journal. The fix for this item has to cover restore
as well as CSV import.
