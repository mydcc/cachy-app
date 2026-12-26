---
id: BUG-1020
title: "A revoked API key leaves stale account data on screen with no notice"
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

# BUG-1020 — A revoked API key leaves stale account data on screen with no notice

## Symptom

The trader rotates the Bitunix key at the venue. Cachy keeps showing the last
balances and positions and says nothing. After the new key is pasted in, the
data updates at once. Until then the trader can size a trade against stale
figures without knowing it.

## Evidence

**Demonstrated** (live, 2026-12-25, `1.6.0-beta.731`, trader observation). The
trader reports that Cachy does notice the revoked key but then stops without
telling the user; where it noticed is not recorded.

**Derived** from the code, not yet reproduced:

- `PositionsSidebar.svelte` `fetchAccount` runs on `mount`, `keys`, `sync` and
  on becoming visible. An error line (`AccountSummary`) can only appear if one
  of these reads fails.
- `bitunixWs.ts`: an explicit private login rejection only calls
  `logger.error` and `cleanup("private")`. Nothing reaches the UI.
- Whether the venue closes an authenticated socket on revocation is unknown.

## Cause

Not settled. Candidates: no read happens after the revocation, or a failed
read or login is only logged.

## Money consequence

The trader sizes a trade by a balance and positions that are no longer true, and
relies on stops and closes Cachy can no longer send.

## Fix

Find which path saw the rejection. A rejected key (REST or private socket)
must mark the account as rejected, show it where the balances are, and mark
the figures as stale. In that state orders that increase risk are refused
(ADR-0037 rule 2). Closing and cancelling may still be tried; the venue answers.
The notice names the account, never the key itself.

## Acceptance criteria

- [ ] A test reproduces a rejected key after a successful load and fails without the fix
- [ ] The panel names the rejected key and marks balances and positions as stale
- [ ] A rejected private login raises the same notice
- [ ] With a rejected key, an order that increases risk is refused with that reason
- [ ] Closes and cancels are not blocked by Cachy
- [ ] A new, accepted key removes the notice and the block after a successful read
- [ ] New texts exist in German and English

## Out of scope

Automatic key rotation; Bitget's private stream (BUG-1019).
