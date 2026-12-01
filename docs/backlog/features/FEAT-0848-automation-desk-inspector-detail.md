---
id: FEAT-0848
title: The inspector beside the automation list
type: feature
status: done
shipped: unreleased
priority: P2
milestone: none
editions: [community, pro, private]
area: ui
data_class: A
adr: none
depends_on: [FEAT-0847]
parent: FEAT-0842
assignee: opencode
branch: feature/feat-0848-inspector-beside-list
---

# FEAT-0848 — The inspector beside the automation list

Phase 3b of FEAT-0842.

## Problem

After FEAT-0847 the desk is one list, but selecting a rule still opens the
composer in another window. FEAT-0842 asks for a master–detail desk: the list
on one side, the selected rule's inspector on the other.

The inspector's state (`alertPanelState`) is a single store, and section ③
registers its save press there. Mounting a second `AlertPanelView` would give
two views writing one draft and one save hook.

## Proposal

- Decide whether the desk's detail pane *is* the composer's inspector moved
  into the desk (one mount, two hosts) or a second instance with its own state.
- Selecting a row loads that rule into the detail pane; the composer and the
  desk never edit the same draft at once.

## Acceptance criteria

- [x] Selecting an alarm, a signal bot or a grid in the desk list shows it in
      an inspector beside the list.
- [x] No setting is reachable in only one of the two windows.
- [x] Two open inspectors can never write the same draft.

## Out of scope

- Editing grid bots inside the inspector beyond what FEAT-0850 delivers; the
  desk only selects a grid and shows that editor.

## Open questions

None. Answered in implementation: **one mount, two hosts**. The desk's pane
renders the same `AlertPanelView` the composer mounts, over the same draft;
`alertPanelState.host` decides which of the two surfaces is doing it. A second
instance with its own state would have been a second copy of the condition
list, the save hook of section ③ and the arm press — the exact duplication
FEAT-0842 exists to remove.

## Links

- FEAT-0842, FEAT-0847
- `src/stores/alertPanel.svelte.ts`
- `src/components/alerts/AlertPanelView.svelte`
