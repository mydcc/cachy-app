---
id: FEAT-0853
title: A new grid bot starts in the desk's inspector, not in a form beside it
type: feature
status: done
priority: P2
milestone: none
editions: [community, pro, private]
area: ui
data_class: A
adr: none
depends_on: [FEAT-0842]
parent: FEAT-0842
---

# FEAT-0853 — A new grid bot starts in the desk's inspector, not in a form beside it

## Problem

FEAT-0842 removed the desk's own bot create form: "Create a bot" now opens a
blank signal draft in the desk's inspector, and the bot is made on its trade
layer. Grids kept the old shape. "Create a grid bot" still mounts
`GridEditorHost` above the grid list, so the desk holds two different creation
surfaces depending on what is being created, and the inspector's start-new
path knows nothing about grids.

The trader sees the asymmetry directly: after creating a signal bot, the
inspector on the right is where the work happened; after creating a grid, a
form appears inside the list and the inspector stays on whatever it showed
before.

## Proposal

Route grid creation through the inspector the way signal creation is routed:

- The grid create buttons in the desk call an entry point beside
  `startNewInDesk` (for example `startGridInDesk`), which starts an empty grid
  draft on the desk host and closes the composer.
- `AlertPanelView` already renders the grid editor in grid mode
  (`alertPanelState.startGrid()`, FEAT-0850); creation reuses that and not a
  second mount.
- `GridEditorHost` goes away once nothing mounts it, together with the
  `creatingGrid` state in `BotsTab.svelte`.

## Acceptance criteria

- [x] "Create a grid bot" in the desk opens the inspector on an empty grid
      draft, on the market the desk was showing.
- [x] A grid created that way is stored under the same validation and the same
      refusals as one created before this item.
- [x] The desk renders no grid form of its own; `GridEditorHost` has no
      mount site in the desk.
- [x] An unsaved draft in the inspector is not replaced without the discard
      question, the same rule `startNewInDesk` follows.

## Out of scope

- Changing what a grid bot is or which fields it has. This item is about where
  it is created, not about the grid model.
- The bot half of FEAT-0842, already done.

## Resolution

- `startGridInDesk(symbol)` beside `startNewInDesk`; `alertPanelState.startGrid`
  takes the desk's market. Both create buttons, the toolbar's and the empty
  list's, call it.
- The desk's inline edit form went too: a grid is edited only through "Edit in
  inspector", which, like the inline form, saves a stored grid but does not
  offer Save & start. Deleting the grid open in the desk's inspector closes
  the pane, as the inline form closed; a composer's form stays open and its
  save is refused.
- The form opens on the market passed in (`defaultSymbol`), remounts on every
  start or load (`gridRunId`), reports row and suggestion edits as unsaved
  (`onedit`), and the pane takes focus once when a create replaces what it
  showed. A grid reopened in the desk after a save is no seed for the next
  composer.
- Found in review and filed: [BUG-0877](../bugs/BUG-0877-closing-the-desk-inspector-drops-an-unsaved-draft-unasked.md)
  (closing the pane drops an unsaved draft), [BUG-0878](../bugs/BUG-0878-a-bot-saved-in-the-desk-reopens-in-the-next-composer.md)
  (the bot counterpart of the seed leak).
- `GridEditorHost` stays as the inspector's adapter: `AlertPanelView` mounts it
  and passes `gridEditorContext`, so the paper account context is the same as
  before (first open question). The empty list keeps its create row, pointing
  at the same entry point (second open question).

## Open questions (answered above)

- `GridBotEditor.svelte` is store-free and mounted through `GridEditorHost`,
  which supplies the paper account. The inspector's grid path must supply the
  same context or the swap is not equivalent.
- Whether the desk's grid list keeps its own "empty" row pointing at the same
  entry point.

## Links

- `src/components/alerts/bots/BotsTab.svelte` (`createGridInInspector`)
- `src/components/alerts/bots/GridEditorHost.svelte`,
  `src/components/alerts/bots/GridBotEditor.svelte`
- `src/stores/alerts/openAlertPanel.ts` (`startNewInDesk`)
- `src/stores/alertPanel.svelte.ts` (`startGrid`)
- `docs/backlog/features/FEAT-0842-one-inspector-for-alerts-and-bots.md`
