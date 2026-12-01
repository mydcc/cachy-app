---
id: FEAT-0850
title: Create and edit grid bots in the inspector
type: feature
status: done
priority: P1
milestone: none
editions: [community, pro, private]
area: ui
data_class: A
adr: none
depends_on: [FEAT-0847]
parent: FEAT-0842
assignee: opencode
branch: feature/inspector-grid-bots
---

# FEAT-0850 — Grid bots in the inspector

Phase 4a of FEAT-0842.

## Problem

Alarms and signal bots open in the inspector (FEAT-0843 – FEAT-0846). Grid bots
do not: they are created and edited only in the desk's inline editor, so the
one rule type that trades a whole price ladder is the one that cannot be
opened in the composer. The desk also wires the grid editor's market and
account inputs inline, twice — once for create, once for edit.

The inline edit path has two gaps the composer would inherit:

- it does not check that the grid is still the one that was opened, so a
  save from a stale form overwrites a change made in another tab;
- it does not re-check, at save time, that the grid is not running. The
  desk offers "Edit" only for an armed or closed grid, but a grid can be
  started between opening the form and saving it.

## Proposal

- **One host for the grid editor.** `GridEditorHost` wraps `GridBotEditor`
  with the paper account and market inputs (fee rate, equity, candles, steps)
  and the save paths. The desk and the composer both mount it; the desk's
  inline wiring goes.
- **Saving through one service.** `saveGridEdit` writes a grid through the
  core and refuses, writing nothing,
  - when the stored grid no longer equals the one that was opened
    (another tab changed or deleted it);
  - when the stored grid is not armed or closed — running, paused, stopping,
    holding a position or an order, or on an unreadable book.
  A new grid is written as before.
- **Grid mode in the composer.** The header's level badge reads
  "Grid · Paper"; the draft state reads "New grid" or "Editing grid". The
  rule's symbol/timeframe/evaluation row, the starters and sections ①–③ give
  way to the grid editor, which carries its own market, ladder, trend filter,
  stop-out, pre-start summary and Save / Save & start. A "New grid" tool
  opens an empty grid; "Start new" goes back to an alert.
- **From the desk.** An armed or closed grid row gains "Edit in composer";
  a grid that cannot be opened says why.
- After a save, the composer stays on the grid it wrote. After Save & start it
  returns to a new alert instead: a running grid cannot be edited.

## Acceptance criteria

- [x] "New grid" in the composer opens an empty grid editor under a
      "Grid · Paper" badge; saving writes the grid and the composer then edits it.
- [x] An armed or closed grid opens from the desk in the composer, filled. A
      grid that still holds a position or an order offers no edit.
- [x] A save is refused, writing nothing, when the grid changed or was
      deleted since it was opened, or when it is no longer armed or closed.
- [x] The desk's inline grid editor and the composer use the same host;
      the desk no longer wires the editor's inputs itself.
- [x] Save & start stays available only while paper trading is on.
- [x] DE/EN locale parity; the save service is tested against the real core.

## Out of scope

- An optional one-shot start trigger for grids and a range relative to the
  start price (phase 4b) — needs an ADR-0027 amendment and human review first.
- Grid stop-out and trend-filter conditions in the inspector's full condition
  tree: the grid editor keeps its price-comparison rows.
- Removing the desk's inline editors (phase 5).

## Open questions

None.

## Links

- FEAT-0842, FEAT-0847, FEAT-0820 (grid editor), ADR-0027
- `src/components/alerts/bots/GridBotEditor.svelte`
- `src/services/alertEngine/gridStore.ts`, `src/services/alertEngine/gridState.ts`
