---
id: FEAT-0847
title: One filtered automation list with lineage and the log as a drawer
type: feature
status: done
shipped: unreleased
priority: P1
milestone: none
editions: [community, pro, private]
area: ui
data_class: A
adr: none
depends_on: [FEAT-0846]
parent: FEAT-0842
assignee: opencode
branch: feature/automation-desk-master-detail
---

# FEAT-0847 — One filtered automation list

Phase 3a of FEAT-0842.

## Problem

The desk splits one kind of thing — a rule that watches a market — over three
tabs (Alerts, Log, Bots) and a second switcher inside the Bots tab (Signal
bots / Grid bots). Nothing on the desk shows where a bot came from: a bot
derived from an alarm, or a version derived from another bot, shows only a
12-character hash, and only inside a collapsed "Configuration" row. The log
is a tab of its own, so reading what fired means leaving the list it fired
from. The window is called "Alerts & Bots", which names two of the three
things it holds.

## Proposal

- One filter strip in the desk header replaces both tab strips:
  **All / Alarms / Bots / Grids**, each with its count. "All" shows the
  alarms, the signal bots and the grids one after another under their own
  section headings; the other filters show one section. Every section keeps
  its existing table, row actions, editors and confirmations.
- The firing log leaves the tab strip and becomes a drawer beside the list,
  opened by a "Log" toggle in the header that carries the entry count.
  Escape closes the drawer before it closes the desk.
- Lineage on the row, not in the collapsed details:
  - a signal bot names its origin — "from alarm “X”" or "version of “Y”",
    resolved by the core's content hash against the stored rules; an origin
    that no longer matches (edited or deleted) keeps the short hash;
  - an alarm names the bots derived from it as it stands now.
- The window title, the menu entry and the header read "Automation".

## Acceptance criteria

- [x] The desk header carries one filter strip (All / Alarms / Bots / Grids)
      with counts; the old Alerts/Log/Bots tabs and the bots tab's own
      Signal/Grid switcher are gone from the desk.
- [x] "All" shows alarms, signal bots and grids at once, each under a heading;
      each other filter shows only its section. Create, promote, grid settings,
      stop-all and every row action stay reachable in their section.
- [x] The firing log opens as a drawer beside the list and closes from its
      toggle, its close button and Escape — Escape closes the drawer first.
- [x] A signal bot row states its origin by name (alarm or bot version), and
      falls back to the short hash when the origin no longer matches.
- [x] An alarm row names the bots derived from it.
- [x] Window title, menu entry and header read "Automation" (DE: "Automatisierung").
- [x] Arrow keys move along the filter strip; the strip is a tablist.
- [x] DE/EN locale parity; component tests cover the filter, the drawer and
      both lineage directions; the lineage resolution is a pure, tested module.

## Out of scope

- The inspector beside the list (master–detail detail pane) — FEAT-0848.
  Editing still opens the composer.
- Grid bots in the inspector (phase 4) and removing the inline bot editor
  (phase 5).
- Grid lineage: grids are not derived from rules.

## Open questions

None.

## Links

- FEAT-0842, FEAT-0846, FEAT-0848
- `src/components/alerts/controlcenter/ControlCenterView.svelte`
- `src/components/alerts/bots/BotsTab.svelte`
- `src/components/alerts/manage/ManagePanel.svelte`
- ADR-0020 decision 1 (identity follows content)
