---
id: FEAT-1077
title: The journal writes perpetual contracts with .P
type: feature
status: done
priority: P2
milestone: none
editions: [community, pro, private]
area: ui
data_class: A
adr: none
depends_on: []
---

# FEAT-1077 — The journal writes perpetual contracts with .P

## Goal

In the journal a USDT or USDC contract reads `BTCUSDT.P`; everywhere else the
app keeps the shorter `BTCUSDT`. Decided by the owner.

## Design

`journalSymbol` formats at display time. Stored symbols, sync matching, the data
repair and the CSV export are unchanged. Statistics, grouping and the symbol
filter treat every spelling of a contract as one, and the search finds both.

## Acceptance criteria

- [x] Journal table, detail drawer, delete confirmation, statistics and filter show `.P`
- [x] The stored symbol is unchanged
- [x] A symbol such as `toString` or `__proto__` from an imported file does not break the statistics
- [x] The CSV import skips a symbol longer than 64 characters
- [x] A symbol without a USDT or USDC quote is shown as stored

## Out of scope

A stored market type (perpetual or spot), which would replace the assumption that
every journal contract is a perpetual once spot trades exist.
