---
id: BUG-1019
title: "Bitget private stream subscribes on the v2 socket although the account is UTA"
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

# BUG-1019 — Bitget private stream subscribes on the v2 socket although the account is UTA

## Symptom

Order, position and account updates from Bitget may never arrive.

## Evidence

**Derived**, not observed: `src/services/bitgetWs.ts` connects to `/v2/ws/private` and subscribes in the Classic format; Bitget documents `/v3/ws/private` with a `topic` format for UTA accounts. Login on v2 succeeds, which proves nothing about pushes.

## Fix

Observe the subscribe replies on a live UTA account first. Migrate to v3 only if v2 refuses or stays silent.

## Acceptance criteria

- [ ] The subscribe replies on v2 are recorded here
- [ ] If v2 does not deliver: a test pins the v3 subscribe format and a live push is observed

## Out of scope

The public socket.
