---
id: BUG-1020
title: "A revoked API key leaves stale account data on screen with no notice"
type: bug
status: done
priority: P1
milestone: none
editions: [community, pro, private]
area: exchange
data_class: none
adr: ADR-0037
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

**Demonstrated** (2026-12-27, an invented key against the live venues). Bitunix
answers a private read with `10003 Token invalid`, and the private login with
`result: false`, `Token invalid`. Bitget answers `40037 Apikey does not exist`.
That a revoked key gets the same answer as an unknown one is inferred.

**Demonstrated** (test). After a successful load, a rejected balance read leaves
balance and positions on screen without a word.

**Derived** from the code:

- `PositionsSidebar.svelte` `fetchAccount` runs on `mount`, `keys` and `sync`.
  An error line (`AccountSummary`) can only appear if one
  of these reads fails.
- `bitunixWs.ts`: an explicit private login rejection only calls
  `logger.error` and `cleanup("private")`. Nothing reaches the UI.
- Whether the venue closes an authenticated socket on revocation is unknown.

## Cause

`liveBalanceSync` reads the account every five seconds and saw the rejection. It
only set its own status to `stale`, which the panel does not show. A rejected
private login was only logged.

## Money consequence

The trader sizes a trade by a balance and positions that are no longer true, and
relies on stops and closes Cachy can no longer send.

## Fix

- `liveBalanceSync` keeps why the account no longer backs the figures. `rejected`: the
  venue answered with a code that concerns the key (unknown, wrong secret or passphrase,
  missing permission, IP not allowed), or it rejected the private login. `unconfirmed`:
  a read failed and none succeeded within ten seconds, or none yet with this key. Rate
  limits and outages do not blame the key.
- An answer to an old key is dropped, and a refusal does not overrule a newer read.
- The panel shows a notice with the account's name above the balance and marks the
  figures of the account card (a PnL of zero excepted) and the lists of positions, orders
  and stops as not current. The last known figures stay. The panel's own error line is hidden meanwhile.
- With a rejected key the order gate refuses a manual live order that adds risk and names
  the key as the reason, at once rather than after ten seconds. Closing, reducing and
  cancelling are not checked for it.
- After a rejected login the account is read at once. If the venue accepts the key there,
  the notice goes. If it answers with a code that does not concern the key, the account
  counts as unconfirmed: a login can also fail for another reason, such as the clock.
- The first successful read removes notice and block and has positions and orders read
  again. A new key is not called rejected, but counts as unconfirmed until that read.
- The account card in the settings shows a rejection and its end as well. It does not
  follow `unconfirmed`.

## Acceptance criteria

- [x] A test reproduces a rejected key after a successful load and fails without the fix
- [x] The panel names the rejected key and marks balances and positions as stale
- [x] A rejected private login raises the same notice
- [x] With a rejected key, an order that increases risk is refused with that reason
- [x] Closes and cancels are not blocked by Cachy
- [x] A new, accepted key removes the notice and the block after a successful read
- [x] New texts exist in German and English

## Out of scope

- Automatic key rotation; Bitget's private stream (BUG-1019).
- Orders of bots and live grids are not held back, the same exemption the balance check
  has (ADR-0037 rule 5). They go out and the venue rejects them.
- A refusal seen only by the side panel's own read or the settings check reaches notice
  and gate with the next poll: usually within five seconds, about ten if a poll is still
  waiting for its answer. Until then the venue rejects the order.
- Changing an order whose old price is unknown counts as adding risk, as before, and is
  refused while the key is rejected. It can still be cancelled.
- Deleting all keys of a rejected account leaves the `unconfirmed` notice until the
  account, venue or mode changes. It cannot be told apart from a new key being typed.
- After a rejected login the private stream stays down until the next reconnect or key
  change, as before. The regular reads go on.
