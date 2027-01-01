---
id: FEAT-1103
title: Count WebSocket connection attempts across all tabs of a venue
type: feature
status: specced
priority: P3
milestone: none
editions: [community, pro, private]
area: exchange
data_class: none
adr: ADR-0040
depends_on: []
---

# FEAT-1103 — Count WebSocket connection attempts across all tabs of a venue

## Problem

Each socket and each open tab limits its own reconnects, so the venue's limit
per IP address is enforced nowhere. Derived from the code, not measured: one tab
stays at about 200 attempts in 5 minutes, two or more can exceed Bitget's
300 while the venue keeps refusing connections. A blocked address would also
stop trading. Attempts made without a network never reach the venue.

## Proposal

A counter of recent attempt times per venue in `localStorage`, shared by all
tabs. A socket that would exceed the budget waits. It is an approximate guard:
two tabs may read and write at the same moment.

In the same item, check Bitunix's message limit of 5 per second per connection,
pings included. Public subscriptions are spaced by 300 ms; login, private
subscriptions and pings are not checked. Counted from the code, not measured:
the public socket sends 5 frames in the first second after reconnecting,
because the first ping bypasses the spacing. Bitget replays its subscriptions
as one frame each without spacing; whether Bitget limits that is unknown.

## Acceptance criteria

- [ ] Bitget's and Bitunix's current limits are read from the official pages and
      linked here
- [ ] Several tabs together stay under the venue's connection budget
- [ ] A single tab behaves as before
- [ ] A missing or unreadable counter never stops reconnecting
- [ ] A test shows that no Bitunix socket sends more than 5 messages per second
      while reconnecting and resubscribing
- [ ] Bitget's resubscription stays within its documented message limit
- [ ] ADR-0040 names the shared budget

## Out of scope

One tab holding the sockets for all others. It needs its own ADR.

## Open questions

- The budget's value below the venue's limit, and what Bitunix's connection
  limit is (none found in a web search).

## Links

[ADR-0040](../../adr/0040-a-connection-is-what-the-stream-delivers.md),
`src/services/exchange/streamSupervisor.ts`
