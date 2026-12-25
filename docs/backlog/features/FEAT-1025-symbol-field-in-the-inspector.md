---
id: FEAT-1025
title: "Suggest and complete symbols in the inspector's symbol field"
type: feature
status: idea
priority: P2
milestone: none
editions: [community, pro, private]
area: ui
data_class: none
adr: none
depends_on: []
parent: FEAT-1024
---

# FEAT-1025 — Suggest and complete symbols in the inspector's symbol field

Part of [FEAT-1024](FEAT-1024-rework-automation-navigation-and-inspector.md);
settle the design in that interview.

## Problem

The symbol field for alerts and bots is a plain text field. The field in the grid
form already offers suggestions, so the same inspector behaves in two ways.

## Proposal

- Suggest at least the favourites, or all symbols of the venue.
- Complete a base asset on its own: `SOL` becomes `SOLUSDT`.
- Optional: a dropdown with all symbols.
- One shared field for alerts, bots and grids.

## Money consequence

A completion that picks the wrong market would trade the wrong market. An
ambiguous entry must be left for the trader to choose.

## Acceptance criteria

- [ ] Alert, bot and grid forms use the same symbol field
- [ ] Favourites are offered without typing
- [ ] `SOL` resolves to `SOLUSDT`; the resolved symbol is visible before saving
- [ ] An ambiguous or unknown entry is never completed silently

## Out of scope

The symbol field of the main trade form.

## Open questions

Favourites only, or all symbols? Is the extra dropdown wanted?

## Links

- `src/components/alerts/AlertPanelView.svelte`
- `src/components/alerts/bots/GridBotEditor.svelte`
- `src/components/shared/windows/SymbolPickerView.svelte`
