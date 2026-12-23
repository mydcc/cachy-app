---
id: FEAT-0641
title: Upgrade katex to 0.19 once marked-katex-extension allows it
type: feature
status: done
priority: P3
milestone: none
editions: [community, pro, private]
area: deps
data_class: none
adr: none
depends_on: []
# assignee:
---

# FEAT-0641 — katex 0.19 is blocked by its only consumer's peer range

(Replaces FEAT-0640, which went with the closed PR #3906.)

## Problem

`katex` 0.19.0 is available (currently 0.18.10). The bump works locally, but
the only thing in this repo that renders maths through katex explicitly
excludes that version.

```
marked-katex-extension@5.1.13
  peerDependencies: { katex: ">=0.16 <0.19", marked: ">=4<19" }
```

`marked-katex-extension` is how katex is reached: `src/utils/markdownUtils.ts`
imports it, and both `CandlestickPatternsView.svelte` and
`ChartPatternsView.svelte` import `katex/dist/katex.min.css` directly.

**5.1.13 is the newest published version of that package.** There is no release
that permits katex 0.19, so there is no upgrade path for the consumer to pair
with. `npm ls` reports no conflict and npm installs silently — the exclusion
lives in a peer range that nothing here enforces.

## Evidence

*Demonstrated*, by reading the published peer range, and by attempting the
bump:

- `npm view marked-katex-extension@latest` → `5.1.13`, peer `katex >=0.16 <0.19`
- katex 0.19.0 installed, `npm run build` green, `katex/dist/katex.min.css`
  resolves for both component imports
- Rendering compared against the 0.18.10 control through the real
  `renderSafeMarkdown` / `renderTrustedMarkdown` path: **13 comparisons — the
  `innerHTML` and the `textContent` of six inputs — all identical.** That
  includes inline maths, display maths, a deliberately broken formula, plain
  markdown, an `align` environment, and the trusted path.
- PR #3906 was closed on the peer range, not on a measured regression. Nothing
  broke locally; the objection is that the consumer's author has not validated
  the version we would be shipping.

That last distinction matters. The measurement is reassuring and the peer range
is still the deciding evidence: six inputs I chose are not upstream validation,
and `renderSafeMarkdown` feeds a sanitized path that renders user-visible pages.

## Cause

Peer ranges are advisory. Nothing in the toolchain treats `>=0.16 <0.19` as an
error, so a version outside it installs and runs — and the mismatch only shows
up as an odd rendering that nobody attributes to the version bump.

## Proposed fix

Wait for `marked-katex-extension` to widen its peer range, or for a release that
supports katex 0.19. Then bump both together and re-run the comparison above.

Do not force it by loosening the peer range ourselves — no `overrides`, no
patch. The exclusion is the consumer's statement about what it has tested, and
overriding it would replace a visible signal with a silent one.

If katex 0.19 is needed before that lands, the alternative is to drop
`marked-katex-extension` and call `katex.renderToString` directly, which removes
the peer constraint entirely. That is a real change to the markdown pipeline and
deserves its own decision, not a dependency bump.

## Acceptance criteria

- [x] `marked-katex-extension` ships a release whose peer range includes katex
      0.19, or maths rendering moves off it — the latter: rendering moved off
      the extension (see State 2026-12-23)
- [x] `katex` at `^0.19.0` with no peer override in `package.json`
      (`^0.19.1`, no `overrides` entry)
- [x] The 13 comparisons above still pass, plus a visual check of a
      maths-heavy page — superseded by a parity corpus against the
      extension's behaviour frozen on katex 0.18, green on 0.19.1; visual
      check done 2026-12-23 on the built preview (`/academy`, Indicators:
      RSI/MACD/Bollinger/EMA formulas screenshot-inspected — fractions,
      scripts and spacing render correctly, no page overflow)
- [x] `npm run build` green

## Open questions

- Does the maths pipeline need `displayMode` handling that
  `marked-katex-extension` provides? Relevant only if the direct-katex route
  becomes the answer.

## Links

- `src/utils/markdownUtils.ts`,
  `src/components/shared/CandlestickPatternsView.svelte`,
  `src/components/shared/ChartPatternsView.svelte`
- Closed PR #3906 carried the attempt and the measurement

## State (2026-10-15)

Re-checked: `marked-katex-extension@5.1.13` is still the newest release and
still declares `katex >=0.16 <0.19`, so there is still no upgrade path.

One detail in the Evidence above does not reproduce with npm 12.2.0:
`npm install katex@0.19.0` does install silently, but a following
`npm ls katex` does flag it —
`invalid: ">=0.16 <0.19" ... npm error code ELSPROBLEMS`. The exclusion is
visible to `npm ls`; it merely does not fail an install.

The 14 katex-related tests (`indicatorFormulas`, `IndicatorLessonsView`) pass
under 0.19.0 — consistent with the earlier comparison, and still not a
substitute for upstream validation.

## State (2026-12-23)

Resolved via the direct-katex route named under "Proposed fix", on human
instruction, in PR #5099: `marked-katex-extension` is removed and
`src/utils/markdownUtils.ts` carries an in-house marked tokenizer ported 1:1
from the extension (MIT) — `nonStandard` inline `$…$`/`$$…$$`, block maths
over lines, trailing newline for block tokens — with `throwOnError: false`
kept and `trust: false` made explicit (previously KaTeX's unset default).
`katex` is at `^0.19.1`; no `overrides` anywhere. Before the swap, a parity
corpus in `src/utils/markdownUtils.test.ts` froze the extension's behaviour
on katex 0.18 (inline/display/block, unclosed, escaped `\$`, code contexts,
invalid formula, math in links, the `nonStandard` price-pair behaviour,
trust-off `\href`); it passes unchanged on the in-house tokenizer with both
0.18 and 0.19.1. `npm run check` 0 errors, `npm run build` green,
`npm outdated` shows only `typescript` (excluded by instruction).

Review-swarm follow-ups (same day, deliberate deviations from the extension,
each pinned by a corpus case): `start()` skips `\$`-escaped candidates
(the extension rescanned every escaped `$` — quadratic on a `\$` flood);
`renderKaTeX` catches non-ParseError throws (deeply nested input made
KaTeX throw `RangeError`, blanking the whole message) and renders formulas
over 10 000 chars as plain source (KaTeX cost is quadratic in length);
the upstream MIT notice is reproduced at the port. Corpus grew to 24 cases
(fragment path, mid-document block pin, `\ce`, strict warning, the
fallbacks above). Visual check done (see acceptance criteria). Remaining
open: full suite via CI.
