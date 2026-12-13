---
id: BUG-0957
title: "Balance state hint shifts the layout; 0 USDT shows before the first read"
type: bug
status: done
priority: P2
milestone: none
editions: [community, pro, private]
area: ui
data_class: none
adr: none
depends_on: []
---

# BUG-0957 — Balance hint shifts the layout; `0 USDT` before the first read

## Symptom

Reported by the account holder, 2026-12-13:

- "Wird bestätigt …" under Account Balance appears on its own line and moves
  everything below it.
- After switching Paper → Live, Market Activity shows `0 USDT` available
  until the account read lands.

## Fix

The hint sits in the label's line. The sidebar passes no balance until a read
landed, so it shows `-`.

## Acceptance criteria

- [x] The hint is in the label row, above the field (component test)
- [x] No `0 USDT` before the first account read (component test)
