---
id: BUG-1109
title: "Verify the Bitget private v3 stream on a live UTA account"
type: bug
status: specced
priority: P2
milestone: none
editions: [community, pro, private]
area: exchange
data_class: none
adr: none
depends_on: [BUG-1019]
---

# BUG-1109 — Verify the Bitget private v3 stream on a live UTA account

## Symptom

Unknown: the private stream was migrated to the documented V3 format
(BUG-1019) without a live account to observe it on.

## Evidence

**Derived** from the vendor documentation only (Order, Position and Account
channel pages under `docs/uta/websocket/private/`); the login success code
was verified live earlier (`docs/bitget-api/14_uta_v3.md`). No subscribe
reply or push has been recorded yet. Split from BUG-1019 by user decision
(2027-01-02): the migration lands first, this verification is quality
assurance once an account exists.

## Fix

With a funded UTA account configured in the app: record the subscribe
replies for the `order` and `position` topics and one live push per topic
here. If a reply or a field differs from the documented shape, fix the
mapping in `src/services/bitgetWs.ts` and pin it with a test.

## Acceptance criteria

- [ ] The subscribe replies on V3 are recorded here
- [ ] One live push per topic (`order`, `position`) is observed and recorded here
- [ ] Any mismatch found is fixed and pinned by a test

## Out of scope

Wiring the `account` topic — it needs the same live observation first and
its own item afterwards.
