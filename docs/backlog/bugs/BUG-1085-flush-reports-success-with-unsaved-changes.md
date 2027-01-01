---
id: BUG-1085
title: A journal flush can report success while a newer change is still unsaved
type: bug
status: done
assignee: opencode
priority: P2
milestone: none
editions: [community, pro, private]
area: data
data_class: A
adr: none
depends_on: []
---

# BUG-1085 — A journal flush can report success while a newer change is still unsaved

## Symptom

`flush()` returns `true` although a change made during its last write is not yet
stored. The debounce timer saves it later; a killed tab loses it, and the exchange
sync has already marked the history as synced.

## Evidence

Found by the money-safety and silent-failure reviews of BUG-1084 by reading the
code; not reproduced in a test.

## Cause

`flush()` judges success by the retry counter only, not by whether unsaved changes
remain. Related: if the error handler inside `save()` itself threw, a waiting save
request would be dropped with the rejection.

## Acceptance criteria

- [x] A test adds a change during an in-flight flush and fails without the fix
- [x] `flush()` returns `true` only when nothing is left to save, or saves it first
- [x] A rejected in-flight save does not drop a waiting save request

## Out of scope

Writes blocked by a reload or restore (BUG-1082, BUG-1083).

Branch: `fix/journal-flush-reports-unsaved`.
