---
id: BUG-1105
title: A second Bitget connect during the handshake discards the login credentials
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

# BUG-1105 — A second Bitget connect during the handshake discards the login credentials

## Symptom

The private Bitget socket opens without sending a login. Account updates stay
away until the supervisor replaces the socket.

## Evidence

**Derived.** `connect()` in `src/services/bitgetWs.ts` sets `pendingKeys = null`
before returning early for a socket that is still connecting. `onopen` sends the
login only when `pendingKeys` is set. The same order of statements is on
`develop` before ADR-0040. No production caller that triggers the second call
during a handshake has been identified.

## Cause

The credentials are cleared for an attempt that does not open a socket.

## Fix

Keep the credentials of the socket that is still connecting. Do not extend how
long the secret is held beyond the login frame.

## Acceptance criteria

- [ ] A test reproduces the defect and fails without the fix
- [ ] A second `connect()` during the handshake still ends in one login
- [ ] The secret is cleared once the login frame is sent or the socket is torn down

## Out of scope

Bitunix, which captures the credentials per socket.

## Links

Found in the review of PR #5318.
