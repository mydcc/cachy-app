---
id: FEAT-0895
title: Move the bot track record into its own journal tab
type: feature
status: done
priority: P2
milestone: none
editions: [community, pro, private]
area: ui
data_class: none
adr: none
depends_on: [FEAT-0812]
size: S
---

# FEAT-0895 — Move the bot track record into its own journal tab

## Problem

FEAT-0812 put one card per bot between the journal's filter bar and its trade
rows. That reads well with three bots and badly with thirty: a deleted rule
keeps its record forever, so the card grid only grows and pushes the rows the
trader is actually working with further down. The record is a review surface,
not a filter, and it does not belong inside the primary workflow.

## Proposal

- Add a fourth journal main tab, **Bot Track Record**, after Deep-Dive
  Analytics.
- Render the card grid only there, using the space the tab gives it.
- Keep the card's affordance: clicking a card narrows the journal to that bot
  and opens the Trade Journal tab, because the rows are the answer to the
  click. "Show all trades" clears the filter and stays in the bot tab.
- Leave the origin/bot dropdown in the Trade Journal tab; filtering stays
  available without the cards.

## Acceptance criteria

- [x] The main tab strip has a fourth tab after Deep-Dive Analytics.
- [x] The card grid renders only in the bot tab; the Trade Journal tab shows
      the filter bar and the rows without it.
- [x] Clicking a card filters the journal to that bot and switches to the
      Trade Journal tab; clearing the selection stays in the bot tab.
- [x] EN and DE labels exist; the in-app journal guide describes the new
      location.
- [x] Component tests cover the card's absence from the trade tab, the tab's
      position, the click-through and the clear path.

## Out of scope

- Filtering, collapsing or archiving records of deleted bots. They still
  accumulate; a separate item decides how they are shown.
- Moving the Live/Paper/All switch or the origin/bot dropdown into the tab.
- Any change to the record arithmetic in `src/lib/botTrackRecord.ts`.

## Decided

- **A card click is the only path that changes tabs.** Clearing the filter is
  not a navigation, so "Show all trades" leaves the trader where they are.
- **The other table filters survive the click-through.** A card sets the bot
  and the account mode; date, symbol, tag and status stay as the trader left
  them, visible in the filter bar, rather than being silently reset.

## Links

- [`FEAT-0812`](FEAT-0812-per-bot-journal-analytics.md)
- [`FEAT-0825`](FEAT-0825-bind-every-bot-to-one-account-and-show-only-the-active-account.md)
- Code: `src/components/shared/JournalContent.svelte`,
  `src/components/shared/journal/JournalBotCards.svelte`,
  `src/lib/botTrackRecord.ts`
- Guide: `src/lib/assets/content/journal.en.md`,
  `src/lib/assets/content/journal.de.md`
