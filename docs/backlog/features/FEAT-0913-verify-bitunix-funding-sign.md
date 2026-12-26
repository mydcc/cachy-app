---
id: FEAT-0913
title: Verify the sign of Bitunix's position funding on a real settlement
type: feature
status: done
priority: P1
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: ADR-0027
depends_on: []
---

# FEAT-0913 — Verify the sign of Bitunix's position funding on a real settlement

Manual check by the owner, on a real account. No agent can do it.

## Problem

Bitunix does not document whether a paid funding fee arrives as a positive or a negative `funding` value on a position. The journal reads a positive `fundingFee` as a cost, so a grid's funding stays out of the journal until the sign is known (FEAT-0904).

## Proposal

1. Hold a small position across a funding time.
2. Note the side and the sign of the funding rate (positive rate: longs pay, shorts receive).
3. Read the "Funding" value on the position row in Cachy.
4. Compare it with the venue's own record: was the amount paid or received?
5. Close the position and check that the position history states the same sign.

## Result (live, 2026-12-26, open position)

- SOLUSDT short 0.73 at 60.12, isolated 2x, funding rate +0.0080 % (shorts receive).
- Venue "Transaction History", 17:00:00: "Funding Cost" +0.00336559 USDT, a
  credit (the entry fee is listed as -0.01843279).
- Cachy position card without reload: "Funding" 0 before, 0.0034 after.
- **Positive = received**, so paid = negative (the paid case itself was not
  observed). The journal's positive-is-cost `fundingFee` needs the sign flipped.
- "Realized PnL" on the card moved from -0.0184 to -0.0151, i.e. fee plus
  funding, although `docs/bitunix-api/05_position.md` says `realizedPNL`
  excludes both (BUG-1014).
- Closed position: the venue's details state funding +0.00336559, "Receive",
  settlement rate 0.0076 %. Cachy's synced journal entry carries +0.0034, the
  same sign, but shows it as a cost (BUG-1014).

## Money consequence

A wrong sign books received funding as a cost, or paid funding as income.

## Acceptance criteria

- [x] Recorded here: side, rate sign, paid or received, the value Cachy showed (open and closed position)
- [x] The result is stated as "paid = positive" or "paid = negative"
- [x] FEAT-0904 is updated with it

## Out of scope

Writing funding to the journal (FEAT-0904).
