---
id: FEAT-1000
title: Offer each create action once on the automation desk
type: feature
status: done
priority: P2
milestone: none
editions: [community, pro, private]
area: alerts
data_class: none
adr: none
depends_on: []
---

# FEAT-1000 — Offer each create action once on the automation desk

Found by looking at the desk after FEAT-0991: on an empty desk the same button
is on screen twice.

## Problem

With nothing created yet, the desk shows each create action twice within one
view:

| View | Header action | Empty-state action | Source |
|---|---|---|---|
| All, Alerts | "New alert" (desk header, global) | "New alert" in the empty list | the empty-list button was added by FEAT-0991 |
| All, Bots | "Create a bot" in the section header (`signalActions`) | "Create a bot" in the empty row | `BotsTab.svelte`, text `settings.automation.noBots` |
| All, Grids | "Create grid bot" in the section header (`gridActions`) | "Create grid bot" in the empty row | `BotsTab.svelte`, text `settings.automation.grid.empty` |

Two identical accent buttons within 150 px read as two different things, the
tab order carries each twice, and a screen reader announces each twice. The
header action is the one that stays on screen once items exist; the empty-row
button disappears with the first item, so its position teaches nothing.

## Proposal

Decided: **A**. Two rules were weighed; both are kept below for the record.

**A — header owns the action (chosen).** The section header keeps its
button, always in the same place, empty or not. The empty state is text only,
and the text names the action where it helps ("No bots yet. Create a bot or
turn an alert into one to get started." already does). The empty-list "New
alert" button from FEAT-0991 goes; the desk header's "New alert" stays because
it is the one action that is global across All, Alerts, Bots and Grids.

**B — empty state owns the action.** The empty state carries one centered
call to action and the header button is hidden while the list is empty. The
first-time view is friendlier, but the header's controls change when the first
item exists, the "New alert" button would have to hide on All only when all
three lists are empty, and the tab order moves under the trader's focus.

Money consequence: none. No order, balance or risk figure is touched.

## Acceptance criteria

- [x] On an empty desk, no create action is rendered twice in one view (All,
      Alerts, Bots, Grids)
- [x] The section header buttons stay in the same place with and without items
- [x] The empty texts still tell a first-time trader what to do next
- [x] Component tests assert each action appears exactly once on an empty
      desk (New alert, Create a bot, Create grid bot)

## Out of scope

- The "Turn an alert into a bot" button and its hint beside "Create a bot"
- Wording of the buttons (FEAT-0991)

## Open questions

None. A was chosen: one fixed place per action, no reflow when the first item
appears.

## Links

- [FEAT-0991](FEAT-0991-alert-composer-and-desk-wording.md)
- `src/components/alerts/manage/ManagePanel.svelte`
- `src/components/alerts/bots/BotsTab.svelte`
