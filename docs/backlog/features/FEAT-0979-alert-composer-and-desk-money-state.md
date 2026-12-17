---
id: FEAT-0979
title: Show money and state honestly in the alert composer and automation desk
type: feature
status: in-progress
priority: P2
milestone: none
editions: [community, pro, private]
area: alerts
data_class: none
adr: none
depends_on: []
assignee: opencode
branch: feature/alert-desk-money-state
---

# FEAT-0979 — Money and state in the alert composer and automation desk

First of five UI/UX items from a review of the alert composer
(`AlertPanelView`) and the automation desk (`ControlCenterView`). The others
cover error messages, accessibility, layout and wording.

## Problem

Six places show less than the trader needs before money or a rule changes:

1. The desk header's **Live** badge is drawn quieter than the **Paper**
   badge (`ControlCenterView.svelte`, `.cc-live-badge`), though live is the
   mode that can lose money.
2. The header summary reads "12 alerts · 3 bots active" but counts every
   stored alarm, including fired, expired and paused ones.
3. The grid editor's **Start this grid?** dialog names no fact of the grid
   it starts (market, direction, range, budget, leverage, paper) and always
   shows the trend-filter hint, even for a grid without a trend filter.
4. The grid risk panel explains budget, maximum loss, liquidation and the
   position at start only in tooltips. With tooltips turned off in the
   settings, `InfoTip` renders nothing and the explanations are gone. The
   fees tile shows the budget's tooltip instead of one about fees.
5. **Remove the veto** deletes the whole veto in one click, with no question.
6. **Load into the builder** (AI draft) replaces the rule being built in one
   click; loading a template asks first.

## Proposal

1. Live badge in the danger colour, filled; Paper keeps its outline.
2. The summary counts armed alarms only and says so ("3 alerts armed").
3. The start dialog lists mode (paper), market, direction, range with level
   count, budget and leverage, and shows the trend-filter hint only when the
   grid has a trend filter and the stop-out hint only when it has stop-out
   rules.
4. With tooltips off, the risk panel renders the same explanations as
   visible text below the tiles. The fees tile gets its own explanation.
5. **Remove the veto** asks inline (`RowConfirm`); Escape or Cancel keeps it.
6. **Load into the builder** asks inline when the draft already has
   conditions or a veto; an empty draft loads at once.

## Acceptance criteria

- [ ] In live mode the desk badge is filled with the danger colour
      (`--btn-danger-bg`); paper keeps its outline
- [ ] The summary's alarm number counts only alarms in status `armed`; a
      test with one armed and one paused alarm shows 1
- [ ] The start dialog shows paper mode, market, direction, range, level
      count, budget and leverage of the grid it starts
- [ ] The trend-filter hint appears only for a grid with a trend filter
- [ ] With `showTooltips` off, the risk panel shows the budget, maximum
      loss, fees and liquidation explanations as text; with it on, only the
      tooltips
- [ ] The fees tile explains fees, not the budget
- [ ] Removing a veto needs a second confirmation; Cancel and Escape keep
      the veto and return focus to the remove button
- [ ] Loading an AI draft over a draft with conditions needs a second
      confirmation; an empty draft loads directly
- [ ] German and English strings for every new text

## Out of scope

- Error messages, field names in refusals, `aria-invalid` wiring (item 2)
- Heading levels, focus after row confirms, live regions (item 3)
- Layout, touch targets, font sizes (item 4)
- Number formatting (`toFixed`), glossary, button order (item 5)
- `LiveGridConfirm`: it already lists the live facts
- "Pause all signal bots" without a question: pausing reduces exposure

## Open questions

None.

## Links

- `src/components/alerts/controlcenter/ControlCenterView.svelte`
- `src/components/alerts/manage/ManagePanel.svelte`
- `src/components/alerts/bots/GridBotEditor.svelte`
- `src/components/alerts/bots/GridRiskPanel.svelte`
- `src/components/alerts/veto/VetoSection.svelte`
- `src/components/alerts/tabs/AuthoringTab.svelte`
- `src/components/shared/InfoTip.svelte`, `src/components/shared/RowConfirm.svelte`
- FEAT-0977 (desk layout this builds on)
