---
id: FEAT-0998
title: Write money figures in the app's number format outside the alert desk
type: feature
status: done
priority: P3
milestone: none
editions: [community, pro, private]
area: ui
data_class: none
adr: ADR-0021
depends_on: [FEAT-0991]
---

# FEAT-0998 — Write money figures in the app's number format outside the alert desk

Follow-up to the review of FEAT-0991 (finding on `formatDecimalFixed`).

Shipped in four slices (PRs #5065, #5077, #5078 and this one for slice 4).

> Number format superseded by ADR-0039 (BUG-1073): numbers are `65,000.50` in every language.

## Problem

FEAT-0991 introduced `formatDecimalFixed` (`src/lib/i18n/formatDecimal.ts`):
digits from `Decimal`, separators from `Intl`, so a German UI writes
`1.234,50` and an English one `1,234.50`. It is used in five Svelte files, all
on the alert desk. Elsewhere the same figures still come out of `toFixed(…)`:
the German journal shows `1234.50` next to German prose. About 130 `toFixed`
calls remain in `src/components`, and not all of them are money:

| Kind | Examples | Rule |
|---|---|---|
| Money, ratio or percentage the trader reads | journal statistics, bot cards, risk limits | write in the app's format |
| Machine text | SVG `points`, CSS lengths, `data-*`, API payloads | stay `toFixed`, a comma would break them |
| Settings sliders and technical readouts | `VisualsBackground` (36), `PerformanceMonitor`, `EngineDebugPanel` | not money, out of scope |

Several of these are `Decimal#toFixed`, which is exact but not localized; the
rest call `Number#toFixed` on display values, which ADR-0021 allows.

## Proposal

Move figures slice by slice, a component at a time, so each PR is one
reviewable surface and the tests that assert its text change with it:

1. **Journal figures** (this PR): `JournalBotCards` (money, percent,
   R multiple) and `JournalStatistics` (P/L, win rate, profit factor, average
   R, max drawdown)
2. Journal table, trade detail drawer, take-profit rows, risk limits
3. Market dashboard modal and the rest of the shared panels

Not changed in any slice: machine text (SVG coordinates, `data-*`, payloads),
durations, anything that is parsed back, settings sliders.

Behaviour that changes with slice 1: the decimal comma in German, thousands
grouping in both languages (`1,234.50`), and no sign on a figure that rounds to
zero (`-0.00` and `+0` become `0.00` and `0`). The digits of the bot cards do
not change; in `JournalStatistics` an exact `.xx5` tie can round one digit up
(`1.005` → `1.01`, where `toFixed` printed `1.00`): `Decimal(number)` plus
half-up is the app-wide display convention, and the tie is pinned by test.

## Money consequence

Display only; no calculation, order or stored value changes. Wrong separators
are the risk: a figure read with the wrong decimal mark is off by a factor of
1000. The formatter never hands a money figure to `Number` or `Intl`'s own
formatting, and the tests pin both locales.

## Acceptance criteria

- [x] Slice 1: the journal bot cards and the journal statistics write their
      figures through `formatDecimalFixed` in the app's language
- [x] German and English output asserted, grouping included
- [x] SVG sparkline points and durations unchanged
- [x] Slice 2: journal table, trade detail drawer, take-profit rows and risk
      limits write their figures in the app's language. The journal figures
      come from `formatDynamicDecimal`, so `formatDecimalDynamic` keeps its
      digits and only swaps the separators; a `-0` loses its sign, as in slice
      1. Integer efficiency percentages are unchanged (no separator to
      localize). Branch: `refactor/localize-money-figures-slice2`.
- [x] Slice 3: market dashboard modal (funding, 24 h volume, quotes, 24 h
      change; formatters in `src/lib/i18n/marketFigures.ts`), symbol picker,
      calendar heatmap, partial-close readout, TP/SL price readouts, visual
      bar R/R and the journal delete dialog. RSI, scores and breadth
      percentages are indicator readouts, not money, and stay as they are.
      Branch: `refactor/localize-money-figures-slice3`.
- [x] Slice 4: `PositionsList` and `AccountTooltip`. Each mixed `toFixed` with
      about fifteen `formatDynamicDecimal` figures; a half-localized panel
      reads worse than an unlocalized one, so they moved together, through
      `formatDecimalDynamic`. Branch: `refactor/localize-money-figures-slice4`.

## Out of scope

- Machine text, durations, settings sliders and performance readouts
- Parsing a formatted figure back into a number

## Open questions

- Is thousands grouping wanted in the journal's compact stat tiles? It is on in
  this slice for consistency with the desk; say so if the tiles should stay
  ungrouped.

## Links

- [FEAT-0991](FEAT-0991-alert-composer-and-desk-wording.md)
- `docs/adr/0021-decimal-money-boundary-display-stays-f64.md`
- `src/lib/i18n/formatDecimal.ts`
