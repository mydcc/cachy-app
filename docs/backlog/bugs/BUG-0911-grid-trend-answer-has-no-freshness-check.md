---
id: BUG-0911
title: A grid lays entries on a trend filter answer of any age
type: bug
status: done
assignee: claude
priority: P2
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: ADR-0029
depends_on: []
---

# BUG-0911 — A grid lays entries on a trend filter answer of any age

## Symptom

After candles went unread (app closed, no account active, venue book unreadable), a grid whose trend filter last passed lays opening orders until the next evaluated candle, although the filter may have turned meanwhile. On a 1d grid that window is up to a day.

## Evidence

*Derived.* Openings are allowed while `lastTrendFilter !== false` (`src/services/alertEngine/gridRuntime.ts`), and the record keeps no candle for that answer. `onGridCandleClose` returns early while the book is unreadable, so the old answer stays. BUG-0910 covers only the switch to another account, and only for a candle read with a readable book.

## Cause

The stored answer carries no age.

## Fix

Store the candle the answer was read from and allow openings only while it is the latest closed one. This holds back entries after a restart until the filter is read again, so decide first whether to read it at once on start.

## Acceptance criteria

- [x] A test reproduces the defect and fails without the fix
- [x] The test passes with the fix
- [x] A grid without a trend filter is unaffected

## Out of scope

Exits, counter-orders and stop-out.

Branch: `fix/grid-trend-answer-age`.

## As built

- The stored answer names its candle (`trendAnchorMs`). Openings need the answer of the last closed candle; an older one is read again at once.
- Unreadable (no candle yet, indicator not warm, feed missing): nothing opens, retried on a price tick, at most every 10 s.
- A feed outage still drops the filter (ADR-0029), at the next candle close rather than at the immediate read.
- An `open_on_start` run whose filter is unreadable at the start does not open through the price later (ADR-0027: only the start does).
- Every candle series must reach its last closed candle, or the filter counts as unread.

## Links

- BUG-0910
- ADR-0029
