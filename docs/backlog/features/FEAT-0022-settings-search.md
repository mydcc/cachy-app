---
id: FEAT-0022
title: Make settings findable with a search box
type: feature
status: done
priority: P3
milestone: none
editions: [community, pro, private]
area: ui
data_class: none
adr: none
depends_on: []
branch: feat/settings-search-completeness
start_date: 2026-08-01
size: M
estimate: 6
---


# FEAT-0022 — Make settings findable with a search box

## Problem

The settings window has grown to seven rail tabs plus nested sub-tabs and
indicator configuration. Finding a specific setting means remembering which tab
and sub-tab it is on.

## Proposal

A search field in the settings sidebar that filters across all tabs and jumps
to the match.

Carried from `docs/archive/plans/settings-ui-optimization-20260228.md`, which
was never executed. The reusable `SettingsGroup` / `SettingsRow` components of
that plan are split out into FEAT-0946; the search does not depend on them.

**Approach: a static settings index, not a DOM scan.** A DOM scan would have to
render every tab at once (the Connections tab loads data when mounted) and
would walk over fields that hold API keys. The index is a typed list
`{ id, tab, subTab, labelKey, keywordsKey? }` in
`src/lib/settings/settingsIndex.ts`; each setting in the UI carries
`data-setting-id`. Search matches translated labels and the keyword lists
maintained next to them, never entered values.

Steps:

1. Index and `searchSettings(query, t)` with unit tests. Match in the active
   language, English as fallback. An entry whose label does not name the
   setting (a sentence, a provider name over its key field, a euphemism such as
   "Usage Statistics") carries a translated keyword list in
   `settings.keywords.*`; keyword-only hits rank below label hits.
2. `uiState.revealSetting(id)`: set tab and sub-tab, scroll to the setting,
   highlight it for about 2 s (theme variables only, respect
   `prefers-reduced-motion`). Focus goes to the setting's container, **not** to
   its control, so Enter in the result list can never flip a toggle (risk
   limits, confirmations). A block taller than the settings scrollport aligns
   to its top instead of the centre, so the heading stays visible.
3. Search field in the sidebar (above the tab bar on mobile): arrow keys, Enter,
   Esc, ARIA listbox. New strings in `de.json` and `en.json`. The query is not
   persisted.
4. Add `data-setting-id` and index entries tab by tab, one PR per tab, markup
   otherwise untouched.
5. Completeness test: per sub-tab, every control sits inside an indexed
   `[data-setting-id]`, and every index entry exists in the UI. Exceptions
   (e.g. "add provider" buttons) are an explicit list.

## Acceptance criteria

- [x] Typing filters settings across every tab — `settingsIndex.test.ts`
      (label/keyword matching, ranking, every entry findable in both languages)
      plus `SettingsSearch.component.test.ts` (list, ARIA, arrow keys) over a
      small fixture
- [x] Selecting a result navigates to it and highlights it —
      `SettingsContent.search.component.test.ts` switches the tab and waits for
      the highlight; the panels it mounts are real except the ones stubbed for
      speed
- [x] Every setting is reachable by searching its visible label, or its
      maintained keyword list where the label does not name it, in both
      languages — `settingsIndex.test.ts` (own-label findability per language,
      German-only dictionary cases, keyword lists)
- [x] No behaviour change to any setting itself — the reveal tests snapshot the
      affected values around Enter/Space; the diff adds markers, ids and the
      index entries that go with them, no setting logic
- [x] Entered values (API keys, secrets) are never searched or shown in results
      — an index entry is an id, a label key and a keyword list; no store value
      is read or rendered. Credential fields sit inside their card's block, but
      the block is only an anchor: the result shows the label, never the value
- [x] Selecting a result never changes a setting's value —
      `TradingTab.settingsIndex.component.test.ts` (four settings, including
      kill-switch and confirmation flags) and `RemainingTabs…` (three more)
- [x] A control without an index entry fails the completeness test — every
      view the tests render is walked by `settingsCompleteness.ts`, including
      the conditional branches they enter (cloud on, custom hotkeys, debug,
      custom provider, every background type). It also fails when a view
      renders no control at all. Removing the anchor of the paper-trades
      switch, the Market Tiles card, the duck reset or the window-rules group,
      and removing the background or provider-manager exception, each turns it
      red

## Out of scope

- `SettingsGroup` / `SettingsRow` and migrating the tabs to them (FEAT-0946)
- Content behind collapsed sections (AI provider manager, API keys): a result
  navigates to the section heading only
- A global shortcut (Ctrl+F, `/`)
- Persisting the search query

## Open questions

- Decided: indicators are indexed per indicator (about 25 entries), not per
  parameter (about 95 fields).
- Decided: a block that only exists for some values of a mode field is not
  indexed; the mode field is (Chart's decimals mode for its fixed-decimals
  slider, Background's type selector for every block below it, including the
  image/video URL field and the non-`none` opacity and blur controls).
- Decided: a label that does not name its setting gets a translated keyword
  list (`settings.keywords.*`), searched in both languages. Keyword-only hits
  rank below label hits. Entered values are in neither the label nor the
  keywords.
- Decided: a reveal that fails (indexed but not on the page) is only logged
  (`logger.warn`, forced). Today that state means a wiring bug and
  `SettingsContent.search.component.test.ts` guards the path, including one
  real money-path panel, since the one-tick assumption is what fails silently.
  If a target ever loads lazily, add a bounded retry and a message the trader
  can see.
- Decided: within a list of peer settings (confirmation actions, notification
  events), each row is its own entry. A row's channel columns or a card's
  credential fields are not: the row or card is the anchor.
- Decided: a sub-tab's own name is a keyword list on its section anchors, not on
  every field, so typing "Risiko" lists the Risk blocks (kill switch, limits,
  live grids, confirmations, notifications, channels) instead of one section.
  "Paper" sits on the mode block, the only entry whose label does not name the
  sub-tab.
- Accepted: duplicate labels resolve by index order, and Enter opens the first
  hit. "Mode"/"Modus" now opens Trading → Paper where it used to open Chart's
  crosshair mode; both rows carry their rail tab underneath, so the list still
  tells them apart. Reordering the index changes which one wins.
- State: every rail tab is indexed and step 5 is built. Trading → Risk
  (including confirmations, notifications and external channels), Paper and
  Audit have entries. The System dashboard and the order-audit log only display
  data and have none; the audit panel holds the retention note and the actions
  and has exactly one entry, `trading.audit.panel`. The completeness test walks
  every view the tests render, including their conditional states, and fails on
  a control that is neither inside an indexed block nor in the exception list
  of that test file (one list per file, view-specific selectors). It found real
  gaps: the paper-trades switch and the Market Tiles card had no anchor, the
  duck reset card had none, the window-rules anchor covered the heading but not
  the rule cards, and the chart-visibility anchor now wraps its toggles instead
  of sitting on the intro paragraph. The market-tile footer is not indexed as
  separate settings: it only exists while the tile switch is on, so the card is
  the single anchor - the same rule as the background type panel and the cloud
  opt-in.

## Links

- `docs/archive/plans/settings-ui-optimization-20260228.md`
- `docs/backlog/features/FEAT-0946-settings-row-components.md`
- `src/components/settings/`
- `src/lib/navigation/entry-points.ts`
- `src/stores/ui.svelte.ts`
