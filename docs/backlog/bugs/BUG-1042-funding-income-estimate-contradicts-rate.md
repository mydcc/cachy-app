---
id: BUG-1042
title: "The 24h funding income estimate contradicts the funding rate"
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

# BUG-1042 — The 24h funding income estimate contradicts the funding rate

## Symptom

Trade setup for a SOLUSDT short, size 0.73 at 60.16, funding rate 0.008 %:
"Est. 24h Funding Income: -0.3 USDT" (trader screenshot, 2026-12-26).

## Evidence

**Demonstrated:** the screenshot. A positive rate pays the short, and three
settlements on 43.9 USDT would be about +0.01 USDT. Sign and size both look
wrong. The calculation has not been read, so the basis of the figure is unknown.

## Fix

Check the sign and the base of the estimate, or label what it is computed on.

## Money consequence

The trader can read expected income as a cost, or misjudge its size.

## Acceptance criteria

- [ ] A test with a short and a positive rate shows positive income
- [ ] The base of the estimate is recorded here

## Out of scope

Funding in the journal (FEAT-0904).
