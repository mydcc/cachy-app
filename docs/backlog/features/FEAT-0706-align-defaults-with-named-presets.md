---
id: FEAT-0706
title: Align shipped defaults with their named presets
type: feature
status: done
priority: P2
milestone: none
editions: [community, pro, private]
area: ui
data_class: A
adr: none
depends_on: []
size: S
estimate: 3
---

# FEAT-0706 — Align shipped defaults with their named presets

## Problem

Two preset systems write the same market-analysis settings with different
numbers, and the first boot lands in a state that neither of them calls
"balanced". A second, smaller instance of the same class sits in the technicals
block.

**Market analysis.**

1. `marketMode` (`set marketMode` → `SettingsManager.applyMarketMode`,
   `src/stores/settings.svelte.ts:933` / `:1374`): `performance` = interval 0 s,
   news off, market activity off, top 4; `balanced` = **300 s**, news on,
   activity on, top 4; `pro` = **60 s**, news on, activity on, all favourites.
2. The Calculation panel (`presets` in
   `src/components/settings/CalculationSettings.svelte`): `light` = 300 s,
   cache 10, news off, top 4, pause on, timeframes `1h,4h`; `balanced` =
   **60 s**, cache 20, news on, top 4, pause on, timeframes `15m,1h,4h`;
   `pro` = 10 s, cache 50, news on, all favourites, pause off, timeframes
   `5m,15m,1h,4h`.

`defaultSettings` (`src/stores/settings/settingsTypes.ts`) ships 60 s, cache 20,
news on, pause on, top 4, timeframes `["1h","4h"]` — i.e. the Calculation
panel's "balanced" profile except for the timeframes (which are the `light`
profile's). But `setupFirstStart()` (`src/services/app.ts`) assigns
`settingsState.marketMode = "balanced"` on the first start; that assignment runs
the setter and `applyMarketMode` overwrites the interval with 300 s.

Observed consequence on a genuinely fresh profile (no storage): the first real
boot runs a 5-minute background analysis while the Calculation panel's own
detection (`interval === 60 && !analyzeAll && cache === 20`) reports
**"Custom"** — 300 s with cache 20 matches no preset row. The shipped 60 s value
is effectively never visible in a normal first run.

**Correction found during implementation:** the consequence above does not
occur. The `marketMode` setter only runs `applyMarketMode` when the value
changes, and `defaultSettings.marketMode` already is `"balanced"`, so
`setupFirstStart()`'s assignment is a no-op on a fresh profile and the panel
did report "Balanced". The divergence was still real — `applyMarketMode`'s
numbers matched neither definition, and the shipped defaults matched the
panel's `balanced` except for the timeframes — so the unification stands;
only the first-boot symptom was wrong. A guard test now pins the no-op.

**Technicals.** `technicalsUpdateMode` ships as `"balanced"`, but
`defaultSettings.technicalsCacheSize` is **20**, while
`TECHNICALS_UPDATE_PRESETS.balanced.cacheSize` is **15** (20 is the `fast`
value). Cache TTL (60 s) and history limit (750) do match balanced — so the
block advertises a profile it only partly holds. `TECHNICALS_UPDATE_PRESETS`
itself is already the good pattern the market-analysis profiles should follow:
one table, one set of consumers.

From the user's side: a "balanced" label can mean different numbers depending on
which control was touched, and touching one control silently changes what
another panel reports.

## Proposal

One preset definition, one consumer each — and shipped defaults equal to the
named preset:

1. Move the full market-analysis profile definition (interval, pause-on-blur,
   analyse-all, cache size, news analysis, analysis timeframes) into one shared
   module (e.g. `src/lib/marketAnalysisPresets.ts`), typed and exported as the
   single source of truth.
2. `CalculationSettings.svelte` reads that table instead of its local literal.
3. `applyMarketMode` maps onto the same table: `performance → light`,
   `balanced → balanced`, `pro → pro`; `custom` stays a no-op. `showMarketActivity`
   remains a market-mode display toggle set alongside the profile (see open
   questions).
4. `defaultSettings` equals the `balanced` profile (see open question on
   timeframes).
5. `setupFirstStart()`'s `marketMode = "balanced"` assignment becomes
   idempotent: it must not change any shipped default. A guard test pins this.
6. Apply the same rule to the technicals block: `defaultSettings` must equal
   `TECHNICALS_UPDATE_PRESETS[technicalsUpdateMode]` for interval, cache size,
   TTL and history limit. Today the cache size drifts (20 vs 15); align to the
   preset or document the deviation in code and pin it with a test.

## Acceptance criteria

- [x] Exactly one definition of the light/balanced/pro market-analysis profiles
      exists in `src/`; both the Calculation panel and `applyMarketMode` consume
      it, with no duplicated numeric literals left behind.
- [x] `applyMarketMode("performance" | "balanced" | "pro")` produces exactly the
      matching shared profile's values for interval, pause, cache, news,
      analyse-all and timeframes.
- [x] `defaultSettings` matches the `balanced` shared profile for those fields
      (or an intentional deviation is documented in code and pinned by a test).
- [x] `defaultSettings` matches the `TECHNICALS_UPDATE_PRESETS` entry named by
      `technicalsUpdateMode` for interval, cache size, TTL and history limit
      (today the cache size drifts: 20 vs 15).
- [x] On a fresh profile, `setupFirstStart()` leaves
      `marketAnalysisInterval` at the shipped default (guard test), and the
      Calculation panel detection reports "Balanced" afterwards.
- [x] The visible values behind the three preset buttons are unchanged for the
      user.

## Out of scope

- Redesigning the Calculation settings UI or moving it to another tab
  (FEAT-0607 territory).
- Changing which fields are persisted or how the persistence schema loads them.
- Adding presets beyond light/balanced/pro/custom and the four technicals
  update modes.
- Re-tuning the preset values themselves (e.g. a different interval for
  `balanced`) — this item only decides which side is authoritative.
- Changing analysis behaviour itself — only where the numbers live and how they
  are applied.

## Resolved decisions (2026-12-11)

- **Market-analysis timeframes:** `balanced`'s `["15m","1h","4h"]` is the
  shipped default. It costs no extra background work — `marketAnalyst`
  always unions in `["15m","1h","4h","1d"]` as required timeframes — so
  full equality with the profile can be tested.
- **`showMarketActivity`:** not part of the shared profile. It stays a
  market-mode-only display toggle (`performance` hides it), set alongside
  the profile by `applyMarketMode`.
- **Technicals cache:** the shipped default follows the preset (15). The
  interval is not a stored default at all: `activeTechnicalsManager` now
  derives it from `TECHNICALS_UPDATE_PRESETS[technicalsUpdateMode]` instead
  of its own hand-written copy, so the presets table is the one definition
  there too.
- **Existing profiles** keep their stored values: both aligned fields load
  with `coalesce`, so a stored cache size of 20 or timeframes of
  `["1h","4h"]` still win over the new defaults (pinned by a load test).
- **The Calculation dashboard reads the same detection.** Its profile badge
  used to compare the interval alone, so a mixed state showed a different
  profile there than in the settings panel. Both now call
  `detectMarketAnalysisPreset`.

## Links

- `src/stores/settings.svelte.ts` — `set marketMode` (line 933),
  `applyMarketMode` (line 1374)
- `src/components/settings/CalculationSettings.svelte` — `presets` table,
  detection `$effect`
- `src/stores/settings/settingsTypes.ts` — `defaultSettings`, `MarketMode`,
  `TECHNICALS_UPDATE_PRESETS`
- `src/services/app.ts` — `setupFirstStart()`
- Related: FEAT-0607 (harmonize settings vocabulary and placement),
  FEAT-0610 (button primitive adoption)
