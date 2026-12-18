---
id: BUG-1008
title: Missing tests: paper one-way close branch and gate check for short positions
type: bug
status: specced
priority: P3
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: none
depends_on: [BUG-1001]
---

# BUG-1008 — Missing tests: paper one-way close branch and gate check for short positions

## Symptom

Two behaviours added by BUG-1001 have no direct test:

1. The paper simulator's close resolution for a one-way payload
   (positions are hedge-shaped; the simulator inverts the side for a
   one-way close) is untested.
2. The gate's side-inversion check is tested for longs but not for a
   SHORT position closed with BUY on a one-way account (the exact
   shape the live verification exercised).

## Evidence

**Derived** — PR #5080 review finding I, from reading the test suites
around `src/services/trade/closePosition.test.ts` and the gate tests.
The live BUG-1001 verification (FEAT-0984 Step 3) covered the short
case live, but nothing guards it in CI.

## Cause

The BUG-1001 test pass targeted the long/one-way and hedge shapes;
the paper branch and the short gate case were added without coverage.

## Fix

Add the two tests; no production change expected. If a test fails,
that becomes a real bug to fix in the same change and noted here.

## Acceptance criteria

- [ ] Paper test: a one-way close payload against a hedge-shaped
      paper position closes it (side inverted, quantity reduced)
- [ ] Gate test: SHORT position + BUY + `reduceOnly: true` +
      `positionMode: "ONE_WAY"` passes; the same-side variant refuses
- [ ] Both tests fail if the corresponding production branch is
      reverted (mutation spot-check)

## Out of scope

- New production behaviour.

## Links

- BUG-1001 — mode-aware close fix
- PR #5080 review finding I
