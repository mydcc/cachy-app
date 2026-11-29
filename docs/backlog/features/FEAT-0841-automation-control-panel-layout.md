---
id: FEAT-0841
title: Rebuild the automation desk as a dense control panel
type: feature
status: done
shipped: unreleased
priority: P2
milestone: none
editions: [community, pro, private]
area: ui
data_class: none
adr: none
depends_on: [FEAT-0840]
assignee: opencode
branch: refactor/automation-control-panel-20261129
agent_eligible: true
---

# FEAT-0841 — Rebuild the automation desk as a dense control panel

## Problem

The automation desk renders headings, repeated explanatory paragraphs, cards,
and one-control sections in a single vertical stream. Traders have to read more
copy than the controls they came to operate, while status, numbers, and actions
are harder to scan than the prose around them.

## Proposal

- Add one compact panel header with a persistent PAPER badge, counts, and primary
  actions.
- Split the bots surface into Signal-Bots and Grid-Bots tabs with dense,
  action-oriented tables.
- Move global grid settings into a compact popover and keep each fact once.
- Replace alert and log cards with dense tables using the same visual language.
- Group bot and grid editors into labelled fieldsets; move behavior explanations
  into the editor's Save & start confirmation instead of repeating them in the default form.
- Preserve all existing order, risk, refusal, confirmation, and lifecycle
  behavior.

## Acceptance criteria

- [x] The automation desk has one visible PAPER badge and no repeated
      introductory or simulated-only paragraphs.
- [x] Signal bots and grid bots render as separate dense tables with status,
      key numbers, and row actions visible without reading explanatory prose.
- [x] Grid settings, including manual adds, live in a compact popover.
- [x] Alert and firing-log lists use the same dense table language.
- [x] Bot and grid editors use labelled field groups and do not repeat the same
      behavior paragraph beside every control.
- [x] Trend-filter and stop-out behavior is visible in the editor's Save & start
      confirmation, including when tooltips are disabled.
- [x] Empty, error, refusal, confirmation, and account-unavailable states remain
      visible and operable.
- [x] DE/EN locale keys and the generated translation schema stay in parity.
- [x] Targeted component tests cover the new structure and preserve all existing
      behavior.

## Out of scope

- Grid calculations, order routing, order-gate behavior, stop behavior, or risk
  values.
- Exchange execution or any change from simulated-only bots.
- New tooltip infrastructure.

## Open questions

None. The layout and the move of trend/stop explanations into the start
confirmation were approved by the project owner.

## Links

- `src/components/alerts/controlcenter/ControlCenterView.svelte`
- `src/components/alerts/bots/BotsTab.svelte`
- `src/components/alerts/bots/BotEditor.svelte`
- `src/components/alerts/bots/GridBotEditor.svelte`
- `src/components/alerts/manage/ManagePanel.svelte`
- `src/components/alerts/manage/AlertRow.svelte`
- `src/components/alerts/manage/FiringLog.svelte`
- FEAT-0840 — prior tooltip-only grid cleanup
