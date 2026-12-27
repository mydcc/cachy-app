---
id: BUG-0978
title: Saving a reduce-only bot in the inspector drops the reduce-only flag
type: bug
status: done
assignee: opencode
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

## Fix

Decided 2026-12-25: carry the flag over in `saveBotEdit`
(`src/services/alertEngine/editBot.ts`), the one writer of an edited bot.
It builds `action: { ...current.action, order }` and so replaces the stored
order wholesale; the new order takes `reduce_only` from
`current.action.order` when that is set. The form stays without the field.

Why there and not in `orderOf`: the flag is not a property of the form, and
`saveBotEdit` is where the stored order is already in hand. No new UI string.

Money consequence of the chosen option: the saved bot stays reduce-only, so
the runtime still refuses it (`reduce-only-unsupported`) — exposure is
unchanged by a save. A stop typed against a reduce-only bot makes the core
refuse the save (`validate_stop`) with the field named; nothing is written.

Refused alternatives: refusing the save with a message (new DE/EN strings, and
a bot that can no longer be edited at all); an editable flag in the form (a new
surface, contradicts Out of scope).

## Acceptance criteria

- [x] A test in the `saveBotEdit` suite saves a stored reduce-only bot with an unchanged form and finds `reduce_only: true` on the stored order; it fails without the fix
- [x] The same save with a stop typed is refused by the core and the stored bot is unchanged
- [x] A bot stored without `reduce_only` is saved without it (no flag appears)
- [x] A reduce-only bot saved while armed and exposed (derived version) keeps the flag on the derived document too

## Done

On branch `fix/bug-0978-editbot-reduce-only`.

## Out of scope

- Running reduce-only orders (`botOrders.ts` keeps refusing them).
- Adding a `reduce_only` control to the trade form or the inspector.
