---
id: FEAT-0905
title: A live grid cancels its orders when Cachy stops reporting
type: feature
status: dropped
priority: P1
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: ADR-0027
depends_on: []
---

# FEAT-0905 — A live grid cancels its orders when Cachy stops reporting

## Problem

Cachy runs on the device. If the device sleeps or loses its connection, resting orders stay on the venue with nobody managing the position.

## Proposal

Use the venue's cancel-all-after (or equivalent) refreshed on every cycle, and show its state in the Inspector.

## Money consequence

Money: an unmanaged position and resting orders while the market moves.

## Acceptance criteria

- [ ] A test reproduces the problem and fails without the fix
- [ ] The test passes with the fix

## Out of scope

Everything not named in the proposal.

## Open questions

Found in the reconciliation of the grid implementation against `docs/RAG/Technische Architektur von Futures-Grid-Bots.md`.

- **Is there a venue-side dead-man's switch?** Bitunix documents `cancel_all_orders` only; its trade API has no countdown / cancel-all-after endpoint (`docs/bitunix-api/07_trade.md`). A client-side watchdog cannot act while the device sleeps or the connection is gone, which is exactly the case this item is about.

## State

Dropped for Bitunix (decision 2026-12-07): no venue-side countdown endpoint exists, and a client-side watchdog would not cover device sleep. Reopen if Bitunix adds a cancel-all-after endpoint.
