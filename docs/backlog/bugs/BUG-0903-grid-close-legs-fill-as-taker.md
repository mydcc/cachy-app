---
id: BUG-0903
title: A grid's closing legs can fill as taker and eat the grid step
type: bug
status: done
priority: P2
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: ADR-0027
depends_on: []
---

# BUG-0903 — A grid's closing legs can fill as taker and eat the grid step

## Problem

Closing orders that cross the book fill at taker fees. The fee refusal assumes the configured fee path.

## Proposal

Post-only closing legs where the venue offers them, or count the taker fee in the start refusal.

## Money consequence

Money: a cycle that earns less than its fees.

## Acceptance criteria

- [ ] A test reproduces the problem and fails without the fix
- [ ] The test passes with the fix

## Out of scope

Everything not named in the proposal.

## Open questions

None yet. Found in the reconciliation of the grid implementation against `docs/RAG/Technische Architektur von Futures-Grid-Bots.md`.

## State

Closed by the second proposal option, which was already in force: a live grid's start refusal (`gridSlotsBelowFee`) takes the venue's taker fee (`liveFeeFraction`, read through `liveFeeRate`) for both legs, so a cycle whose closing leg fills as taker is still counted. `liveGridEnvironment.test.ts` pins that the live environment answers with the live rate. Post-only closing legs stay out of scope.
