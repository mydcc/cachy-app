---
id: BUG-1083
title: A journal save during a full restore overwrites the restored journal
type: bug
status: done
priority: P1
milestone: none
editions: [community, pro, private]
area: data
data_class: A
adr: none
depends_on: []
---

# BUG-1083 — A journal save during a full restore overwrites the restored journal

## Symptom

A trade saved, a debounced save, or closing the tab while a backup is restored can
write the journal from before the restore over the restored one.

## Evidence

Reported by the money-safety review of BUG-1082.

## Cause

The restore queued its write like any other. Writes queued after it, and WAL
appends, were not held back.

## Fix

The restore fences the journal storage: until the store has read the device
again, no other commit or WAL append is accepted. A restore that fails keeps what
was entered meanwhile.

## Acceptance criteria

- [x] A test reproduces the defect and fails without the fix
- [x] The test passes with the fix

## Out of scope

Another tab overwriting the journal (BUG-1081).
