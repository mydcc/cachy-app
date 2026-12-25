---
id: BUG-1014
title: "Synced Bitunix trades subtract trading fees twice"
type: bug
status: specced
priority: P1
milestone: none
editions: [community, pro, private]
area: journal
data_class: A
adr: none
depends_on: []
---

# BUG-1014 — Synced Bitunix trades subtract trading fees twice

## Symptom

The journal shows a net result that is lower than the venue's by exactly the trading fees. A trade that is slightly positive after fees is booked as `Lost`.

## Evidence

**Demonstrated** (live, 2026-12-25, two closed positions): journal net = venue position PnL minus the fees a second time, to the last digit. Synthetic example: gross +0.20, fees 0.15, venue position PnL +0.05, journal -0.10.

`src/services/syncService.ts` computes `netPnl = realizedPnl.plus(funding).minus(fee.abs())` from the position history's `realizedPNL`. The vendor mirror (`docs/bitunix-api/05_position.md`) says that field excludes fees; the live values show they are already deducted.

## Fix

Do not deduct the fee again for Bitunix position history. Settle whether `funding` is also already included before touching that term (no funding settled in the observed trades). Decide how already-synced entries are corrected: recompute on the next sync, or an explicit trader action. Never rewrite journal entries silently.

## Acceptance criteria

- [ ] A test with a venue record carrying a fee-net `realizedPNL` reproduces the double deduction and fails without the fix
- [ ] `status` is `Won` for a trade that is positive after fees
- [ ] Funding handling is stated, with its evidence
- [ ] The treatment of already-synced entries is decided and recorded here
- [ ] The vendor mirror records the observed semantics

## Out of scope

Bitget sync; paper and manual journal entries.
