---
id: FEAT-0946
title: Introduce SettingsGroup and SettingsRow components for settings tabs
type: feature
status: idea
priority: P3
milestone: none
editions: [community, pro, private]
area: ui
data_class: none
adr: none
depends_on: [FEAT-0022]
size: L
estimate: 16
---

# FEAT-0946 — Introduce SettingsGroup and SettingsRow components for settings tabs

## Problem

Settings rows share no common markup. Every tab builds label, control and hint
its own way, so a new setting can be added without the `data-setting-id` that
the settings search (FEAT-0022) needs, and nothing fails when it is forgotten.

## Proposal

Add `SettingsGroup` (titled container) and `SettingsRow` (label, description,
control) under `src/components/settings/ui/`. `SettingsRow` takes `id` and
`labelKey` as required props and renders `data-setting-id` itself. Migrate the
tabs one at a time, one PR per tab.

Split out of FEAT-0022 on purpose: the search does not need this refactor, and
rewriting roughly 470 control sites in one go would put settings that guard
money at risk for no gain to the search.

## Acceptance criteria

- [ ] No setting changes behaviour: every binding, default and persisted key is
      untouched by the migration
- [ ] Every `SettingsRow` carries its `data-setting-id` without the tab author
      writing it
- [ ] The completeness test from FEAT-0022 reduces to "every control sits in a
      `SettingsRow`"
- [ ] Existing component tests and `settingsGridAdoption.test.ts` still pass or
      are updated with a stated reason

## Out of scope

- Changes to the search itself (FEAT-0022)
- Restyling the settings window beyond what the shared rows require

## Open questions

- How do the very different layouts (`VisualsBackground`, indicator cards,
  account cards) fit one row component without turning it into a bag of
  special-case props? Decide before the first tab is migrated.
- Human review is required before merging the Risk, Paper Trading,
  Confirmation and Order Audit tabs (money paths).

## Links

- `docs/backlog/features/FEAT-0022-settings-search.md`
- `src/components/settings/`
- `src/components/settings/shared/SettingsGrid.svelte`
