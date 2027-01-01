---
id: BUG-1084
title: A flush with nothing to save leaves the next journal save looping
type: bug
status: done
priority: P0
milestone: none
editions: [community, pro, private]
area: data
data_class: A
adr: none
depends_on: []
---

# BUG-1084 — A flush with nothing to save leaves the next journal save looping

## Symptom

After a journal flush that had nothing to write, the next change is never stored
and the tab stops responding until it runs out of memory.

## Evidence

A test that flushes an unchanged journal and then adds a trade ran out of heap.

## Cause

`save()` assigned `inFlightSave` after its body could already have finished and
cleared it, so a settled promise stayed in place. Every later save waited for it
and called itself again.

## Fix

The caller that started the save clears `inFlightSave` after awaiting it.

## Acceptance criteria

- [x] A test reproduces the defect and fails without the fix
- [x] The test passes with the fix
