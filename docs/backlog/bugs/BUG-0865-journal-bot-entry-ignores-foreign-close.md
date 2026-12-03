---
id: BUG-0865
title: A bot's journal entry ends at its last own close and drops the flash close that really ended it
type: bug
status: done
priority: P2
milestone: none
editions: [community, pro, private]
area: alerts
data_class: none
adr: none
depends_on: []
assignee: opencode
branch: fix/journal-bot-entry-foreign-close
shipped: unreleased
---

# BUG-0865 — A bot's journal entry ends at its last own close and drops the flash close that really ended it

## Symptom

A grid's journal entry reads "Won" with an exit price below its entry, a size
smaller than what the grid bought, and an exit time before the position was
actually flat. The close that really ended the position (a flash close, or a
manual close of the whole position) is missing from the entry, together with
its PnL.

## Evidence

**Demonstrated.** A paper session on 2026-12-03: position `paper-pos-199`
(SOLUSDT long grid). Its journal entry was closed with exit date 13:51:27, size
19.76, exit 64.19 and net 4.62, while the position still held 0.84 SOL. It
was flat only at 13:53:44, after two more opening fills and a flash close of
1.68 (+0.88) that the entry never counted. A replay of the 97 fills through
the paper exchange reproduces the book exactly. Two cases in
`src/services/paperJournalService.test.ts` (`BUG-0865 …`) reproduce it: a
flash close after a partial bot close, and a flash close after a manual add.
Both fail without the fix and pass with it.

## Cause

`completeClosedEntries` completes a bot entry with every fill of the
position, but `completeBotShareEntries` (and the open-entry refresh) filter
for fills whose `origin` is the bot. A flash close or close-all carries no
origin. So the bot's own filter cannot see it, and the bot's entry is
finished from the bot's closes alone. Without bot attribution a flash close
also cannot say how much of it belonged to the bot's share inside a netted
position.

## Fix

`applyClose` reports which part of the bot's share a close by someone else
took, priced against the bot's own entry. `recordFill` stores that on the
fill (`botShareQty`, `botShareFee`, `botShareRealizedPnl`, persisted and
validated). The journal splits such a fill: the bot's part goes to the bot
entry and the rest to the manual entry. An entry is always completed from
the fills of the share it describes (`totalsForEntry`), whoever closed the
position.

## Acceptance criteria

- [x] A test reproduces the defect and fails without the fix
- [x] The test passes with the fix
- [x] A bot entry ended by a flash close counts that close: size, exit price,
      exit time and net PnL
- [x] After a manual add, the bot entry gets only its own share of the flash
      close, priced against the bot's entry

## Out of scope

- Rewriting entries that were already completed wrongly before the fix.
- Per-cycle grid profit (matched profit) in the journal; a separate feature.

## Links

- Related: BUG-0875, BUG-0864
