---
id: BUG-1104
title: Account data from a venue socket is booked without a confirmed login
type: bug
status: done
priority: P2
milestone: none
editions: [community, pro, private]
area: exchange
data_class: none
adr: ADR-0040
depends_on: []
---

# BUG-1104 — Account data from a venue socket is booked without a confirmed login

## Symptom

An order or position frame is written to the account store even when the socket
it arrived on has not confirmed its login. The login state only decides whether
the connection is shown as live.

## Evidence

**Derived** for Bitget: the `orders` and `positions` branches of
`handleMessage` in `src/services/bitgetWs.ts` check neither `isAuthenticated`
nor `isPrivateSocket`. The same code is on `develop` before ADR-0040.

**Demonstrated** for both venues: the conformance case "books account data only
from the logged-in private socket" failed before the fix for order and position
frames. Bitunix balance and TP/SL frames are pinned by the "books a … frame only
after the login" cases in `bitunixWs_private_login.test.ts`.

Nobody has observed a venue sending such a frame.

## Cause

Frames are routed by channel name only.

## Fix

Drop account frames unless they arrive on the authenticated private socket.
A dropped frame is logged once per connection. Both venues subscribe the account
channels only after the login answer and then read the whole account again, since
what happened without a socket is unknown.

## Acceptance criteria

- [x] A test reproduces the defect per affected venue and fails without the fix
- [x] Account frames before the login answer, or on the market socket, are not booked
- [x] Account frames after a confirmed login are booked as before
- [x] The read that follows a login does not undo positions or a balance pushed
      while it was under way

## Out of scope

Values already in the store when a later login is rejected.

## Links

Found in the review of PR #5318.
