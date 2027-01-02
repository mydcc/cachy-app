---
id: BUG-1119
title: A Bitget order is built for hedge mode when the position mode is unknown
type: bug
status: specced
priority: P1
milestone: none
editions: [community, pro, private]
area: exchange
data_class: none
adr: none
depends_on: []
---

# BUG-1119 — A Bitget order is built for hedge mode when the position mode is unknown

## Symptom

When Cachy does not know a Bitget account's position mode, it builds the order as
if the account were in hedge mode. Bitunix orders in the same situation are
verified or refused.

## Evidence

**Derived:**

- `src/services/tradeService.ts:1144-1172`: anything but a known `one_way` sends
  `posSide`.
- For live Bitget the store learns the mode from a position carrying `holdMode`
  (`src/stores/account.svelte.ts:802`). Open orders do not set it and the account
  endpoint has none (`src/utils/server/venues/bitget.ts:92`).
- Bitunix resolves the mode and refuses when unknown
  (`src/services/trade/placeOrder.ts:128`), the gate checks it for reducing
  orders (`src/services/orderGate.ts:1429-1447`) and the server re-reads it
  (`src/routes/api/orders/+server.ts:198`).

How Bitget answers a `posSide` on a one-way account is not observed (BUG-0597).
Behind BUG-1117, no Bitget place-order reaches the venue today.

## Cause

No Bitget read of the account's position mode, and an unknown mode defaults
instead of refusing.

## Money consequence

On a one-way account with no position to learn from, the order carries a field
for the wrong mode. A rejection costs the entry. A close in that shape has no
`reduceOnly`: if the venue ignored `posSide` and the order were larger than the
position, the excess would open the opposite side. Neither behaviour is
observed.

## Fix

Refuse when the mode is unknown, or read it from a verified source first.

## Acceptance criteria

- [ ] A test shows an order built with `posSide` while the mode is unknown, and
      fails without the fix
- [ ] An unknown mode is never treated as hedge
- [ ] The venue's answer on a one-way account is observed or stays listed as
      unverified
- [ ] 👤 Human review before merge

## Out of scope

Switching the position mode (UTA has no endpoint for it).

## Links

- FEAT-1112, BUG-0597, BUG-1117
