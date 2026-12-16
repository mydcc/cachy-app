---
id: BUG-0978
title: Saving a reduce-only bot in the inspector drops the reduce-only flag
type: bug
status: idea
priority: P2
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: none
depends_on: []
---

# BUG-0978 — Saving a reduce-only bot drops the flag

## Problem

`orderOf` (`src/components/alerts/bots/botTradeForm.ts`) builds the order from
the trade form, which has no `reduce_only` field. A click on a bot's name opens
it in the inspector, whatever its order says. Saving a stored reduce-only bot
therefore writes an order without the flag. The runtime refuses a reduce-only
order (`botOrders.ts`), so the saved bot can open positions where it could not
before.

No surface writes `reduce_only`; such a bot comes from imported or hand-edited
data. Found by reading the code; not reproduced.

## Money consequence

Paper account only: the inspector edits `simulate` bots.

## Acceptance criteria

- [ ] Saving a reduce-only bot keeps the flag or is refused with a reason

## Out of scope

Running reduce-only orders.
