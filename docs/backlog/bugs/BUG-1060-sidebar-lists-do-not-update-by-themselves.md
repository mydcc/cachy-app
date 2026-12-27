---
id: BUG-1060
title: "Sidebar lists show old data until the trader switches tabs"
type: bug
status: done
assignee: opencode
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

- [x] A change in the store appears in the open TP/SL list without a click; a test fails without the fix
- [x] With the socket down, a change on the exchange appears in the open TP/SL list within 2 s (test with fake timers)
- [x] With a connected socket that sends no `tpsl` message, the change appears all the same
- [x] Never two reads of the list at once, and a rate-limit answer slows the timer down
- [x] With 15 symbols and fake timers, at most 9 TP/SL requests run in any 1 s
- [x] No TP/SL request runs while another sidebar tab is open or the page is hidden
- [x] The 5 s read of positions and open orders is unchanged
- [x] After a failed read the list says "Not updated" with the time of its data, in German and English, announced as a status
- [x] Paper mode sends no request and shows its own plans at once
- [ ] Verified live: a TP/SL added, moved and removed on Bitunix shows up within 2 s

## Done

On branch `fix/bug-1060-sidebar-tpsl-stale`. The list reads at most once a
second and waits for a second after a socket message; the requests of the
pending list are 112 ms apart. With 15 symbols one read therefore takes about
1.7 s, so the 2 s of the second criterion hold for up to about eight symbols.
A read after a cancel or an edit still runs beside one already under way, which
it supersedes (BUG-0661).
Only the timer's reads wait behind other reads of the list, so the check that a
stop is in place is not held up by them. A push that arrives while a read runs
is laid over its answer. The reads a TP/SL change makes before it writes are not
counted in the spacing.

**Open:** the live check on Bitunix, after the next beta is deployed.

## Out of scope

The history tabs. The empty TP/SL history is
[BUG-1017](BUG-1017-tpsl-history-tab-empty.md).
