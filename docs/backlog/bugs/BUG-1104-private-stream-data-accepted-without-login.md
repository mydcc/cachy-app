---
id: BUG-1104
title: Account data from a venue socket is booked without a confirmed login
type: bug
status: specced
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

For Bitunix a reviewer reported the same for `dispatchMessage` in
`src/services/bitunixWs.ts`; this has not been checked.

Nobody has observed a venue sending such a frame.

## Cause

Frames are routed by channel name only.

## Fix

Drop account frames unless they arrive on the authenticated private socket.
Confirm the Bitunix path first.

## Acceptance criteria

- [ ] A test reproduces the defect per affected venue and fails without the fix
- [ ] Account frames before the login answer, or on the market socket, are not booked
- [ ] Account frames after a confirmed login are booked as before

## Out of scope

Values already in the store when a later login is rejected.

## Links

Found in the review of PR #5318.
