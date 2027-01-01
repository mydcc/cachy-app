---
id: BUG-1102
title: The connection dot reacts late and a dropped stream can stay down
type: bug
status: done
priority: P2
milestone: none
editions: [community, pro, private]
area: exchange
data_class: none
adr: ADR-0040
depends_on: []
# assignee:            # required while status: in-progress (who is working this)
---

# BUG-1102 — The connection dot reacts late and a dropped stream can stay down

## Symptom

The network drops and the dot above the journal button stays green for about
15 s, on Bitunix and Bitget. After the network returns it turns green long after
the prices have moved again.

## Evidence

*Reported* from use in Brave with the internet switched off.

*Demonstrated* with Playwright on the built app with mocked exchange sockets:
the dot reacted 19.4 s after the browser went offline, and was still red 90 s
after the network had returned while the browser still said offline.

## Cause

Two things, both *demonstrated*:

- Each venue waited for its own watchdog or for missed pongs, 15 to 35 s.
- `destroy()` removed the Bitunix `online`/`offline` listeners and its monitor
  on every provider start, and `connect()` never added them again.

## Fix

ADR-0040: one `StreamSupervisor` per socket, for every venue, judges the stream
by what it delivers. The connection-lost banner is no longer mounted.

Measured afterwards with the same mock: orange after 1.6 s without data, red
after 5.1 s, green 0.1 s to 2.1 s after data is possible again, and no change
when only the browser says offline. Not measured on a real connection loss.

## Acceptance criteria

- [x] The dot leaves green within two seconds without data, on every venue
- [x] A dropped or silent socket is replaced without any action of the trader
- [x] The browser's `offline` event changes nothing while data flows
- [x] In paper mode market data alone decides the dot
- [x] The adapter conformance suite checks the liveness of every venue
- [x] A rejected API key is reported once, on every venue, in paper mode too

## Out of scope

- A single channel that stops on a socket that still answers pings.

## Links

- ADR-0040, BUG-1099, BUG-1100, BUG-0250
