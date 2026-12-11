---
id: BUG-0901
title: A grid does not back off on venue rate limits
type: bug
status: done
priority: P2
milestone: none
editions: [community, pro, private]
area: exchange
data_class: none
adr: ADR-0027
depends_on: []
---

# BUG-0901 — A grid does not back off on venue rate limits

## Problem

A tight ladder places and cancels many orders at once (start, trailing shift). A rate-limit answer is treated like any failure.

## Proposal

Throttle placement per venue limit, retry rate-limited calls with backoff, and never read a limited call as a fill or a cancel.

## Money consequence

Money: a half-placed ladder; a cancel that did not go through.

## Acceptance criteria

- [ ] A test reproduces the problem and fails without the fix
- [ ] The test passes with the fix

## Out of scope

Everything not named in the proposal.

## Open questions

None yet. Found in the reconciliation of the grid implementation against `docs/RAG/Technische Architektur von Futures-Grid-Bots.md`.

## State

Placements already went through a throttle (one per 150 ms, queued) and a refused or rate-limited placement owes a book read with a growing back-off before anything else is placed, so a limited call is never read as a fill. Missing: cancels and position closes bypassed that throttle although the venue counts every request of the uid. Both now queue behind it. A rate-limited cancel is reported as failed by the existing settle step (`settleCancels`), never as withdrawn.
