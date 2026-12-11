---
id: BUG-0899
title: A grid places orders below the venue's minimum notional or quantity
type: bug
status: done
priority: P1
milestone: none
editions: [community, pro, private]
area: exchange
data_class: none
adr: ADR-0027
depends_on: []
---

# BUG-0899 — A grid places orders below the venue's minimum notional or quantity

## Problem

Levels whose quantity or notional is under the venue's minimum are rejected at placement. The grid runs with holes in its ladder and the trader is not told.

## Proposal

Check minNotional and minQty per level at start and refuse a start where any level falls short; show the figure at the field.

## Money consequence

Money: a missing take-profit or opening leg on a live position.

## Acceptance criteria

- [x] A test reproduces the problem and fails without the fix
- [x] The test passes with the fix

## Out of scope

Everything not named in the proposal.

## Open questions

None yet. Found in the reconciliation of the grid implementation against `docs/RAG/Technische Architektur von Futures-Grid-Bots.md`.

## State

Minimum quantity: done, shipped in v1.6.0-beta.627 (#4830). A live start is refused with `grid-below-min-quantity` when any level is under the venue's `minTradeVolume`, the minimum Bitunix publishes (in base coin). Test: `gridRuntime.live.test.ts`.

Unknown minimum: a live start or arming is refused with `min-quantity-unknown` when the symbol's metadata states no positive `minTradeVolume`. A triggered start refused for it closes the run with `start_refused`.

Minimum notional: no venue data to check. Bitunix's `market/trading_pairs` row carries no minimum order value (`docs/bitunix-api/04_market.md`, `BitunixTradingPairSchema` in `src/types/apiSchemas.ts`), and a search of the Bitunix docs finds none. Bitget's V2 contracts do carry `minTradeUSDT` (`docs/bitget-api/03_market.md`), but live grids run on Bitunix only, so it cannot reach the grid's start check. If Bitunix ever publishes one, it belongs in `GridSymbolSteps` next to `minQuantity`.

Not built from the proposal:

- The refusal does not show the minimum figure at the field.
- A running, resumed or reconciled grid is not stopped for an unknown minimum; its levels are checked only while one is known.
- A cached symbol row without a minimum is not fetched again until the app is reloaded.
