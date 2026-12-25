---
id: FEAT-1026
title: "Replace native dropdowns with the themed one"
type: feature
status: idea
priority: P3
milestone: none
editions: [community, pro, private]
area: ui
data_class: none
adr: none
depends_on: []
parent: FEAT-1024
---

# FEAT-1026 — Replace native dropdowns with the themed one

Part of [FEAT-1024](FEAT-1024-rework-automation-navigation-and-inspector.md).

## Problem

The dropdowns of the Automation window are native. Their opened list ignores the
theme: it shows the browser's blue selection on a light border.

## Proposal

Use the existing `SelectDropdown.svelte`, which was written as a themed
replacement, with theme variables only. Start with the Automation window. A text
count on 2026-12-25 found 79 `<select` occurrences in 32 components (comments
included), so the rest of the app is a second step.

## Money consequence

None, provided the selected values stay the same.

## Acceptance criteria

- [ ] No native dropdown is left in the Automation window
- [ ] Keyboard operation and screen reader names work as before
- [ ] No hardcoded colours
- [ ] The remaining native dropdowns are listed here, each to replace or to keep

## Out of scope

Changing which options a dropdown offers. The wording is part of FEAT-1024.

## Open questions

Whole app, or the Automation window only?

## Links

- `src/components/shared/SelectDropdown.svelte`
