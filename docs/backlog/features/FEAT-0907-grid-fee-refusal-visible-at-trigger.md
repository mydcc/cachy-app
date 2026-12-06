---
id: FEAT-0907
title: The fee refusal is visible when a trigger-started grid is armed
type: feature
status: idea
priority: P2
milestone: none
editions: [community, pro, private]
area: ui
data_class: none
adr: ADR-0027
depends_on: []
---

# FEAT-0907 — The fee refusal is visible when a trigger-started grid is armed

## Problem

A grid with a start trigger is refused for fee reasons only when the trigger fires, so the trader learns it after the fact.

## Proposal

Show the fee refusal at arming, using the same check the start runs, and again when the trigger fires.

## Money consequence

Money: a run the trader expected does not start; the market moves on.

## Acceptance criteria

- [ ] A test reproduces the problem and fails without the fix
- [ ] The test passes with the fix

## Out of scope

Everything not named in the proposal.

## Open questions

None yet. Found in the reconciliation of the grid implementation against `docs/RAG/Technische Architektur von Futures-Grid-Bots.md`.
