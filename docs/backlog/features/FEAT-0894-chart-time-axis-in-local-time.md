---
id: FEAT-0894
title: Show the chart time axis and crosshair in local time
type: feature
status: done
priority: P3
milestone: none
editions: [community, pro, private]
area: ui
data_class: none
adr: none
depends_on: []
size: S
---

# FEAT-0894 — Show the chart time axis and crosshair in local time

## Problem

The chart labels its time axis and crosshair in UTC; the order list and the
journal show local time. A trader at UTC+1 reads 18:40 in the order list and
17:40 on the chart for the same moment. The "Show Seconds" chart setting is a
no-op in practice (the smallest timeframe is 1m) and TradingView has no such
option.

## Proposal

- Tick marks and crosshair label render in the browser's local time zone.
- Candle data stays UTC; only the labels change.
- Remove the "Show Seconds" setting, its store field, persistence entry, reset
  and locale strings. A stored value from an older version is ignored.

## Acceptance criteria

- [x] Intraday tick marks and the crosshair label use local time.
- [x] Day, month and year tick marks are unchanged.
- [x] No "Show Seconds" setting remains; an old stored value does not break
      loading settings.

## Out of scope

- A user-selectable time zone.
- Time zones in other views (they already use local time).

## Open questions

None.

## Links

- `src/utils/chartDisplay.ts` — axis formatters
- `src/components/shared/windows/CandleChartView.svelte` — wiring
