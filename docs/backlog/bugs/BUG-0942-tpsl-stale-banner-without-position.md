---
id: BUG-0942
title: Chart warns about stale TP/SL levels although there is no position and no plan
type: bug
status: done
priority: P2
milestone: none
editions: [community, pro, private]
area: chart
data_class: none
adr: none
depends_on: []
assignee: claude
---

# BUG-0942 — Stale TP/SL warning with nothing to be stale

## Symptom

The chart permanently shows "TP/SL levels for BTCUSDT may be out of date — the
last refresh failed" while no position is open.

## Evidence

**Demonstrated** by `CandleChartView.component.test.ts` ("stays silent when the
symbol has no position and no plan"), which failed before the fix. The banner's
only condition was `tpSlState.error`.

## Cause

The chart reads the TP/SL plans on every price-line pass. In live mode without
API keys `tpSlService` throws `dashboard.alerts.noApiKeys`, the store keeps that
error until a read succeeds, and the banner showed it regardless of whether the
symbol had any level on screen. The TP/SL tab reported the same case as a
generic load failure.

Inferred, not reproduced on the reporting device: that missing or still locked
keys are what triggered the report.

## Fix

Show the banner only when the symbol has an open position or a held plan, and
name the missing API keys in the TP/SL tab. The read itself is unchanged, so a
position that arrives late still gets its lines.

## Acceptance criteria

- [x] A test reproduces the defect and fails without the fix
- [x] An open position still warns when the read as a whole fails (a failure of
      one symbol is swallowed before it gets here, see BUG-0941)
- [x] The TP/SL tab names missing API keys

## Out of scope

Per-symbol staleness (BUG-0941). Without readable keys no position can be read
either, so the chart then draws no position lines and shows no warning.

## Links

- BUG-0661 (introduced the banner)
