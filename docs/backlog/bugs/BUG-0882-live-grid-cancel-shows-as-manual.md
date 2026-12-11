---
id: BUG-0882
title: A live grid's cancel is recorded as a manual one
type: bug
status: done
priority: P3
milestone: none
editions: [community, pro, private]
area: execution
data_class: A
adr: ADR-0031
depends_on: []
---

# BUG-0882 — A live grid's cancel is recorded as a manual one

## Symptom

An order a live grid cancels itself shows up in the order audit without the
grid, as if the trader had cancelled it.

## Evidence

**Derived.** `tradeService.cancelOrder(symbol, orderId)` takes no bot
attribution, and the live grid's cancel port calls exactly that
(`src/stores/liveGridMount.ts`). The audit entry had no bot field at all, so
placements were recorded without the grid as well.

## Cause

The cancel path has no attribution parameter.

## Fix

The audit entry names the bot: from the intent's attribution, or for a cancel
and the venue stop from `auditBotId`, passed through the grid's ports. Neither
is stamped `origin: "bot"`, so the gate's provenance check cannot refuse a
withdrawal or a stop. The request sent to the venue does not change.

## Acceptance criteria

- [x] A test shows a live grid's cancel audited with the grid's `botId`, and
      fails without the fix
- [x] A cancel by the trader stays recorded as manual

## Out of scope

- The audit's presentation.

## Links

- [`FEAT-0879`](../features/FEAT-0879-live-grid-on-bitunix.md)
