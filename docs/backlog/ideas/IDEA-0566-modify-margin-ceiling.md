---
id: IDEA-0566
title: Prospective margin ceiling for quantity-increasing modifies
type: idea
status: done
priority: P2
milestone: none
editions: [community, pro, private]
area: execution
data_class: A
adr: none
depends_on: [BUG-0548, BUG-0549]
---

# IDEA-0566 — Prospective margin ceiling for quantity-increasing modifies

Since BUG-0549 the gate measures required margin against the free balance
for opens and adds — but `checkMargin` never runs for `modify`, so a
quantity increase that BUG-0548's size and loss ceilings permit can still
grow the margin exposure past what the account holds. After BUG-0549 the
modify path is the remaining way around the balance check. Worst case is a
venue reject, not a fund loss, which is why this is an idea and not a bug.

## Proposal

Evaluate the resulting order's prospective margin requirement
(`qty × price / leverage`, same gross-of-fees basis as `checkMargin`) against
`availableMargin` for non-`reduceOnly`, non-`/api/tpsl` quantity-bearing
modifies, reusing `orderGate.insufficientMargin`:

- **Live unfilled orders (`status ∈ {NEW, INIT}` and `filled === 0`):** live
  `availableMargin` excludes resting `frozen` order margin, so the gate credits
  the resting order's reserved margin (`newRequired - oldRequired`).
  Verified non-increasing amends (`required <= 0`) pass without requiring
  `availableMargin` or `balanceBasis` (and without recording `availableMargin`
  as compared).
- **Paper mode (`frozen: "0"`) and partial/unverified fills:** compare full
  `newRequired` against `availableMargin` (explicit fail-closed tradeoff for
  partial fills because venue `filled` fields can be incomplete).
- **Confirmed balance basis (BUG-0947 parity):** manual live
  exposure-increasing modifies require a confirmed `balanceBasis` and enforce
  `displayed.accountSize <= basis`.
- **Fail-closed unmeasurability:** absent/non-finite balance records
  `availableMarginUnmeasured`; present finite balance with unmeasurable qty or
  price refuses with `orderGate.missing` naming `qty`/`price`; absent/non-positive/non-finite
  leverage falls back to `1x` notional.

## Out of scope

- Locking or reservation between verify and send: sequential intents are
  each measured against the same balance and only the venue sees the
  total. Named limitation, not fixed here.
- The shared `coversMargin(required, available)` comparison and the
  `freeSettlementBalance()` selector (M4 long term): unifies the
  calculator, panel and gate comparisons and replaces the three inline
  `assets.find(USDT)` reads. Sensible cleanup to do alongside, not
  required for the ceiling itself.
- Quantity-less price-only edits, `/api/tpsl` plans, `reduceOnly` orders, bot
  modifies (from `balanceBasis`), and verified non-increasing live amends
  (`required <= 0`): carry no new margin exposure and stay exempt. Note that
  BUG-0568 price-inflated reduces and equal-quantity amends (including Bitget's
  `payload.qty === undefined` shape) ARE still enforced through the margin
  ceiling.

## Acceptance criteria

- [x] A quantity-bearing modify whose incremental live (or full paper/partial-fill) margin exceeds `availableMargin` is refused with `insufficientMargin` (including BUG-0568 price-inflated reduces and equal-quantity amends)
- [x] A funded live increase (crediting resting `frozen` margin) and verified non-increasing live amends (`required <= 0`) pass; `reduceOnly`, `/api/tpsl`, and quantity-less price-only modifies remain exempt
- [x] Manual live exposure-increasing modifies enforce confirmed `balanceBasis` and `accountSize <= basis`; paper and bot modifies remain exempt from `balanceBasis`
- [x] Absent/non-finite balance on an exposure-increasing modify records `availableMarginUnmeasured`; present finite balance with unmeasurable qty/price fails closed with `orderGate.missing`; paper `order-detail` returns the flat `NormalizedOrder` shape with placement-time leverage capture so paper modifies use simulated order leverage
- [x] `npm run backlog:check` passes with this item (the index is generated on demand and never committed)

## Links

- `src/services/orderGate.ts` (`checkMargin`, open/add gating)
- BUG-0548 (modify risk ceilings), BUG-0549 (balance measurement)
