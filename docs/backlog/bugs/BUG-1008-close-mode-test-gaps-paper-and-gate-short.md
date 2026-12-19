---
id: BUG-1008
title: Missing tests - paper one-way close branch and gate check for short positions
type: bug
status: done
assignee: opencode
branch: fix/bug1008-close-mode-test-gaps
priority: P3
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: none
depends_on: [BUG-1001]
---

# BUG-1008 — Missing tests - paper one-way close branch and gate check for short positions

## Symptom

Two behaviours added by BUG-1001 have no direct test:

1. The paper simulator's `ONE_WAY` close inversion
   (`PaperExchange.resolveClosePositionSide` in
   `src/services/paperExchange.ts:791-810`).
2. The gate's side-inversion check for a SHORT position closed with
   `BUY` on a one-way account (only the long → `SELL` case is covered
   in the BUG-1001 gate describe block).

## Evidence

**Derived** — PR #5080 review finding I, from reading the current test
suites:

- In `PaperExchange.resolveClosePositionSide` the checks run in order:
  `payload.posSide` first, then a `payload.positionId` lookup in
  `paperState.positions`, and only when both miss does
  `payload.positionMode === "ONE_WAY"` invert `fallbackSide`. A test
  payload that carries `posSide` or a matching `positionId` passes
  through an earlier branch and never exercises the ONE_WAY branch.
- `src/services/orderGate.test.ts` ("orderGate — BUG-1001 Bitunix close
  by position mode") exercises a displayed long (`displayed.side = BUY`
  / close `SELL`); the SHORT displayed position + `BUY` close path
  (the live verification case) has no test.

## Cause

The BUG-1001 test pass covered the long/one-way and hedge shapes; the
paper branch and the short gate case were added without dedicated
coverage.

## Fix

Add the two tests; no production change is expected. If a test exposes
a real defect, fix it in the same change and note it here.

## Acceptance criteria

- [x] Paper test uses a payload with `positionMode: "ONE_WAY"`, no
      `posSide`, and no `positionId` matching a paper position, so
      `resolveClosePositionSide` reaches the ONE_WAY branch; asserts the
      resolved close side is the inverse of the fallback side. Fails if
      the ONE_WAY branch is reverted (mutation spot-check)
- [x] Gate test: a SHORT displayed position with payload `BUY`,
      `reduceOnly: true`, `positionMode: "ONE_WAY"` passes; the
      same-side `SELL` variant refuses with the side mismatch. The test
      fails if the one-way inversion check is reverted
- [x] Existing long/one-way, hedge and BUG-0971 gate tests stay green

## Resolution

Tests only, no production change. `paperExchange.test.ts` (closing)
adds one-way BUY-closes-short and SELL-closes-long without `posSide` or
`positionId`; `orderGate.test.ts` (BUG-1001 block) adds the short +
`BUY` approval and the short + `SELL` side-mismatch refusal. Reverting
the paper ONE_WAY branch and the gate's Bitunix ONE_WAY condition on a
scratch copy turned all four new tests red.

## Out of scope

- New production behaviour (unless a test exposes a real bug).
- The dialog/modal lanes (covered in `closePosition.test.ts`).

## Links

- BUG-1001 — mode-aware close fix and its test suite
- PR #5080 review finding I (derived from the code above; no GitHub
  review comment exists for that PR)
