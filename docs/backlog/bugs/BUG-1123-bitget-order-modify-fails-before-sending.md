---
id: BUG-1123
title: Modifying a Bitget order fails before anything is sent
type: bug
status: specced
priority: P3
milestone: none
editions: [community, pro, private]
area: exchange
data_class: none
adr: none
depends_on: []
---

# BUG-1123 — Modifying a Bitget order fails before anything is sent

## Symptom

A modify of a Bitget order is rejected on the device. No component calls the
verb today, so no trader reaches it yet.

## Evidence

**Demonstrated:** `tradeService.modifyOrder` through the real signer on Bitget
rejects with `SIGNING_VENUE_PATH_UNKNOWN` and sends nothing.

## Cause

`src/services/trade/modifyOrder.ts:66` reads the order first. Bitget has no
`order-detail` path (`src/utils/exchange/restSigningPlan.ts:311-331`) and
`src/utils/server/venues/bitget.ts:777-781` answers it as unsupported, while the
adapter still offers `modifyOrder` (`bitgetAdapter.ts:238`).

## Money consequence

None today. Once something calls it, a resting Bitget order cannot be amended.
It fails closed: the order stays as it was.

## Fix

Build the order read from a verified endpoint, or declare modify unsupported for
Bitget.

## Acceptance criteria

- [ ] A test reproduces the rejection and fails without the fix
- [ ] Bitget either modifies the order or declares that it cannot
- [ ] 👤 Human review before merge

## Out of scope

A modify button.

## Links

- FEAT-1112, BUG-0597
