---
id: BUG-0892
title: The journal store overwrites an unreadable journal on its next write
type: bug
status: specced
priority: P1
milestone: none
editions: [community, pro, private]
area: journal
data_class: A
adr: required
depends_on: [BUG-0891]
---

# BUG-0892 — The journal store overwrites an unreadable journal on its next write

## Symptom

If the stored journal text cannot be parsed, the next journal write replaces it
with the entries the page holds, without a kept copy. Everything the old text
still held is gone.

## Evidence

**Derived, not reproduced.** `JournalManager.load`
(`src/stores/journal.svelte.ts`) leaves `entries` empty when the text does not
parse. `persistNow` and `save` then write `JSON.stringify(entries)` over the
stored text; they compare only against the new JSON, not against what could be
read.

## Cause

Loading an unreadable journal looks the same as loading an empty one, so the
store treats the stored text as safe to replace.

## Fix

Per ADR-0032: while the stored text was unreadable at load, the store writes
nothing until the trader has saved the text and reset the journal
(BUG-0891); entries added meanwhile stay in memory and the trader is told.

## Acceptance criteria

- [ ] A test with an unreadable stored journal and a new entry leaves the stored
      text unchanged and tells the trader
- [ ] After the BUG-0891 reset the held entries are written

## Out of scope

- Repairing the text.

## Links

- [`ADR-0032`](../../adr/0032-an-unreadable-journal-is-saved-before-it-is-replaced.md)
- [`BUG-0891`](BUG-0891-unreadable-journal-blocks-grid-delete.md)
