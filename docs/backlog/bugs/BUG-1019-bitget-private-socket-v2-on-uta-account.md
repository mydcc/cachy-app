---
id: BUG-1019
title: "Bitget private v3 stream is built but not yet verified on a live UTA account"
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

# BUG-1019 — Bitget private v3 stream is built but not yet verified on a live UTA account

## Symptom

Order and position updates from Bitget may never arrive: the private socket
spoke the Classic V2 format although the account is UTA.

## Evidence

**Derived**, not observed: `src/services/bitgetWs.ts` connected to
`/v2/ws/private` and subscribed in the Classic format; login on V2 succeeded,
which proves nothing about pushes (`docs/bitget-api/14_uta_v3.md:36-38`).
Bitget documents `/v3/ws/private` with a `topic` format for UTA accounts
(Order, Position and Account channel pages under `docs/uta/websocket/private/`).

Sequence reversed by user decision (2027-01-02): no Bitget account exists yet,
so observing V2 first would block the migration on an account nobody has a
reason to create. The documented V3 format is implemented first; the live
verification follows once an account is set up — which is now worth doing.

## Fix

Private socket on `wss://ws.bitget.com/v3/ws/private`, subscribing
`{instType: "UTA", topic: "order"}` and `{instType: "UTA", topic: "position"}`.
Pushes are read from the documented V3 fields (`symbol`, `posSide`, `size`,
`avgPrice`, `unrealisedPnl`, `positionStatus: "ended"` closes the row; orders
of categories other than `usdt-futures` are ignored). V2 spellings remain
accepted as fallbacks for frames still in flight across a reconnect.

## Acceptance criteria

- [x] Tests pin the V3 endpoint, the subscribe format and the push mapping
- [ ] The subscribe replies on V3 are recorded here (live UTA account)
- [ ] One live push per topic (`order`, `position`) is observed and recorded here

## Out of scope

The public socket. Wiring the `account` topic (its payload needs the same
live observation first).
