---
id: BUG-1048
title: "A synced open position has entry price 0, and a documented short is stored as long"
type: bug
status: specced
priority: P1
milestone: none
editions: [community, pro, private]
area: journal
data_class: A
adr: none
depends_on: []
---

# BUG-1048 — A synced open position has entry price 0, and a documented short is stored as long

## Symptom

With a venue record as documented, the journal entry of an open short shows
entry price 0 and direction long. A closed short is stored as long too.

## Evidence

**Demonstrated in a test** (2026-12-26) with records shaped like
`docs/bitunix-api/05_position.md`; **not seen live**:

- The pending record names the entry price `avgOpenPrice`. `syncService` reads
  only `entryPrice` and stores 0.
- The document gives `side` as `LONG` / `SHORT`. `syncService` stores a short only
  if `side` contains "sell". The same file reads "short" correctly elsewhere
  (`directionOf`, MAE/MFE).

**Against the second point:** the live trade of
[BUG-1045](BUG-1045-synced-position-loses-stop-loss-and-shows-wrong-rr.md)
showed a positive R on a falling price, which needs an entry stored as short. The
real spelling of `side` is therefore open.

## Money consequence

A wrong direction inverts R and the long/short statistics. The net result is not
affected.

## Fix

Read `avgOpenPrice`, and use one direction function for the whole file. An
unknown side is refused or shown as unknown, never stored as long.

## Acceptance criteria

- [ ] The real field names and `side` values of both endpoints are recorded here (names and spelling only)
- [ ] A test with `SHORT` and with `SELL` stores a short in both branches and fails without the fix
- [ ] An open position carries its entry price
- [ ] An unknown side is not stored as long
- [ ] The handling of entries already stored with a wrong direction is decided

## Out of scope

Amounts ([BUG-1014](BUG-1014-synced-bitunix-trades-subtract-fees-twice.md)).
