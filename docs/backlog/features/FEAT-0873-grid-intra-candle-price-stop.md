---
id: FEAT-0873
title: Fire a grid's price stop on the mark price, not at the candle close
type: feature
status: done
priority: P1
milestone: none
editions: [community, pro, private]
area: alerts
data_class: none
adr: ADR-0027
depends_on: [BUG-0875]
assignee: opencode
branch: feat/grid-mark-price-stop
---

# FEAT-0873 — Fire a grid's price stop on the mark price, not at the candle close

## Problem

A grid's stop is read once per close of its evaluation timeframe. A 1h grid
whose price falls 5 % through its stop inside the hour exits at the close, with
a loss beyond the worst case the editor showed.

## Proposal

ADR-0027 point 16: classify each stop as a pure price threshold (relative-range
stop, top-level price-vs-constant compare/cross) or not; check the former on
every settled mark price via the grid price listener of BUG-0875; keep the rest
on the close.

## Acceptance criteria

- [x] A long grid with a 38000 price stop stops on a mark tick at 37990 inside the candle.
- [x] An indicator stop still fires only on the close.
- [x] A group condition containing a price compare stays on the close.
- [x] The stop fires once; a second tick does not start a second stop.
- [x] The stop reason names the price stop.

## Out of scope

Live stop orders at the exchange.

## Open questions

None.

## Links

ADR-0027 point 16, `extractStopOutPrice` in `src/lib/calculators/gridEditorPreview.ts`
