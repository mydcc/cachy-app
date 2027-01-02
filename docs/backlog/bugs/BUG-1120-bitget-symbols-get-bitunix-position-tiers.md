---
id: BUG-1120
title: Bitget symbols are given Bitunix position tiers
type: bug
status: specced
priority: P2
milestone: none
editions: [community, pro, private]
area: exchange
data_class: none
adr: none
depends_on: []
---

# BUG-1120 — Bitget symbols are given Bitunix position tiers

## Symptom

With Bitget active, maintenance-margin tiers shown to estimates are Bitunix's
tiers for a symbol of the same name.

## Evidence

**Derived:** `src/services/tradeService.ts:900-922` calls
`/api/position-tiers`, which asks Bitunix
(`src/routes/api/position-tiers/+server.ts:46`), without a venue check.
`src/services/app.ts:901` calls it for the active symbol on any venue. The grid
editor reads the result (`src/stores/alerts.svelte.ts:909,970,1360`). Whether the
editor is offered while Bitget is active was not checked; a live grid is
Bitunix-only.

## Cause

The port has no venue and no Bitget tier source.

## Money consequence

A grid editor or backtest estimate for Bitget rests on another venue's limits
and can show more room than the trader has. No live gate is affected, because a
live grid is Bitunix-only.

## Fix

Fetch and store tiers for Bitunix only; say that tiers are unavailable on Bitget
until a Bitget source is verified.

## Acceptance criteria

- [ ] A test shows Bitunix tiers stored for a Bitget session and fails without
      the fix
- [ ] With Bitget active no Bitunix tier reaches an estimate
- [ ] 👤 Human review before merge

## Out of scope

Reading Bitget's own tiers.

## Links

- FEAT-1112, FEAT-0075
