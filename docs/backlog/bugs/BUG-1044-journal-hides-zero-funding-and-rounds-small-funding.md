---
id: BUG-1044
title: "The journal hides a zero funding fee and rounds a small one to 0"
type: bug
status: specced
priority: P2
milestone: none
editions: [community, pro, private]
area: journal
data_class: A
adr: none
depends_on: [BUG-1014]
---

# BUG-1044 — The journal hides a zero funding fee and rounds a small one to 0

## Symptom

- The trade drawer drops the "Funding Fee" row when the fee is 0. The trader
  cannot tell "none" from "not read".
- The journal table shows "0" in "Funding" for a fee of 0.0034.

## Evidence

**Demonstrated:** trader report and screenshot (2026-12-26).
**Demonstrated in code:** `TradeDetailDrawer.svelte` renders the row only if the
absolute fee is above 0; `JournalTable.svelte` formats it with 2 decimals.

## Fix

Always show the row, 0 as 0 and unknown as "—". Show enough decimals.

## Money consequence

A real cost or income reads as none.

## Acceptance criteria

- [ ] Zero, unknown and 0.0034 are distinguishable in drawer and table

The table is done with BUG-1014 (four decimals, "—" for unknown). The drawer is open.

## Out of scope

The sign and the sums (BUG-1014).
