---
id: BUG-0917
title: A late fee answer applies one account's rates to the next
type: bug
status: done
priority: P2
milestone: none
editions: [community, pro, private]
area: exchange
data_class: none
adr: none
depends_on: []
---

# BUG-0917 — A late fee answer applies one account's rates to the next

## Symptom

Switching the account while the fee rates are being derived can show the previous account's rates as "from broker" on the new one. The calculator and live grids read them.

## Evidence

**Demonstrated** by a test: an answer arriving after the session rotated overwrote or cleared the rates.

## Cause

`refreshDerivedFeeRates` did not check the account session after its request.

## Fix

An answer from a superseded session changes nothing.

## Acceptance criteria

- [x] A test reproduces the defect and fails without the fix
- [x] The test passes with the fix

## Out of scope

Replacing an API key under the same account keeps the rates derived with the old key until the next sync.
