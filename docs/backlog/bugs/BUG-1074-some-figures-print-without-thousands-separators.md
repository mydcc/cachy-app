---
id: BUG-1074
title: "Some figures print without thousands separators"
type: bug
status: done
priority: P3
milestone: none
editions: [community, pro, private]
area: ui
data_class: none
adr: ADR-0039
depends_on: []
---

# BUG-1074 — Some figures print without thousands separators

## Symptom

`65000.5` instead of `65,000.50`: surfaces that print the result of
`formatDynamicDecimal` directly (order entry, account summary, margin modal,
order and position lists, take-profit results), `.toFixed()` prices in the grid
and paper-trading settings, and German plural counts from 1000 up.

## Fix

Group at the display site. Leave `formatDynamicDecimal` and the calculator's
result strings ungrouped, because other code may parse them.

## Acceptance criteria

- [x] Displayed figures and counts from 1000 up carry comma thousands.
- [x] No value that is parsed, copied into an input or sent to a venue changes.

Done (PR 5241): the listed figures, and the trade, import and journal counts.
Done in the follow-up: the counters that can pass 1000 (bot and alert firings,
guard repeats, grid cycles, funding settlements, unread and shown rows, audit
entries, refused attempts, articles and pairs), and the backtest panel's candle
counts, indices, trail shifts and stop or liquidation prices. Plural texts receive the grouped
figure as `{shown}`, because `#` follows the app language.
Also grouped: figures in order-gate refusals and calculator messages, the
TP/SL windows and chart toast, the margin and volume hints at order entry and
partial close, the close-all notional, grid ranges, budgets and venue stops,
calculation lag toasts and the alert filter badges.

## Out of scope

- Input field contents.
