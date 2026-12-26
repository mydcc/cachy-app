---
id: BUG-1036
title: "Cachy's open orders are stale or empty until the Orders tab is opened"
type: bug
status: specced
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

Refresh the open orders on mount, when the keys are ready, on sync, when the page
becomes visible again, with the regular position check, and after a grid stop,
whatever sidebar tab is open. The grid's stop itself has to request that read once
its cancels are answered. A REST answer that is older than a
WebSocket cancel must not bring the order back; positions have such a check,
orders do not. The check compares the orders known when the read started with
those known when it ends, and reads again if they differ; the time stamp of a
push does not say when the event happened.

Comes after BUG-1035: more order reads alone would make more grid lines vanish.

## Money consequence

The trader sees an order that does not exist and may act on it, or learns to
distrust a display that could also be right.

## Acceptance criteria

- [ ] A test that stops a grid without the Orders tab open fails without the fix
- [ ] Count and chart lines drop as soon as the venue confirms the cancels
- [ ] A late REST answer does not restore a cancelled or filled order
- [ ] After a reload on any tab, count and chart lines match the venue
- [ ] The same after the page was hidden and becomes visible again

## Out of scope

Venue latency that Cachy cannot influence.
