---
id: BUG-0893
title: Loading the journal keeps the last 1000 entries and the next save drops the rest
type: bug
status: specced
priority: P2
milestone: none
editions: [community, pro, private]
area: journal
data_class: A
adr: none
depends_on: []
---

# BUG-0893 — Loading the journal keeps the last 1000 entries and the next save drops the rest

## Symptom

A stored journal with more than 1000 entries is cut to the last 1000 on the
next save, with no copy of the older entries.

## Evidence

**Derived, not reproduced.** `JournalManager.load`
(`src/stores/journal.svelte.ts`) slices the parsed array to the last 1000
entries into `entries`; `persistNow` and `save` write `entries` back.
Found in the review of BUG-0892.

## Cause

The display limit is applied to the stored data, not only to what is shown.

## Fix

Keep what is above the limit out of view but in the stored text, or refuse to
write a shorter journal without a kept copy.

## Acceptance criteria

- [ ] A test with 1001 stored entries leaves all 1001 stored after a save

## Out of scope

- Changing the limit.

## Links

- [`BUG-0892`](BUG-0892-journal-store-overwrites-an-unreadable-journal.md)
