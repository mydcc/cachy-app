---
id: BUG-0898
title: A grid places lines at unrounded prices when the symbol's tick size is unknown
type: bug
status: idea
priority: P1
milestone: none
editions: [community, pro, private]
area: exchange
data_class: none
adr: ADR-0027
depends_on: []
---

# BUG-0898 — A grid places lines at unrounded prices when the symbol's tick size is unknown

## Problem

Without symbol metadata the ladder keeps unrounded step prices. The venue rejects the order or rounds it to another line, so two levels can land on one price or a fill lands off its line.

## Proposal

Refuse the start (fail closed) while tick size or quantity step is unknown; round every line and quantity to the venue's step before placement.

## Money consequence

Money: a rejected opening leaves a level unprotected; a rounded one breaks the one-level gap and the counter order.

## Acceptance criteria

- [ ] A test reproduces the problem and fails without the fix
- [ ] The test passes with the fix

## Out of scope

Everything not named in the proposal.

## Open questions

None yet. Found in the reconciliation of the grid implementation against `docs/RAG/Technische Architektur von Futures-Grid-Bots.md`.
