---
id: FEAT-0913
title: Verify the sign of Bitunix's position funding on a real settlement
type: feature
status: specced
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

## Money consequence

A wrong sign books received funding as a cost, or paid funding as income.

## Acceptance criteria

- [ ] Recorded here: side, rate sign, paid or received, the value Cachy showed (open and closed position)
- [ ] The result is stated as "paid = positive" or "paid = negative"
- [ ] FEAT-0904 is updated with it

## Out of scope

Writing funding to the journal (FEAT-0904).
