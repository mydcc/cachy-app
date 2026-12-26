---
id: FEAT-1051
title: Correct Bitunix entries that were synced with wrong amounts
type: feature
status: specced
priority: P1
milestone: none
editions: [community, pro, private]
area: journal
data_class: A
adr: none
depends_on: [BUG-1047, BUG-1014, BUG-1048, BUG-1045, BUG-1049]
---

# FEAT-1051 — Correct Bitunix entries that were synced with wrong amounts

## Problem

Entries synced before
[BUG-1014](../bugs/BUG-1014-synced-bitunix-trades-subtract-fees-twice.md) carry a
wrong net result, status, fees and funding. Known ids are never synced again, so
they stay wrong. Direction, entry price
([BUG-1048](../bugs/BUG-1048-synced-open-position-has-no-entry-price-and-wrong-side.md))
and stop
([BUG-1045](../bugs/BUG-1045-synced-position-loses-stop-loss-and-shows-wrong-rr.md))
of these entries can be wrong too, and R depends on them. That is why this comes
after those fixes.

## Proposal

**Decided by the owner, 2026-12-26:** corrected only when the trader asks for it,
with a before/after preview and a backup first. Never silently, never on a sync.

**Which entries.** Only entries that are all of this: closed, synced from Bitunix
(`isManual` false, the Bitunix position id in `tradeId`, `venuePositionId` empty,
because only live grid entries fill it), of the executing account
(`belongsToSyncedAccount` in `src/services/syncService.ts`), without the net mark
of BUG-1014. Old entries that name no account are listed separately, because
nothing proves which account they belong to. Never manual, paper, bot or live grid entries, and
never open ones. The preview lists what it leaves out and why.

**Where the values come from.**

1. The venue. The history can be read for one position id; the live grid already
   does (`readPositionHistory` in `src/stores/liveGridMount.ts`). Whether Bitunix
   still answers for old positions is not known.
2. If the venue does not answer: `net - fundingFee + totalFees - |fundingFee|`.
   This holds for received and paid funding, but only for the entries named
   above. On an open, manual or already corrected entry it gives a wrong result.
   It is also wrong for an entry the trader closed by hand (no exit price): the
   sync never computed that result.
   The preview marks these values as calculated. The formula gives only net,
   fees, funding and status. Direction and stop come from the venue or stay
   unknown.

Status, fees, funding, direction, stop, R and efficiency are corrected together.
A corrected entry carries the
net mark of BUG-1014, so it is never corrected twice. A value that stays unknown
is shown as unknown. The trader's notes, tags and
screenshot are not touched.

**Backup.** The existing backup on the device, taken and read back before the
first change. If it fails, nothing is changed.

## Money consequence

Until corrected, statistics and past results stay wrong. Applied to the wrong
entry, the correction itself would falsify a result, so the choice of entries
matters more than the formula.

## Acceptance criteria

- [ ] The live example of BUG-1014 is corrected from -0.0012 to +0.0322 and `Won`, by the venue's values and by the formula
- [ ] A test with paid funding gives the right net
- [ ] Manual, paper, bot, live grid, open and already right entries are unchanged, each with a test
- [ ] Entries of another account are unchanged
- [ ] A wrong direction and a wrong stop are corrected from the venue's data; without it they are shown as unknown
- [ ] A second run changes nothing, also after CSV export and import
- [ ] Nothing is changed before the trader's click, or if the backup fails
- [ ] The preview shows before and after, the source of the value, and what is left out
- [ ] Cancelling or an error halfway leaves the journal as it was
- [ ] New texts exist in German and English

## Out of scope

Bitget entries; correcting without the trader's click.

## Open questions

- Does Bitunix answer for positions that are months old?

## Links

[BUG-1014](../bugs/BUG-1014-synced-bitunix-trades-subtract-fees-twice.md),
[ADR-0032](../../adr/0032-an-unreadable-journal-is-saved-before-it-is-replaced.md)
