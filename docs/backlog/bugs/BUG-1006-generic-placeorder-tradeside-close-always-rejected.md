---
id: BUG-1006
title: Generic placeOrder with tradeSide CLOSE is always rejected live on Bitunix
type: bug
status: specced
priority: P2
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: none
depends_on: [BUG-1001]
---

# BUG-1006 — Generic placeOrder with tradeSide CLOSE is always rejected live on Bitunix

## Symptom

A Bitunix close sent through the generic `placeOrder` path with
`tradeSide: "CLOSE"` (but not built by the mode-aware close lanes) is
always refused — by the gate today, which requires a `positionMode`
on live Bitunix `tradeSide: "CLOSE"` payloads. Any future caller of
the generic path would discover this only at send time.

## Evidence

**Derived** — PR #5080 review finding G. No caller in the current code
reaches the generic path with `tradeSide: "CLOSE"`; the refusal is
fail-safe (nothing is sent), so this is a dead-end shape, not a live
loss path.

## Cause

The generic order builder never learned the BUG-1001 mode-aware close
contract, so its CLOSE output cannot satisfy the gate.

## Fix

Either route generic CLOSE intent through the mode-aware builder
(`buildCloseOrderFields`) or refuse CLOSE intent in the generic path
at build time with a named, translated reason — so the next caller
fails loudly in code review, not silently at runtime.

## Acceptance criteria

- [ ] A test drives the generic path with CLOSE intent and shows the
      chosen behaviour (mode-aware shape, or an explicit build-time
      refusal naming the reason)
- [ ] No live Bitunix `tradeSide: "CLOSE"` payload can be produced
      without a resolved `positionMode`

## Out of scope

- The dialog, flash-close fallback and grid lanes (BUG-1001).

## Links

- BUG-1001 — mode-aware close contracts
- PR #5080 review finding G
