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
trader sees a change, and what keeps it running. State each for: side panel
visible, side panel not mounted or hidden, background tab.

Starting points at `72b559d63`, not yet analysed:

- `PositionsSidebar.svelte` polls every 5 s, only as the visible instance, not
  in a hidden tab and not in paper mode.
- `accountState.requestSync()` does nothing unless `PositionsSidebar` has
  registered the callback (`account.svelte.ts`).
- `liveBalanceSync.svelte.ts` polls the balance every 5 s on both venues.
- `bitgetWs.ts` announces no private-stream gap.

## Acceptance criteria

- [ ] The table covers the five values on both venues in the three conditions
- [ ] Each delay names the code that bounds it; a value with no bound says so
- [ ] Delays derived from code are marked as such, measured ones name the
      measurement
- [ ] Every divergence has its own backlog item stating the money consequence,
      or links the item that already covers it (FEAT-0967, FEAT-0968)

## Out of scope

Changing any poll interval or subscription. The port matrix (FEAT-1110).

## Open questions

None blocking.

## Links

- `src/components/shared/PositionsSidebar.svelte`
- `src/stores/account.svelte.ts`, `src/stores/liveBalanceSync.svelte.ts`
- FEAT-1107, FEAT-0967, FEAT-0968, BUG-1109
- `docs/adr/0015-account-state-is-read-under-a-ticket-and-never-paired-across-time.md`
