# ADR-0032: An unreadable journal is saved before it is replaced, and only on the trader's word

- **Status:** Proposed
- **Date:** 2026-12-06
- **Deciders:** mydcc

## Context

A live grid with a fill still owed to the journal must not be deleted: only its
document can journal that fill (BUG-0887). Whether a fill is owed is read off
the stored journal (`tradeJournal`, `journalOnDevice` in
`src/services/alertEngine/liveGridFillHold.ts`). When that text cannot be
parsed, nothing tells a booked fill from an owed one, and `gridJournalHold`
answers `journal-unreadable`. The grid then cannot be deleted, and the app
offers no way to save, repair or reset the journal ([`BUG-0891`](../backlog/bugs/BUG-0891-unreadable-journal-blocks-grid-delete.md)).

Facts that argue against a simple "reset it":

- The journal is Class A ([ADR-0001](0001-local-first-boundary.md)): it is the
  trader's tax and performance record, and it exists only on the device.
- An unparsable text is often mostly intact (truncation, one bad byte). Replacing
  it destroys what a repair could have kept.
- Guessing which fills are booked would double-book or drop money, which is
  out of the question.
- Backups (`backupService.ts`, `autoBackupService.svelte.ts`) read the journal
  through validation, so a corrupt journal may be absent from them.

## Decision

1. An unreadable journal stays a hold. Nothing infers a journal entry and
   nothing deletes the journal implicitly, in any code path.
2. The trader can **save the unreadable text verbatim** (a file download of the
   raw string) before anything replaces it. This is offered where the hold is
   shown, not only in settings.
3. Only after the save, and on an explicit second confirmation that names what
   is lost, the trader can **reset the journal to empty**. Reset writes `[]`; it
   keeps no partial parse.
4. A reset does not release the grid, and it books nothing by itself. A fill
   still stored for the grid may or may not have been in the lost journal, and
   nothing can tell which. The grid stays held, and the trader is shown each
   such fill and decides per fill: **journal it** (knowingly, possibly a
   duplicate of an entry in the saved text) or **discard it**. Nothing is
   decided by default, and no fill is booked or dropped without that answer.
5. Repair by hand stays possible: the trader fixes the text outside the app and
   restores it through the existing backup import. No in-app text editor.

## Consequences

### What this enables

A grid is never stuck behind a journal the trader cannot touch, and the
trader keeps a copy of whatever was there.

### What this costs

A reset can lose journal entries that only the saved text still holds, and the
trader must repair them by hand. The grid stays undeletable until the trader
has answered for every fill still stored for it, which costs a decision and
time, never money.

### What is now forbidden

- Replacing or clearing the journal without a prior save offered in the same
  dialog and a separate explicit confirmation.
- Parsing a damaged journal heuristically to salvage entries.
- Sending the journal text anywhere (Class A).
- Booking or dropping a fill that was stored for a grid before the trader
  answered for it.
- Treating a grid as free of owed fills because the journal could not be read.

## Alternatives considered

- **Reset on the first confirmation, no save:** rejected, it destroys the only
  copy of a record the trader may be able to repair.
- **Salvage entries by lenient parsing:** rejected, guessed entries on a money
  path are worse than a missing entry.
- **Let the grid be deleted without journalling:** rejected, it loses the fill
  BUG-0887 exists to keep.
- **Rely on automatic backups:** rejected, validation can leave a corrupt
  journal out of them, so they cannot be assumed to hold it.
