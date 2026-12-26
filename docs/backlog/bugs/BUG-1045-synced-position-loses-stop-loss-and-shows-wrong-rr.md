---
id: BUG-1045
title: "A synced position has no stop loss and a meaningless R/R"
type: bug
status: specced
priority: P1
milestone: none
editions: [community, pro, private]
area: journal
data_class: none
adr: none
depends_on: []
---

# BUG-1045 — A synced position has no stop loss and a meaningless R/R

## Symptom

The position had a stop (60.65, moved to 60.37) and a target (59.3) on the
venue. The journal shows SL 0, SL ATR "—", risk amount 0 and still "R/R 2.33R"
on a trade it books as lost. The CSV states R/R 0.00.

## Evidence

**Demonstrated** (2026-12-26): venue lifecycle, journal screenshot, CSV. Why the
stop was not found, and where 2.33R comes from, has not been read.

## Fix

Read the stop of a position-level TP/SL at sync. Without a stop, show R as
unknown.

## Money consequence

Risk and R statistics of the journal are wrong.

## Acceptance criteria

- [ ] A synced position with a TP/SL plan carries its stop
- [ ] Without a stop, no R value is shown, and the CSV leaves it blank

## Out of scope

Net PnL (BUG-1043).
