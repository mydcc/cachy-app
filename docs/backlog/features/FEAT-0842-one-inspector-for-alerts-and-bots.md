---
id: FEAT-0842
title: One inspector for alerts and bots, in the composer and the desk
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
size: XL
assignee: opencode
branch: refactor/feat-0842-phase5-remove-legacy-builders
---

# FEAT-0842 — One inspector for alerts and bots

## Problem

The alert composer and the Alerts & Bots desk are two unrelated forms. The
composer spreads one rule over seven wrapping tabs (Templates, AI draft,
Combo, Price, Indicators, Candlesticks, Manage); the Price, Indicators and
Candlesticks tabs silently AND their conditions into one group the trader
never sees. The bot form in the desk is a long scrolling column that can only
express a single price comparison. Nothing on either surface says which
settings belong to the alarm, which only matter once it trades, or that a bot
is an alarm with an order attached (ADR-0020: same `RuleDocument`, promoted
by derivation).

## Proposal

One inspector component edits every rule, organised by what a setting does:

| Layer | Contents | Applies to |
|---|---|---|
| ① Signal | market, timeframe, evaluation instant, condition tree, veto | alarm and bot |
| ② Notify | channels, frequency, expiry, note | alarm and bot |
| ③ Trade | order, stop, take-profit, exits, firing policy, limits (paper) | bot only |

An alarm is ①+②; a bot is ①+②+③. The inspector header carries a level
badge (ALARM / BOT · PAPER), every section carries its scope, and the
inspector renders in two shells: the docked composer (narrow) and the desk
(master–detail list beside the inspector).

Phases, each its own item and PR:

1. ✅ FEAT-0843 — composer becomes the inspector with ① and ② (this replaces
   the tab strip), one condition list with an add menu, segmented header
   controls, editing from the desk opens the composer.
2. ✅ FEAT-0846 — layer ③ in the inspector: direct bot with the full condition
   tree, "Turn into a bot" via `promoteAlertToBot`; `createBotDraft` gains veto
   and evaluation mode. Condition edits on a bot with an open position save as
   a new derived version (owner decision 2026-11-30).
3. ✅ FEAT-0847 + FEAT-0848 — desk master–detail with one list
   (All / Alarms / Bots / Grids), lineage lines, log as a drawer; window title
   "Automatisierung".
4. ✅ FEAT-0850 — grid bots in the inspector; ✅ FEAT-0851 — the optional
   one-shot start trigger with a range relative to the start price (ADR-0027
   amendment accepted 2026-12-01).
5. ✅ The old bot form (`BotEditor.svelte`, create and inline edit) is gone:
   "Create a bot" opens a blank draft in the desk's inspector
   (`startNewInDesk`), and a bot row's Edit opens it there. The builder-tab
   slot readers (`conditionSlots`, `readPriceForm`, `readPatternForm`,
   `readIndicatorForm`) are removed; the combo builder reads a leaf through
   `indicatorFormOf` directly.

## Acceptance criteria

- [x] Every rule — alarm, signal bot, grid — is created and edited in the
      same inspector, in either window (`AlertPanelView` is the one mount in
      both hosts, `alertPanelState.host` decides which renders it).
- [x] The level badge and section scope chips state at all times whether the
      open rule only notifies or also trades (`data-testid="rule-level"`).
- [x] A bot is created from an alarm or directly, with the full condition
      tree, and the derivation is visible in the desk list
      (`alert-lineage-*`, `settings.automation.derivedFrom`).
- [x] No setting is reachable in only one of the two windows.

## Out of scope

- The node editor (IDEA-0828). The inspector is built so a graph view can
  later sit over the same `RuleDocument`; "k of n" needs a core operator and
  its own ADR first.
- Live order execution: bots stay simulated (ADR-0020).

## Open questions

None blocking phase 1. Phase 4b needs the ADR-0027 amendment written and
reviewed before code.

## Links

- `src/components/alerts/AlertPanelView.svelte`
- `src/components/alerts/controlcenter/ControlCenterView.svelte`
- `src/services/alertEngine/promoteAlert.ts`
- `docs/adr/0020-*.md`, `docs/adr/0027-*.md`
- FEAT-0805 (bot system v2), FEAT-0841 (desk control panel), IDEA-0828
