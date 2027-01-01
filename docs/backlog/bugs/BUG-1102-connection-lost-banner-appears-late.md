---
id: BUG-1102
title: The connection-lost banner appears seconds after the browser goes offline
type: bug
status: specced
priority: P2
milestone: none
editions: [community, pro, private]
area: ui
data_class: none
adr: none
depends_on: []
# assignee:            # required while status: in-progress (who is working this)
---

# BUG-1102 — The connection-lost banner appears seconds after the browser goes offline

## Symptom

The trader goes offline and for some seconds nothing says that market data has
stopped.

## Evidence

*Demonstrated* with Playwright on the built app, on a machine without access to
an exchange, with `context.setOffline(true)` five seconds after load:

- banner after 3.3 s and 3.8 s
- with the exchange sockets mocked, so that they stayed open while offline:
  after 10.8 s and 15.8 s, although the page received the `offline` event

Not measured on a real connection loss.

## Cause

Unknown. `BitunixWebSocketService.handleOffline`
(`src/services/bitunixWs.ts:283`) sets `connectionStatus` to `disconnected` at
once, and a monitor does the same every 5 s. Either the handler does not run for
the live instance, or something sets the status again afterwards. Neither was
checked.

## Fix

Find out which it is before changing anything.

## Acceptance criteria

- [ ] A test reproduces the delay and fails without the fix
- [ ] The banner is up within one second of the `offline` event
- [ ] Reconnecting still hides it

## Out of scope

Detecting a dead connection while the browser believes it is online.

## Links

- BUG-1099, BUG-0250
