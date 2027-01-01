---
id: BUG-1087
title: Bitunix kline requests still send startTime, which the venue no longer supports
type: bug
status: done
priority: P2
milestone: none
editions: [community, pro, private]
area: exchange
data_class: C
adr: none
depends_on: []
---

# BUG-1087 — Bitunix kline requests still send startTime, which the venue no longer supports

## Symptom

A kline request bounded by a start time gets the latest candles up to `endTime`
and `limit`, not the window that was asked for.

## Evidence

**Derived**, plus an observation without credentials. The vendor change log entry
2026-10-27 removes `startTime` from `GET /api/v1/futures/market/kline`: the query
is `endTime` plus `limit`, counting backward, and the candle opening at
`endTime` is excluded. An unauthenticated request on 2026-12-30 answered the
same with and without `startTime`.

Cachy still sends it: `src/utils/server/venues/bitunix.ts` (kline params),
`src/services/api/marketData.ts` and `src/routes/api/klines/+server.ts` pass it
through.

## Cause

The code follows the earlier documentation.

## Fix

Stop sending `startTime` to Bitunix and find every caller that relies on it.
Paging that walks `endTime` backward stays. Align `endTime` to a candle open time
where the caller knows the interval. Note the vendor entries 2026-10-08 (`time`
is the open time, only closed candles are returned) and check the readers
against it.

## Acceptance criteria

- [x] A test shows a start-bounded request returning candles outside its window, and fails without the fix
- [x] No request to Bitunix carries `startTime`
- [x] Callers that need a lower bound filter or page for it
- [x] `docs/bitunix-api/04_market.md` and `10_change_log.md` carry the October entries

**Done 2026-12-30.** `startTime` is no longer sent. `fetchBitunixKlines` stops
its page walk at the bound and filters the result. `endTime` is not aligned:
observed, the venue takes a time inside a candle as "candles opening before it",
and no caller passes a time in the future. A device clock ahead by more than one
interval would get fewer candles. `limit` still caps a window: a start
further back than `limit` candles reach gets the newest `limit` candles. No
caller asks for that today.

## Out of scope

Bitget kline requests.

## Links

- <https://www.bitunix.com/api-docs/futures/log/change_log.html>
