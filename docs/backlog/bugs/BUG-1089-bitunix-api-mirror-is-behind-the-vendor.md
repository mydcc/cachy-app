---
id: BUG-1089
title: The Bitunix API mirror is behind the vendor on rate limits, nonce width, funding and kline parameters
type: bug
status: done
priority: P3
milestone: none
editions: [community, pro, private]
area: exchange
data_class: none
adr: none
depends_on: []
---

# BUG-1089 — The Bitunix API mirror is behind the vendor on rate limits, nonce width, funding and kline parameters

## Symptom

Whoever builds against `docs/bitunix-api/` builds against outdated statements.

## Evidence

**Derived** from a page-by-page comparison on 2026-12-30; re-check each point
before editing.

- Write paths: the vendor documents twice the mirror's rate limits (place and
  modify 20, cancel orders 10, TP/SL writes 20). The mirror is the stricter one.
- Nonce: the vendor says 64 bits, the mirror 32. The code sends 32 hex characters.
- Funding rate history: the vendor parameter is `startTime`, the mirror insists
  on `starTime`.
- `04_market.md`: the kline table still lists `startTime`.
- `10_change_log.md`: the note that the changelog has exactly one entry is stale.

## Cause

The mirror is a crawl; vendor pages changed afterwards, not all of them with a
change log entry.

## Fix

Re-crawl the affected pages and update the mirror. No code change.

## Acceptance criteria

- [x] Each point above is confirmed against the vendor page or struck
- [x] The mirror matches, and the stale notes are removed

**Done 2026-12-30.** Every point confirmed against the vendor pages; rate
limits were compared endpoint by endpoint. The kline table and the change log
note ship with BUG-1087.

## Out of scope

Code changes: BUG-1087 (klines) and BUG-1088 (error codes).

## Links

- <https://www.bitunix.com/api-docs/futures/log/change_log.html>
