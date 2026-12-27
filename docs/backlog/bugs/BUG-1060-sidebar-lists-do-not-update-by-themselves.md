---
id: BUG-1060
title: "Sidebar lists show old data until the trader switches tabs"
type: bug
status: ready
priority: P1
milestone: none
editions: [community, pro, private]
area: trade-panel
data_class: none
adr: none
depends_on: []
---

# BUG-1060 — Sidebar lists show old data until the trader switches tabs

## Symptom

A TP/SL added, moved or removed on the exchange does not appear in the TP/SL list
of the sidebar. Switching to another tab and back shows it. The trader expects the
sidebar to follow the exchange about once per second, as Bitunix does.

## Evidence

**Demonstrated** (2026-12-27, live Bitunix account, 1.6.0-beta.748): a take-profit
added on Bitunix was in the store after a few seconds and on the chart, but not in
the open TP/SL list 57 s later. A tab switch showed it at once.

## Cause

- `TpSlList.svelte` copies the store into its own list (`orders =
  [...tpSlState.orders]`) only when the tab opens or the view changes.
- The store itself is read again only when it is older than 30 s (`MAX_AGE_MS`)
  and something asks for it.
- Positions are read every 5 s (`POSITIONS_POLL_MS` in `PositionsSidebar.svelte`)
  and only while their tab is open.

## Fix

- The pending list shows the store directly, without a copy.
- Changes come from the private WebSocket channels, which already reach the store.
  A change on the exchange is visible within about a second.
- When the socket is down or silent, the visible tab is read again on a timer. The
  documented limit is 10 requests per second and account for the pending TP/SL
  list, shared with every other read of that list.
- A list that could not be refreshed says so instead of looking current.

First check, on a live account, which changes the socket really reports for the
visible lists. That decides how much the timer has to cover.

## Money consequence

The trader acts on a stop that has moved or is gone.

## Acceptance criteria

- [ ] A change in the store appears in the open TP/SL list without a click; a test fails without the fix
- [ ] Verified live: a TP/SL added, moved and removed on Bitunix shows up within about a second
- [ ] The same holds for open positions and open orders in their tabs
- [ ] With the socket down, the visible tab still updates, within the request limit
- [ ] No request runs for a tab that is not visible
- [ ] Data that could not be refreshed is marked as old

## Out of scope

The history tabs. The empty TP/SL history is
[BUG-1017](BUG-1017-tpsl-history-tab-empty.md).
