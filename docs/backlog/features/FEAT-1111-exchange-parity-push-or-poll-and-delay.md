---
id: FEAT-1111
title: Record per venue how account values reach the trader and how late
type: feature
status: ready
priority: P1
milestone: none
editions: [community, pro, private]
area: exchange
data_class: none
adr: none
depends_on: []
parent: FEAT-1107
---

# FEAT-1111 — Record per venue how account values reach the trader and how late

## Problem

A trader cannot rely on positions, orders, fills, balance and TP/SL levels being
equally current on both venues. Which value is pushed, which is polled and what
happens without the side panel is not written down.

## Proposal

Write `docs/exchange-parity/latency.md`: for position, order, fill, balance and
TP/SL, per venue, the source (push or poll), the worst-case delay until the
trader sees a change, and what keeps it running. State each for the conditions
the code distinguishes: activity panel on, activity panel off
(`effectiveShowSidebarActivity`), background tab, private stream down or login
rejected.

Starting points at `72b559d63`, not yet analysed:

- Positions and orders: push, plus a 5 s poll by the `PositionsSidebar` instance
  that matches the breakpoint, not in a hidden tab. A read younger than 8 s
  (`READ_TIMEOUT_MS`) drops the next tick.
- `accountState.requestSync()` does nothing unless that instance has registered
  the callback (`account.svelte.ts`).
- Balance: Bitunix also pushes it, Bitget is poll only. `liveBalanceSync` polls
  every 5 s with complete keys, skips a tick while a read is younger than 8 s,
  and drops the sizing basis 10 s after the last good read.
- TP/SL has its own path (`tpsl.svelte.ts`): Bitunix push, a 30 s REST cache,
  and a poll of 1 s doubling to 16 s while the list is shown. Bitget declares
  no TP/SL (`supports.tpSl`).
- Fills and history are not part of the 5 s poll; an order-close callback of the
  sidebar re-reads them while the history tab is active.
- Bitget exports no private-stream gap listener, and no Bitget push has been
  observed live (BUG-1109). Reconnect timing is in `streamSupervisor.ts`.

## Acceptance criteria

- [ ] The table covers the five values on both venues in the four conditions
- [ ] No push delay is stated for Bitget before a push has been observed live
- [ ] Each delay names the code that bounds it; a value with no bound says so
- [ ] Delays derived from code are marked as such, measured ones name the
      measurement
- [ ] Every divergence has its own backlog item stating the money consequence,
      or links the item that already covers it (FEAT-0967, FEAT-0968)

## Out of scope

Changing any poll interval or subscription. The port matrix (FEAT-1110). Paper
mode, which reads the simulator.

## Open questions

None blocking.

## Links

- `src/components/shared/PositionsSidebar.svelte`, `TpSlList.svelte`
- `src/stores/tpsl.svelte.ts`, `src/services/exchange/streamSupervisor.ts`
- `src/stores/account.svelte.ts`, `src/stores/liveBalanceSync.svelte.ts`
- FEAT-1107, FEAT-0967, FEAT-0968, BUG-1109, BUG-1116
- `docs/adr/0015-account-state-is-read-under-a-ticket-and-never-paired-across-time.md`
