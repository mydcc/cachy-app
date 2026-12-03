---
id: BUG-0858
title: Bitget terminal order pushes never leave the open-orders book
type: bug
status: done
priority: P1
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: none
depends_on: []
assignee: opencode
branch: fix/bitget-terminal-status-case
shipped: unreleased
---

# BUG-0858 — Bitget terminal order pushes never leave the open-orders book

## Symptom

On a Bitget account, an order that the venue reports as filled or canceled
stays visible in the open-orders list. The trade panel keeps showing it as
working, and the close callback that reacts to a terminal order never fires.

## Evidence

**Derived.** Two pieces of code disagree about the case of the status string:

- `src/services/bitgetWs.ts:1251-1263` maps the WS payload with
  `orderStatus: order.status` — a verbatim pass-through, no case transform.
- `docs/bitget-api/07_websocket_private.md` documents the `orders` channel's
  `status` values as `live`, `partially_filled`, `filled`, `canceled` —
  lowercase.
- `src/stores/account.svelte.ts:443` tests
  `["FILLED", "CANCELED", "PART_FILLED_CANCELED"].includes(data.orderStatus)` —
  uppercase.

A Bitget terminal push therefore misses the splice branch: an existing order
is rewritten with `status: "filled"` and stays in `openOrders`, and an unseen
terminal order is *inserted* into `openOrders`.

The property test around this path only feeds the three uppercase strings, so
the suite stays green.

## Cause

The store defines one canonical status vocabulary (Bitunix's uppercase
strings) and the Bitget adapter does not translate into it. Normalizing in the
adapter is the boundary's job; the store should not have to accept two
vocabularies.

## Fix

Normalize in `normalizeOrderData`: uppercase the status and map
`canceled`/`cancelled` to the canonical `CANCELED`, `partially_filled` to
`PART_FILLED`. Leave the store's accepted set unchanged — widening it would
paper over the missing translation and leave the next venue free to invent a
third casing.

The regression is pinned in `src/services/bitgetWs.private.test.ts`, which
drives the real private-socket handler into the account store. The first plan
was a Bitget-shaped case in `src/services/omsService.model.test.ts`, but the
OMS never had the defect: `mappers.ts` uppercases the status before its own
lookup. The store did, so the test sits on the store path.

## Acceptance criteria

- [x] A test feeds a lowercase `filled` / `canceled` push through
      `normalizeOrderData` and asserts the order leaves `openOrders` and
      `orderCloseCallback` fires.
- [x] The test fails without the adapter change.
- [x] `partially_filled` maps to a non-terminal status and stays in the book.
- [x] Bitunix's uppercase path is unchanged.

## Links

- [`src/services/bitgetWs.ts`](../../../src/services/bitgetWs.ts)
- [`src/stores/account.svelte.ts`](../../../src/stores/account.svelte.ts)
- [`docs/bitget-api/07_websocket_private.md`](../../bitget-api/07_websocket_private.md)
- [FEAT-0855](../features/FEAT-0855-order-placement-attach-protection-model.md) — the
  formal model whose I6 claim surfaced this.
