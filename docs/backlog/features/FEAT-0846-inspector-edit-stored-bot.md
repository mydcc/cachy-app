---
id: FEAT-0846
title: Edit a stored bot in the inspector, deriving a version when it holds a position
type: feature
status: done
shipped: unreleased
priority: P1
milestone: none
editions: [community, pro, private]
area: ui
data_class: A
adr: none
depends_on: [FEAT-0845]
parent: FEAT-0842
assignee: opencode
branch: feature/inspector-bot-edit
---

# FEAT-0846 — Edit a stored bot in the inspector

Phase 2c of FEAT-0842.

## Problem

Since FEAT-0845 the inspector can make a bot, but not open one. A bot's
signal — condition tree, veto, evaluation mode — can be edited nowhere: the
desk's bot editor edits only the order and the trade layer. And the owner
decision of 2026-11-30 (condition edits on a bot with an open position save
as a new derived version) has no surface yet.

## Proposal

- `loadForEdit` loads a `simulate` bot with an order. `send` rules and bots
  bound to a drawing stay refused. The bot's `enabled` rides through: a bot is
  saved, not armed.
- The header's level badge switches to "Bot · Paper", the draft state to
  "Editing bot", and the footer's press to "Save bot".
- Section ③ opens filled from the bot and registers the save press with the
  store; the footer calls it. No promote/create press for a bot.
- `saveBotEdit` writes the inspector's draft under the bot's id, state,
  provenance and consequence level, conflict-checked against the document as
  it was opened. When the bot holds a position or an order (or the book
  cannot be read) **and** the signal changed — measured by the core's content
  hash — it writes a derived, paused version instead: new id,
  `derived_from_hash` of the old bot, old bot untouched. The inspector then
  opens what was written.
- The desk's bot rows gain "Edit signal", which opens the bot in the
  inspector. The inline editor stays until phase 5.

## Acceptance criteria

- [x] A stored `simulate` bot opens in the inspector with ①, ② and ③ filled;
      the badge reads BOT · PAPER.
- [x] Saving writes the bot in place, conflict-checked; it never changes
      `enabled`, `provenance` or the consequence level.
- [x] A signal edit on a bot that holds a position or an order writes a
      derived, paused version with `derived_from_hash`; the old bot is left
      exactly as it was. Trade/notify-only edits save in place.
- [x] The notify frequency from ② is kept when no firing policy decides it.
- [x] "Edit signal" in the desk opens the bot; a failure says why.
- [x] DE/EN locale parity; service tests against the real core.

## Out of scope

- Removing the desk's inline bot editor and create form (phase 5).
- Grid bots in the inspector (phase 4).
- Pausing the old version automatically when a derived one is written.

## Open questions

None.

## Links

- FEAT-0842, FEAT-0845
- `src/services/alertEngine/editBot.ts`
- `src/components/alerts/inspector/TradeSection.svelte`
- ADR-0020 decision 1
