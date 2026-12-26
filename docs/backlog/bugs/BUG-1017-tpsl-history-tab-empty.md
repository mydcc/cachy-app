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

Seen again 2026-12-25: the History sub-tab stayed empty after LINKUSDT was
closed by its stop (trader report). To check together with this item: the last
screenshot showed that stop at 7.87 while the chart low was about 7.905, so
confirm the trigger price and fill in the exchange history (the stop may have
been moved after the screenshot).

## Money consequence

The trader cannot check afterwards whether a stop was triggered and at what price.

## Fix

Needed first: one `get_history_orders` answer after an ended TP/SL. Only field
names, which of them are empty or 0, and spellings are recorded here; no ids,
client ids, signatures, prices, quantities or times. [BUG-1045](BUG-1045-synced-position-loses-stop-loss-and-shows-wrong-rr.md)
reads the same rows and needs this before it is released.

Inspect the venue response first. Then fix the request or parsing, or label the tab with what the venue actually lists.

## Acceptance criteria

- [ ] The venue response for an account with ended TP/SL orders is recorded as field names only
- [ ] The tab shows those orders, or states why it cannot

## Out of scope

Pending TP/SL list.
