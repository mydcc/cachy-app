---
id: BUG-1040
title: "A TP/SL set on the Bitunix chart cannot be moved in Cachy: no quantity"
type: bug
status: specced
priority: P2
milestone: none
editions: [community, pro, private]
area: exchange
data_class: none
adr: none
depends_on: []
---

# BUG-1040 — A TP/SL set on the Bitunix chart cannot be moved in Cachy

## Symptom

Dragging TP/SL in the Cachy chart fails with "a level of this plan has no
quantity at the venue; nothing was sent, change it at the venue"
(`tpSlQtyMissing`, trader screenshot, 2026-12-25). The TP/SL tab listed the TP
with quantity 0.

## Evidence

**Demonstrated:** the message and the quantity 0. **Inferred:** the plan is a
whole-position TP/SL, which has no quantity by design, and Cachy handles it as
a partial plan.

## Fix

Recognise the whole-position plan and modify it as one.

## Money consequence

The trader cannot move protection from Cachy and has to switch to the venue.

## Acceptance criteria

- [ ] A test with a position plan from the venue fails without the fix
- [ ] Both levels can be moved, on the chart and in the tab

## Out of scope

Partial TP/SL.
