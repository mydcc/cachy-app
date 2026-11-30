---
id: FEAT-0843
title: Turn the alert composer into the inspector with Signal and Notify sections
type: feature
status: done
shipped: unreleased
priority: P1
milestone: none
editions: [community, pro, private]
area: ui
data_class: A
adr: none
depends_on: []
assignee: opencode
branch: feature/automation-inspector-phase1
---

# FEAT-0843 — Composer as inspector: Signal and Notify

Phase 1 of FEAT-0842.

## Problem

See FEAT-0842. In the composer specifically: the header asks for five values
through three dropdowns, the seven builder tabs wrap and hide that Price,
Indicators and Candlesticks AND into one group, the body is a fixed-height
scroll box, and editing a rule from the Alerts & Bots desk does not open the
composer at all (`ManagePanel.editRow` loads the draft into a window that is
not on screen).

## Proposal

- Header: level badge, name, symbol, segmented timeframe and evaluation
  instant; no dropdowns for choices with fewer than eight options.
- Section ① Signal: one condition list (the combo tree) for every condition
  kind, with a searchable add menu grouped by Price / Indicators (by group) /
  Candle patterns (by group) / Market regime / Session; the veto below it.
  Price leaves carry their own price field and series plus the last-price
  hint; indicator leaves carry the price they are computed over.
- Section ② Notify: the lifecycle fields as a label|control grid with a
  segmented frequency and channel toggles.
- Section ③ Trade is shown collapsed and scoped "bot only", with the way to
  the desk where a bot is made today — no dead control.
- Templates and AI draft move into a "New" menu; Manage leaves the composer
  (the desk owns the list).
- Editing a rule from the desk opens the composer on that rule.

## Acceptance criteria

- [x] The composer has no tab strip; its body is the Signal and Notify
      sections, each with a scope chip and a one-line summary.
- [x] Price, indicator, candle-pattern, regime and session conditions are
      added from one menu into one visible list with an explicit ALL/ANY.
- [x] A price condition can read close/open/high/low/hl2/hlc3 and last/mark;
      an indicator condition can choose its price where it has one.
- [x] A seeded draft (chart, indicator card, drawing) and a stored rule
      opened for editing appear in the Signal list unchanged.
- [x] "Edit" in the desk opens the composer on that rule.
- [ ] Templates and the AI draft are reachable from the header menu and hand
      their draft back to the inspector.
- [x] DE/EN locale parity; targeted component tests cover the new shell.

Unticked: both are reachable from the header and hand their draft back, but
as two header buttons rather than one "New" menu.

## Out of scope

- Layer ③ editing, desk master–detail, grids (later FEAT-0842 phases).
- Removing the now-unused builder-tab helpers in `src/lib/alerts/` (phase 5).

## Open questions

None.

## Links

- FEAT-0842
- `src/components/alerts/AlertPanelView.svelte`
- `src/stores/alertPanel.svelte.ts`
- `src/components/alerts/tabs/combo/`
