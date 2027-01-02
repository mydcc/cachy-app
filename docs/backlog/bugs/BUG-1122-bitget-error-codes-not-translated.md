---
id: BUG-1122
title: A refused Bitget order is explained only as an unknown API error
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

# BUG-1122 — A refused Bitget order is explained only as an unknown API error

## Symptom

When Bitget refuses a request with a numeric code, the trader sees "An unknown
API error occurred." followed by the venue's raw message. Bitunix codes get a
translated reason.

## Evidence

**Derived:** `src/services/trade/tradeErrors.ts:115` sets a
`bitunixErrors.<code>` message key only when the venue label is `Bitunix`.

## Cause

No Bitget code table.

## Money consequence

No direct loss. The trader has less to act on when an order, possibly a
protective one, is refused.

## Fix

Translate the Bitget codes the order path can receive, in `de` and `en`; keep
the generic text for the rest.

## Acceptance criteria

- [ ] A test with a Bitget code fails without the fix
- [ ] Translated codes are taken from `docs/bitget-api/08_error_codes.md`
- [ ] 👤 Human review before merge

## Out of scope

Bitunix messages.

## Links

- FEAT-1112
