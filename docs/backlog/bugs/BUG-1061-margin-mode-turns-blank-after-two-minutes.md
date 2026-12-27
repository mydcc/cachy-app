---
id: BUG-1061
title: "The margin mode turns into a dash after two minutes"
type: bug
status: ready
priority: P2
milestone: none
editions: [community, pro, private]
area: trade-panel
data_class: none
adr: none
depends_on: []
---

# BUG-1061 — The margin mode turns into a dash after two minutes

## Symptom

The chip next to the leverage shows for example "Isolated • One-way". About two
minutes later it shows "— • One-way" although nothing changed on the account.
Clicking it or changing the symbol brings the value back for two minutes.

## Evidence

**Demonstrated** (2026-12-27, live Bitunix account, 1.6.0-beta.748): the margin
half went blank 121 s after it was read, in one-way and in hedge mode.

## Cause

The chip blanks the older half when the two are more than 120 s apart
(`MODE_PAIR_MAX_SKEW_MS` in `ExchangeAccountControls.svelte`,
[BUG-0409](BUG-0409-mode-chip-stale-after-change.md)). The position mode is
renewed all the time by the socket. The margin mode is read only on a symbol
change, on focus or on a click. So the gap always reaches the limit.

## Fix

Read the margin mode again before the gap reaches the limit, while the chip is
visible. The limit stays: it prevents a pair that never existed together. If that
read fails, the dash is correct.

## Money consequence

None directly: an order reads the mode again before it is sent. The trader cannot
see which margin mode applies.

## Acceptance criteria

- [ ] With a working connection the chip still shows both modes after five minutes; a test fails without the fix
- [ ] When the read fails, the outdated half turns blank as before
- [ ] No read runs while the page is hidden or without API access

## Out of scope

The age limit an order applies to leverage and margin mode.
