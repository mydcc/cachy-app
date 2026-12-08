---
id: BUG-0916
title: The editor of a live grid calculates with the paper account's fees
type: bug
status: done
priority: P2
milestone: none
editions: [community, pro, private]
area: ui
data_class: none
adr: ADR-0031
depends_on: []
---

# BUG-0916 — The editor of a live grid calculates with the paper account's fees

## Symptom

The editor of a live grid takes its fees from the paper settings. Fee amounts, the minimum viable spacing, the level suggestion, the loss estimate and the backtest can therefore differ from what the venue charges. The editor can also pass a spacing that the start then refuses as below the fee, or the reverse.

## Evidence

**Demonstrated** by tests: a live grid's backtest received the paper maker rate, and the editor had one fee source for both levels. Not observed in the app.

- `gridEditorContext.feeRate` in `src/stores/alerts.svelte.ts` returns the paper `takerFeeBps`, for every grid.
- `gridEditorContext.backtest` in the same file passes the paper `makerFeeBps` and `takerFeeBps`.
- The runtime of a live grid uses `liveFeeFraction` (`src/stores/liveGridMount.ts`): the venue's taker rate, else the Bitunix rate from Settings, else the documented default. `startGridInternal` in `src/services/alertEngine/gridRuntime.ts` runs its spacing check on that rate.

## Cause

The editor context predates live grids and has one fee source.

## Money consequence

The trader decides on fees, spacing and loss figures that do not belong to the account the grid trades on. A paper fee below the real one flatters the grid. The start check uses the live rate, so it does not rely on the editor's figure.

## Fix

For a grid with consequence level `send`, the editor reads the rate the runtime reads, from one shared function. The backtest of a live grid takes live maker and taker rates. A paper grid keeps the paper settings.

## Acceptance criteria

- [x] A test reproduces the defect and fails without the fix
- [x] The test passes with the fix
- [x] Editor and start check of a live grid use the same taker rate
- [x] A paper grid's figures are unchanged

## Out of scope

The leverage and position tiers the editor reads: not checked for this item.
