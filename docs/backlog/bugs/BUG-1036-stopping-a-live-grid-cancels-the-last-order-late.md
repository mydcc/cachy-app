---
id: BUG-1036
title: "Cachy's open orders are stale or empty until the Orders tab is opened"
type: bug
status: done
priority: P1
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: ADR-0027
depends_on: [BUG-1035]
---

# BUG-1036 — Cachy's open orders are stale or empty until the Orders tab is opened

## Symptom

After "Stop" on a live SOLUSDT grid, one sell order stayed in the sidebar count
("Orders (1)") and as a chart line (61.86) for more than 30 seconds, while the
grid read finished. Bitunix listed no open order. Switching to the Orders tab
removed it at once (trader report and screenshot, 2026-12-25, Bitunix).

An earlier report the same day, "third order cancelled more than ten seconds
late", may be the same effect; that is **inferred**. Another stop that day
removed all three at once.

## Evidence

**Demonstrated:** the screenshot shows the order in Cachy on a finished grid.
The empty venue list is the trader's report. **Inferred:** Cachy's open-order
list is stale after the cancel and is only re-read when the Orders tab opens.
Related: [BUG-1035](BUG-1035-live-grid-is-not-drawn-on-the-chart.md).

Second case, same day: after a page reload with the Positions tab open, Cachy
read "Orders (0)" and drew no order line while the close order at 60.48 rested
on Bitunix. Opening the Orders tab showed it at once (trader screenshots).

**Demonstrated in code** (`PositionsSidebar.svelte`): the refresh on sync and the
fetch after the keys change call `fetchPendingOrders()` only when the Orders tab
is active; positions are fetched always. Becoming visible again reads only
account and positions. **Inferred:** after a reload the keys
are not ready at mount, so no order read runs until the tab is opened.

The trader's requirement: orders, chart lines and counts are current and correct
at all times, whatever tab is open.

Also reported once: the browser notification of a cancelled order arrived about
an hour late. Which order it named was not captured, so this is unverified.

## Fix

- The panel reads the open orders when it loads or the keys change, with every sync,
  with the five-second position check, when the page comes back to the front and when
  the panel is shown again, whatever tab is open.
- A grid's stop needs no request of its own: `tradeService` asks for a sync after every
  order it sends, each cancel included. Only the panel skipped the orders then.
- One read at a time, with a pause of 250 ms after it, so that a burst of cancels leaves
  the venue's request limit to the grid. A read asked for meanwhile runs after the pause.
- An answer that comes late does not undo a push (BUG-1035). An order a push ended stays
  out for ten more seconds, because the venue's list or an older push can still name it.
- A check in the background that fails keeps the list. So does an answer without a list.
- On Bitunix every page of the list is read, not only the first 100 orders. Each page
  repeats ten orders of the one before. If it repeats none, orders ended in between and
  one may be missing, so the list is read again, at most three times. The live grid reads
  its book the same way.

## Money consequence

The trader sees an order that does not exist and may act on it, or learns to
distrust a display that could also be right.

## Acceptance criteria

- [x] A test that stops a grid without the Orders tab open fails without the fix. Two tests
  cover it: a stop asks for a sync after its last cancel, and a sync on the Positions tab
  reads the orders; the second fails without the fix.
- [x] Count and chart lines drop as soon as the venue confirms the cancels
- [x] A late REST answer does not restore a cancelled or filled order
- [x] After a reload on any tab, count and chart lines match the venue
- [x] The same after the page was hidden and becomes visible again

## Out of scope

- Venue latency that Cachy cannot influence.
- With the side panel switched off, only pushes update the chart's order lines after the
  first read, and that read takes the newest 100 orders.
- A venue list that names an ended order for more than ten seconds shows it again until
  the list is right.
- An order the venue wrongly reports as ended stays hidden for ten seconds.
- An order placed while a list of 100 or more orders is being read can be missing from
  that read. Its push or the next read brings it.
- The late browser notification of a cancelled order.
