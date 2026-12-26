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

**Demonstrated:** the message and the quantity 0.

**Demonstrated in code:** `src/services/trade/tpSlRestingPlan.ts` already accepts
a plan without a quantity on both legs. The message appears only when exactly one
leg has none. The earlier guess, a plan without any quantity, does not explain it.

**Open:** what Bitunix really sends for such a plan. Needed: one
`get_pending_orders` answer for a TP/SL set on the Bitunix chart, without ids and
signatures.

## Fix

Decide after the venue's answer is known. If one leg is position-wide, modify it as
one and leave the other as it is. Never guess a quantity.

## Money consequence

The trader cannot move protection from Cachy and has to switch to the venue.

## Acceptance criteria

- [ ] The real shape of the plan is recorded here (field names, which are empty or 0)
- [ ] A test with that shape fails without the fix
- [ ] Moving one level leaves the other unchanged at the venue
- [ ] Both levels can be moved, on the chart and in the tab

## Out of scope

Partial TP/SL.
