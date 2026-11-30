---
id: FEAT-0848
title: The inspector beside the automation list
type: feature
status: specced
priority: P2
milestone: none
editions: [community, pro, private]
area: ui
data_class: A
adr: none
depends_on: [FEAT-0847]
parent: FEAT-0842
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

- [ ] Selecting an alarm, a signal bot or a grid in the desk list shows it in
      an inspector beside the list.
- [ ] No setting is reachable in only one of the two windows.
- [ ] Two open inspectors can never write the same draft.

## Out of scope

- Grid bots in the inspector (phase 4).

## Open questions

- One mount moved between hosts, or a per-instance inspector state?

## Links

- FEAT-0842, FEAT-0847
- `src/stores/alertPanel.svelte.ts`
- `src/components/alerts/AlertPanelView.svelte`
