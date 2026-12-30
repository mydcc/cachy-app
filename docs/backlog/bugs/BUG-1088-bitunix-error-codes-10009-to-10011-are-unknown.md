---
id: BUG-1088
title: Bitunix error codes 10009 to 10011 reach the trader as a generic message
type: bug
status: specced
priority: P3
milestone: none
editions: [community, pro, private]
area: exchange
data_class: none
adr: none
depends_on: []
---

# BUG-1088 — Bitunix error codes 10009 to 10011 reach the trader as a generic message

## Symptom

An order refused with 10009 (another order operation is in progress), 10010
(nonce too long) or 10011 (timestamp outside 60 seconds) shows a generic error,
so the trader cannot tell that a retry or a clock check would help.

## Evidence

**Derived.** The vendor error code page lists 79 codes,
`docs/bitunix-api/09_error_codes.md` 76; the locale keys end at 10008. Nobody has
seen one of the three in Cachy.

## Cause

The codes were added after the mirror was crawled.

## Fix

Add the three codes to the mirror and to `en.json`, `de.json` and `schema.d.ts`,
following the existing codes. Do not add an automatic retry for order writes.

## Acceptance criteria

- [ ] A test maps each of the three codes to its own message and fails without the fix
- [ ] German and English texts exist
- [ ] The mirror lists the three codes

## Out of scope

Retry behaviour.

## Links

- <https://www.bitunix.com/api-docs/futures/ErrorCode/error_code.html>
