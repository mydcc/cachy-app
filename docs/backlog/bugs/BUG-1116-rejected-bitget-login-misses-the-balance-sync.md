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
gate refuses manual risk-adding orders at once. When Bitget rejects it, only a
toast appears; panel and gate follow with the next balance read.

## Evidence

**Derived** from the code at `72b559d63`, not observed and not tested:

- `src/routes/+page.svelte:95` passes only `onPrivateLoginRejected` of
  `bitunixWs` to `liveBalanceSync`.
- `liveBalanceSync.svelte.ts:427` returns unless the provider is Bitunix.
- `bitgetWs.ts:639-645` logs, stops the lane and shows the toast; it tells no
  listener.
- The 5 s balance read still reaches the block: `apiKeyRefusal.ts` lists the
  Bitget refusal codes.
- Bot and grid orders are exempt from this block on both venues
  (`orderGate.ts:2006`).

## Cause

The rejected-login listener exists only as an export of `bitunixWs`.

## Money consequence

Until the next read (about 5 s, about 10 s with a read in flight, longer in a
background tab) the figures are unmarked and the gate does not name the key.
Manual open and add orders are refused anyway once the last good balance read is
10 s old (`confirmedBasis`). An order sent before that reaches the venue, which
is expected to refuse a rejected key (inferred).

## Fix

Both WebSocket services already call `noticeRejectedLogin`
(`services/exchange/loginRejectedNotice.ts`). Let consumers subscribe there, with
venue and key, ahead of its once-per-key filter, and drop the Bitunix-only check
in `liveBalanceSync`. This needs no ADR; FEAT-1114 may later move the event into
the adapter port.

## Acceptance criteria

- [ ] A test shows a rejected Bitget login marking the key rejected without a
      balance read, and fails without the fix
- [ ] Every rejection reaches the listener, not only the first per key
- [ ] A rejection for a replaced key changes nothing
- [ ] A rejection from the login alone is lifted by a successful account read
- [ ] Bitunix behaviour is unchanged
- [ ] 👤 Human review (order gate)

## Out of scope

Changing what a rejected key blocks, including bot and grid orders. Other
private-stream events (FEAT-1110, FEAT-1114).

## Links

- `src/stores/liveBalanceSync.svelte.ts`, `src/services/bitgetWs.ts`
- BUG-1020, FEAT-1107
