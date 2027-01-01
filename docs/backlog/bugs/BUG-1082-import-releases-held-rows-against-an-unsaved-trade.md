---
id: BUG-1082
title: A CSV import can release a held row against a trade that is not saved yet
type: bug
status: done
priority: P2
milestone: none
editions: [community, pro, private]
area: data
data_class: A
adr: none
depends_on: []
---

# BUG-1082 — A CSV import can release a held row against a trade that is not saved yet

## Symptom

A trade that enters the journal while an import is being saved can release its
held row, which lifts the daily loss hold. If saving that trade then fails and
the app reloads, both the trade and the hold are gone.

## Evidence

Reported by the money-safety review of FEAT-1079. `importFromCSV` released rows
against the journal as read after the save.

## Cause

Entries read after the save were treated as saved.

## Fix

Release only against entries that were in the journal before the save and are
unchanged after it. An entry replaced meanwhile keeps its row held.

The save itself no longer reports success when its commit was skipped by a clear
or reset, or when a reload overtook it; a restore whose journal write is skipped
fails. When a row that should be free stays held, the import says so.

While blocked, closing the tab still writes single changes to the WAL, never the
whole journal. The skipped batch is kept: a reload that preserves pending edits
saves it, a restore drops it. A failed restore reloads the journal, so the block
ends without losing edits.

## Acceptance criteria

- [x] A test reproduces the defect and fails without the fix
- [x] The test passes with the fix

## Out of scope

Another tab overwriting the journal (BUG-1081).
