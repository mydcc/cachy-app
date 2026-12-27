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
adr: ADR-0037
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
- `PositionsSidebar.svelte` reads positions and open orders every 5 s
  (`POSITIONS_POLL_MS`), whichever tab is open. The TP/SL list is not part of that.

## Fix

- The pending TP/SL list shows the store directly, without a copy. The private
  WebSocket channels already write to the store.
- While the TP/SL tab is visible, its list is read on a timer unless a `tpsl` message
  arrived within the last second, whatever else the socket carries: one read at a time,
  at most one per second, slower after a rate-limit answer. All reads of that list together stay below the documented 10 requests per
  second and account, also with several symbols (one list read is one request per
  symbol). All reads of the pending list, whoever asks, share one budget of at most 9
  requests per second and are spread out, never sent in one burst.
- The existing 5 s read of positions and open orders stays as it is.
- A list that could not be refreshed says so and names the time of its data.

This item covers what the sidebar shows. One owner for the account data, and the rule
for how old data may be for an order, stay with
[FEAT-0967](../features/FEAT-0967-account-sync-bitunix-shadow-mode.md) and ADR-0037.
The timer moves there when that owner exists.

First step, on a live account: record which changes the socket really reports for
TP/SL. It decides how much the timer has to cover, not whether it is needed.

## Money consequence

The trader acts on a stop that has moved or is gone.

## Acceptance criteria

- [ ] A change in the store appears in the open TP/SL list without a click; a test fails without the fix
- [ ] With the socket down, a change on the exchange appears in the open TP/SL list within 2 s (test with fake timers)
- [ ] With a connected socket that sends no `tpsl` message, the change appears all the same
- [ ] Never two reads of the list at once, and a rate-limit answer slows the timer down
- [ ] With 15 symbols and fake timers, at most 9 TP/SL requests run in any 1 s
- [ ] No TP/SL request runs while another sidebar tab is open or the page is hidden
- [ ] The 5 s read of positions and open orders is unchanged
- [ ] After a failed read the list says "Not updated" with the time of its data, in German and English, announced as a status
- [ ] Paper mode sends no request and shows its own plans at once
- [ ] Verified live: a TP/SL added, moved and removed on Bitunix shows up within 2 s

## Out of scope

The history tabs. The empty TP/SL history is
[BUG-1017](BUG-1017-tpsl-history-tab-empty.md).
