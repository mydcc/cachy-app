---
id: BUG-1007
title: Account switch racing a close can resolve the mode against the wrong account
type: bug
status: specced
priority: P2
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: none
depends_on: [BUG-1001]
---

# BUG-1007 — Account switch racing a close can resolve the mode against the wrong account

## Symptom

If the active account/venue/mode changes while a close is being
resolved (including the one-shot fresh mode read from BUG-1001), the
close can be resolved against the new account's mode but the old
account's position — or vice versa. Today this ends in a refusal at
worst; it must never end in a sent order against the wrong account.

## Evidence

**Derived** — PR #5080 review finding H. No incident observed; the
account epoch/provenance checks bound the damage to a refusal, which
is why this is P2 and not a blocker for BUG-1001.

## Cause

Mode resolution and the send are not atomic with respect to account
switches: the epoch can turn over between `resolveClosePositionModeFresh`
(`src/services/trade/closeOrderFields.ts`) and dispatch.

## Fix

Re-validate account epoch + fingerprint + position identity
immediately before dispatch in the close lanes, and refuse if any of
them changed since resolution started.

## Acceptance criteria

- [ ] A test switches the account epoch mid-resolution (mocked fresh
      read resolving after the switch) and asserts nothing is sent
- [ ] The normal same-account close still passes all BUG-1001 tests

## Out of scope

- The general order-gate provenance checks for non-close orders.

## Links

- BUG-1001 — close lanes and fresh-mode refresh
- PR #5080 review finding H
