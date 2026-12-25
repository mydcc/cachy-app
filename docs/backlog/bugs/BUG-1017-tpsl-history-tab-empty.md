---
id: BUG-1017
title: "TP/SL history tab stays empty after TP/SL orders were placed, changed and removed"
type: bug
status: specced
priority: P2
milestone: none
editions: [community, pro, private]
area: trade-panel
data_class: none
adr: none
depends_on: []
---

# BUG-1017 — TP/SL history tab stays empty after TP/SL orders were placed, changed and removed

## Symptom

The TP/SL tab shows nothing under History although TP and SL orders existed, were modified and ended with their positions.

## Evidence

**Demonstrated** (2026-12-25, trader observation); the pending list was correctly empty. Cause unknown: the venue may list only some end states, the request may lack a parameter, or the reader may drop rows. The journal-independent path is `routes/api/tpsl` `action: history` (`tpsl/get_history_orders`).

## Fix

Inspect the venue response first. Then fix the request or parsing, or label the tab with what the venue actually lists.

## Acceptance criteria

- [ ] The venue response for an account with ended TP/SL orders is recorded as field names only
- [ ] The tab shows those orders, or states why it cannot

## Out of scope

Pending TP/SL list.
