---
id: BUG-1116
title: A rejected Bitget private login does not reach the balance sync
type: bug
status: specced
priority: P2
milestone: none
editions: [community, pro, private]
area: exchange
data_class: none
adr: none
depends_on: []
---

# BUG-1116 — A rejected Bitget private login does not reach the balance sync

## Symptom

When Bitunix rejects the private login, the panel marks the account and the order
gate refuses risk-adding orders at once. When Bitget rejects it, only a toast
appears; panel and gate follow with the next balance read.

## Evidence

**Derived** from the code at `72b559d63`, not observed and not tested:

- `src/routes/+page.svelte:95` passes only `onPrivateLoginRejected` of
  `bitunixWs` to `liveBalanceSync`.
- `liveBalanceSync.svelte.ts:427` returns unless the provider is Bitunix.
- `bitgetWs.ts:639-645` logs, stops the lane and shows the toast; it tells no
  listener.
- The 5 s balance read still reaches the block: `apiKeyRefusal.ts` lists the
  Bitget refusal codes.

## Cause

The rejected-login event exists only as an export of `bitunixWs`, not on the
adapter.

## Money consequence

Until the next read (about 5 s, about 10 s with a read in flight, longer in a
background tab) the figures are unmarked and the gate does not name the key. An
order sent then reaches the venue, which is expected to refuse a rejected key
(inferred).

## Fix

Deliver the rejected login of either venue to `liveBalanceSync`, ignoring one for
a key that is no longer active. The event belongs on the adapter (FEAT-1114); a
second venue-named import in a consumer would widen BUG-1115.

## Acceptance criteria

- [ ] A test shows a rejected Bitget login marking the key rejected without a
      balance read, and fails without the fix
- [ ] A rejection for a replaced key changes nothing
- [ ] Bitunix behaviour is unchanged
- [ ] 👤 Human review (order gate)

## Out of scope

Bitunix's handling. Other private-stream events (FEAT-1110, FEAT-1114).

## Links

- `src/stores/liveBalanceSync.svelte.ts`, `src/services/bitgetWs.ts`
- BUG-1020, FEAT-1107
