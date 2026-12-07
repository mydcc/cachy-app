---
id: BUG-0910
title: The sidebar's bot list reads a running live grid as account unavailable
type: bug
status: done
assignee: claude
priority: P1
milestone: none
editions: [community, pro, private]
area: ui
data_class: none
adr: ADR-0031
depends_on: []
---

# BUG-0910 — The sidebar's bot list reads a running live grid as account unavailable

## Symptom

With an exchange account active, the sidebar's bot list shows a running live grid as account unavailable, with the sentence about paper trading being off and the ladder and stop-out being frozen, and without pause or stop. The control centre's bot tab reads the same grid from the venue book.

## Evidence

*Derived.* `botsState.executingAccount` and `botsState.gridStates` pass only the paper flag to `executingBotAccount` (`src/stores/botsState.svelte.ts`), so `gridAccountUnavailable` is true for every live grid. `BotsList.svelte` renders from these; `BotsTab.svelte` uses `gridRuntime.liveBook()` for a live grid instead.

## Cause

The sidebar list was built for the paper account and never given the venue book.

## Fix

Read a live grid's state, positions and orders in the sidebar from the venue book, as the bot tab does.

## Acceptance criteria

- [x] A test reproduces the defect and fails without the fix
- [x] The test passes with the fix

## Out of scope

Starting a live grid from the sidebar.

Branch: `fix/sidebar-live-grid-state`. The sidebar offers no start for a live grid.

## Links

- FEAT-0879
- FEAT-0904
