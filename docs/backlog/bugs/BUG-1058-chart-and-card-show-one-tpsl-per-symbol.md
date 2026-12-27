---
id: BUG-1058
title: "Chart and position card show only one take-profit and one stop per symbol"
type: bug
status: ready
priority: P1
milestone: none
editions: [community, pro, private]
area: chart
data_class: none
adr: none
depends_on: []
---

# BUG-1058 — Chart and position card show only one take-profit and one stop per symbol

## Symptom

A position can have several take-profits and stops: one plan for the whole
position and any number of partial ones. The chart draws one take-profit line and
one stop line; the position card names one of each. When a second plan is added,
the line jumps to it and the first one disappears.

With two stops the chart can show the one further away and hide the one that
fires first.

## Evidence

**Demonstrated** (2026-12-27, live Bitunix account, 1.6.0-beta.748):

- A position take-profit was drawn. After a partial take-profit was added on
  Bitunix, only the partial one was drawn, also after a reload. The store held
  both.
- A partial stop was drawn. After a position stop further away was added, only
  that one was drawn, although the partial stop would fire first.
- The position card named the same single pair.

## Cause

`plansFor` in `src/stores/tpsl.svelte.ts` keeps the first plan of each kind, in
the order the venue lists them. The chart (`CandleChartView.svelte`, price line
effect) and the card read it, and `priceLineManager` takes at most one
take-profit and one stop.

[BUG-0524](BUG-0524-hedge-plans-need-position-scoping.md) already gave the store a way
to read all plans (`ordersFor`), and left the card on one pair. This item changes that.

## Fix

- The chart draws every resting position take-profit and stop plan of the symbol.
  Bracket levels of pending orders stay as today and read-only. Each line can
  be dragged by itself, and the drag addresses the plan it belongs to
  ([BUG-0385](BUG-0385-tpsl-drag-coexisting-plan-and-bracket-misattribution.md)).
- The card names the level that fires first and says in words how many more there are.
  Each level is compared only with the price of its own trigger type (mark or last).
  The stop closest to its price fires first, and so does the closest take-profit. A level already past its
  trigger comes first. If a level's trigger type or price is unknown, the card makes no
  such claim for that kind.
- On a hedge account the lines of both sides are drawn and named Long or Short. A card
  shows only the levels of its own position.
- Two levels at the same price share a place in the chart. Both are named. A drag there
  sends nothing, because it cannot tell which one is meant; each is changed in the
  TP/SL tab.
- The TP/SL tab lists every level as text, which is the way for keyboard and screen
  reader.
- Paper positions behave the same.

## Money consequence

The trader relies on a stop that is not the one that fires first, or believes a
take-profit is gone and places another one.

## Acceptance criteria

- [ ] Two take-profits and two stops on one position are drawn as four lines; a test fails without the fix
- [ ] Dragging one line changes only the plan it belongs to
- [ ] A removed plan loses its line, the others stay
- [ ] The card names the stop and the take-profit that fire first, for a long and for a short; a test fails without the fix
- [ ] With last and mark apart, the card names the first level by each one's own trigger price; a test fails without the fix
- [ ] The card says how many more levels exist, in German and English
- [ ] On a hedge account both sides are drawn and named, and a card shows no level of the other side
- [ ] Two levels at the same price are both named, a drag there sends nothing, and both can be changed in the tab
- [ ] The existing tests for dragging coexisting plans stay green
- [ ] Paper mode shows the same

## Out of scope

The amount in the label ([BUG-1059](BUG-1059-chart-tpsl-amount-uses-the-whole-position.md));
telling a position plan from a partial one ([BUG-1040](BUG-1040-tpsl-set-on-bitunix-cannot-be-moved-in-cachy.md)).
