# ADR-0040: A connection is what the stream delivers, judged the same way for every venue

- **Status:** Proposed
- **Date:** 2027-01-01
- **Deciders:** maintainer

## Context

The connection dot is the trader's sign that prices, positions and orders can be
trusted. It reacted many seconds late, and after a provider start it could stay
blind: `destroy()` removed the Bitunix `online`/`offline` listeners and its
monitor, and `connect()` never added them again. Each venue had its own copy of
ping, watchdog, backoff and browser listeners, so a repair in one did not reach
the other.

The browser's `online` flag stays true when a router loses its uplink or a venue
stops sending, which is most outages.

Silence can only be told apart from a pause by how long it lasts. Measured on
the live public feeds with one busy and one thin symbol, the longest gap was
0.37 s on Bitunix and 0.26 s on Bitget.

## Decision

One class, `StreamSupervisor` (`src/services/exchange/streamSupervisor.ts`),
keeps every venue socket open and says whether it is alive. A venue supplies
whether the socket is wanted, its ping, how to drop and how to open it, and
reports `opened`, `frame` and `lost`. The numbers live in `STREAM_TIMING`.

- **Evidence.** Only frames from the socket count. The browser's `offline` event
  is not read; `online` only brings the next attempt forward.
- **Market socket.** Quiet after 1.5 s without a frame, replaced after 3 s with
  an unanswered ping, dead after 5 s.
- **Private socket.** It says nothing while nothing happens, so it is pinged
  once a second while silent: quiet after 3 s, replaced after 4 s, dead after
  5 s.
- **New socket.** A socket that has not delivered yet is replaced after 6 s,
  so that a high latency link can connect.
- **Reconnect.** Automatic and without an end: at once, then every second,
  after 30 failures every 5 s, each spread by ±20 %. An attempt that hangs is
  abandoned after 10 s. A venue that closes fresh connections five times is left
  alone for 30 s.
- **One opener.** While a venue's supervisor runs, a new subscription opens no
  socket of its own; it goes out on the scheduled one.
- **Display.** The dot is green while market data flows, orange when it pauses
  or when only the private stream is missing, red when it is gone. In paper
  mode market data alone decides it. There is no button. `OfflineBanner` is no
  longer mounted; the component stays.
- **Rejected key.** A venue that refuses the private login is not retried by the
  supervisor, and a message says so once per key, in paper mode too. The next
  explicit connect (provider or account switch, return to a tab hidden for more
  than 15 s) tries the key again.

This replaces the reconnect budget and the 60 s probe of BUG-0725 and BUG-0788.
The jitter of BUG-0789 stays.

## Consequences

### What this enables

The dot reacts within two seconds, and a dead socket is replaced without the
trader doing anything. A new venue gets the same behaviour by using the class,
and the adapter conformance suite checks that it does.

### What this costs

- A silent socket is pinged up to once a second.
- A feed that pauses for more than 1.5 s turns the dot orange although nothing
  is broken.
- An answered ping counts as life. A single channel that stops on a socket that
  still answers leaves the dot green; only the age of the value on screen shows
  it ("Stale quote").
- The private stream can be gone for up to 3 s before the dot changes.
- In paper mode the dot says nothing about the private stream.
- A connection that fails before it opens does not count towards the 30 s pause,
  so that a lost network is retried quickly. A private socket counts as
  delivering only after its login is confirmed. A venue refusing the handshake is
  tried every 5 s.
- Against a venue that is down for long, each socket keeps trying every 5 s.

### What is now forbidden

- A venue service with its own watchdog, reconnect timer or reconnect budget.
- Reading `navigator.onLine` or the `offline` event to decide that a stream is
  up or down.
- A control the trader has to press to get a dropped stream back.
- A status that says connected before a frame arrived on the current socket.
- A new venue without a conformance harness entry that exposes its public
  socket.

## Alternatives considered

- **Trust the browser events.** Fast when the cable is pulled, silent in most
  real outages.
- **Repair the Bitunix listeners only.** Leaves two copies that drift apart.
- **No time limit, react to close events only.** A half-open socket closes after
  minutes or never.
- **Retry every second without end.** Bitget limits connection attempts per
  address (300 in 5 minutes) and Bitunix can block an address that is
  disconnected repeatedly.
