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
`get_pending_orders` answer for a TP/SL set on the Bitunix chart, recorded as in
[BUG-1017](BUG-1017-tpsl-history-tab-empty.md): field names only.

## Fix

Decide after the venue's answer is known. Never guess a quantity.

Careful with a plan that has a quantity on one leg only: the endpoint for
position plans takes no quantity (`docs/bitunix-api/06_tp_sl.md`). Sending such a
plan there could turn a partial TP or SL into one for the whole position. If the
venue offers no safe way, Cachy refuses and names the reason.

## Money consequence

The trader cannot move protection from Cachy and has to switch to the venue.

## Acceptance criteria

- [ ] The real shape of the plan is recorded here (field names, which are empty or 0)
- [ ] A test with that shape fails without the fix
- [ ] Both levels can be moved, on the chart and in the tab, or the refusal says why not
- [ ] A partial level never becomes one for the whole position
- [ ] Verified live: after moving one level, the venue shows the other with the same price and quantity

## Out of scope

Creating partial TP/SL in Cachy. A partial plan that already exists must be moved
safely or refused, as described above.
