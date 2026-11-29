---
id: FEAT-0840
title: Reduce grid control-panel help clutter without hiding execution semantics
type: feature
status: done
shipped: unreleased
priority: P2
milestone: none
editions: [community, pro, private]
area: ui
data_class: none
adr: none
depends_on: [FEAT-0804, FEAT-0820]
assignee: opencode
branch: refactor/alerts-grid-controlpanel-tooltips-20261129
agent_eligible: true
---

# FEAT-0840 — Reduce grid control-panel help clutter without hiding execution semantics

## Problem

The grid section of the bots control center opens with a permanent explanation
of grid mechanics, and the manual-add policy adds a long two-state paragraph
before the grid list. The editor repeats the mechanics paragraph inside every
create and edit form. The cumulative copy pushes the controls down even though
the page already carries a visible simulated-only guarantee.

## Proposal

- Move `settings.automation.grid.hint` behind the existing `InfoTip` next to the
  grid section heading in `BotsTab.svelte`.
- Remove the repeated paragraph from the store-free `GridBotEditor.svelte`
  without adding a settings-store or tooltip dependency to that component.
- Keep a short paper-only guarantee visible in the grid editor in both create
  and edit modes, including when tooltips are disabled.
- Keep a short, state-specific manual-add policy visible and move the full
  `botsList.grid.allowManualAddsDesc` explanation behind an `InfoTip` next to the
  field label.
- Keep trend-filter and stop-out behavior, pre-start risk figures, validation,
  refusals, confirmations, status messages, and the simulated-only guarantee as
  ordinary visible copy.

## Acceptance criteria

- [x] With tooltips enabled, the grid mechanics paragraph is absent from the
      default view and appears when the section help marker receives keyboard
      focus.
- [x] `GridBotEditor.svelte` no longer renders the section-level grid hint and
      remains store-free.
- [x] A short paper-only guarantee remains visible in both create and edit
      modes, including when tooltips are disabled.
- [x] The manual-add policy shows the correct short statement for both on and
      off states, while the full explanation is available through the marker
      when tooltips are enabled.
- [x] With `showTooltips: false`, the simulated-only guarantee, manual-add state,
      trend-filter behavior, and stop-out behavior remain visible.
- [x] DE/EN locale keys and `src/locales/schema.d.ts` stay in parity.
- [x] Existing grid risk, refusal, save/start, and toggle-persistence tests stay
      green, and component tests pin the new visible/tooltip split.

## Out of scope

- Grid calculations, order routing, order-gate behavior, stop behavior, or risk
  values.
- New controls, new tooltip patterns, or a structural refactor of the bots tab
  and grid editor.
- The alert builder and the remaining settings tooltip waves.

## Open questions

None for implementation. The short manual-add wording touches order, PnL, and
stop semantics and requires human review before merge.

## Links

- `src/components/alerts/bots/BotsTab.svelte`
- `src/components/alerts/bots/GridBotEditor.svelte`
- `src/components/shared/InfoTip.svelte`
- FEAT-0804 — established the visible-safety-line plus tooltip-detail pattern
- FEAT-0820 — introduced the grid controls and chart visualisation
