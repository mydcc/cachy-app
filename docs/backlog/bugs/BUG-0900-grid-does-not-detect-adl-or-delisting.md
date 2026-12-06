---
id: BUG-0900
title: A live grid does not notice auto-deleveraging or a delisting symbol
type: bug
status: idea
priority: P1
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: ADR-0027
depends_on: []
---

# BUG-0900 — A live grid does not notice auto-deleveraging or a delisting symbol

## Problem

An ADL event or a delisting notice changes the position under the grid without a fill of its own. The grid keeps placing against a position it no longer holds.

## Proposal

Read the position against the grid's expected size on every reconcile; on a mismatch with no own fill, pause the grid and tell the trader. Stop on a delisting notice.

## Money consequence

Money: orders against a wrong position; unprotected exposure after the venue reduced it.

## Acceptance criteria

- [ ] A test reproduces the problem and fails without the fix
- [ ] The test passes with the fix

## Out of scope

Everything not named in the proposal.

## Open questions

None yet. Found in the reconciliation of the grid implementation against `docs/RAG/Technische Architektur von Futures-Grid-Bots.md`.
