---
id: FEAT-0997
title: Remove translation keys nothing references
type: feature
status: done
priority: P3
milestone: none
editions: [community, pro, private]
area: i18n
data_class: none
adr: none
depends_on: []
---

# FEAT-0997 — Remove translation keys nothing references

Follow-up to the review of FEAT-0991 (dead copy left behind by rewording).

## Problem

`bash scripts/check_translations.sh` reports 2762 unused keys in each locale.
That number is not usable: it cannot see keys composed at runtime, so deleting
by it would break copy that is live. Two examples found while checking:

- the 44 `rules.refusal.*` keys look unused in `src/`, but the rule engine in
  `technicals-wasm/src/rule/refusal.rs` builds `rules.refusal.<suffix>` itself.
  They are the texts of fail-closed refusals;
- `settings.risk.killSwitch.autoEngage.cause.*` is read as
  `…cause.${assessment.cause}` in `RiskLimitsSettings.svelte`.

## Proposal

Remove a key only when all of these hold, measured over every tracked file
(sources, tests, docs, scripts, JSON, `.rs`) except the locale files, the
generated `schema.d.ts` and `docs/archive/`, plus the strings compiled into
`static/wasm/technicals_wasm_bg.wasm`:

1. the full dotted key appears nowhere;
2. its last segment appears nowhere as a bare token (a key built from an enum
   value keeps its segment visible, hyphens included);
3. no dynamic prefix (`"a.b."` followed by `${…}` or `+`) and no stem
   construction (`` `a.b.${…}` ``, also with a capitalize step such as
   `intensity${Cap}`) covers it.

Of 5139 keys this leaves 190 candidates. Of those, 11 under `trade`,
`tradeErrors`, `exchange`, `positionsList`, `calculator` and `settings.errors`
stay in on purpose (order, exchange and signature copy: a human should
decide), 3 (`settings.profile.background.intensityLow/Medium/High`) turned
out to be live after review — the settings UI builds them as
`intensity${Capitalized}`, a stem construction with no trailing dot and a
capitalized suffix that rules 1–3 as first written missed; rule 3 now covers
stem dynamics — and the remaining 176 are removed from `de.json` and
`en.json` together, then `schema.d.ts` is regenerated (`npm run i18n:types`,
5139 → 4963 keys).

The pass is idempotent: running the same criteria on the result finds exactly
the 11 kept keys.

## Money consequence

None for the 176 removed: no code path, test or compiled string names them. The
three intensity keys are restored; had they stayed removed, the segmented
control would have shown the raw English tokens in both locales (display
only, masked by a fallback at the call site). The
refusal and kill-switch copy is left alone, and so is everything adjacent to
orders and exchange auth.

## Acceptance criteria

- [x] 176 keys removed from both locales, parity unchanged (0 keys in only one
      locale)
- [x] Review finding fixed: the 3 dynamically built intensity keys restored in
      both locales (stem dynamics now covered by rule 3)
- [x] `schema.d.ts` regenerated from `en.json`
- [x] Formatting of both locale files otherwise byte-identical (line-based
      removal; the parsed result equals the old file minus the 176 keys, plus
      the 3 restored intensity keys)
- [x] `scripts/check_translations.sh`: 0 missing in either locale;
      `scripts/lint-i18n.js` clean; locale and helper tests pass

## Out of scope

- The 11 kept keys (listed above by prefix) and the ~1340 keys whose last
  segment is shared with other code: they need a human who knows the feature
- A committed scanner: the method above is the contract, a script would be one
  more thing to keep in step with how keys are built
- `check_translations.sh`'s own unused count, which stays misleading

## Open questions

- Remove the 11 order, exchange and signature texts too? Unreferenced today,
  but cheap to keep.

## Links

- `technicals-wasm/src/rule/refusal.rs`
- `src/components/settings/RiskLimitsSettings.svelte`
