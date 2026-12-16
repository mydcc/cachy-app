---
id: BUG-0974
title: Accent paired buttons and paired semantic badges miss AA contrast in several themes
type: bug
status: done
priority: P2
milestone: none
editions: [community, pro, private]
area: ui
data_class: none
adr: none
depends_on: []
---

# BUG-0974 — Accent paired buttons and paired semantic badges miss AA contrast in several themes

## Symptom

Filled controls that paint the semantic paired classes (`bg-accent-paired`,
`bg-success-paired`, `bg-danger-paired`) instead of the button tokens are hard
to read in many themes. The same root cause as BUG-0972, left behind when that
item fixed the filled danger buttons.

## Evidence

**Derived** — measured from the theme tokens with the `themeCss` helpers and
`contrastRatio` (same method as `src/themes.buttonContrast.test.ts`):

- `bg-accent-paired` (`--accent-color` on `--text-on-accent`) misses 4.5:1 in
  6 themes: insight 3.22:1, ever 2.78:1, monokai 4.38:1, solarized-dark
  4.08:1, obsidian 4.01:1, github-dark 2.53:1.
- `bg-success-paired` misses 4.5:1 in 5 themes: meteorite 2.58:1, steel
  2.66:1, insight 2.72:1, ever 2.78:1, midnight 3.92:1.
- `bg-danger-paired` misses 4.5:1 in 16 themes (white on `#9c9c9c` in VIP,
  2.75:1). BUG-0972 moved the filled danger **buttons** off it; the badges
  still use it, e.g. Journal `Lost` / `SELL` labels, bot status chips,
  `PositionsList` side chips, `TradeDetailDrawer` side chip.
- BUG-0972 added the gate "lets no filled button paint a paired semantic fill
  that misses AA" in `src/themes.buttonContrast.test.ts`, with the remaining
  accent buttons pinned in `DOCUMENTED_PAIRED_BUTTONS` (17 buttons across 12
  files).

## Cause

`.bg-<role>-paired` composes `--<role>-color` with `--text-on-<role>`, a pair
the `--btn-*` contrast gate does not cover; themes are free to make the
semantic colour a highlight or neutral fill. Filled buttons belong on the
`--btn-<role>-*` pair. Badges need either the `--btn-*` pair or a
semantic-pair contrast rule.

## Fix

- Migrate the remaining accent buttons in `DOCUMENTED_PAIRED_BUTTONS` to the
  `--btn-accent-*` tokens (as BUG-0972 did for danger) and drop their entries.
- Decide the badge treatment separately: either move badges to the `--btn-*`
  tokens or gate `--<role>-color`/`--text-on-<role>` at AA in every theme
  (the latter changes the palette in 16+ themes, see the Option C discussion
  on BUG-0972).

## Acceptance criteria

- [x] `DOCUMENTED_PAIRED_BUTTONS` is empty and the gate passes
- [x] Every filled accent/success button meets 4.5:1 in every theme
- [x] Every paired semantic badge meets 4.5:1 in every theme (or its treatment
      is recorded in an ADR if it deliberately stays below for non-text use)
- [x] No hardcoded colours introduced

Implemented on `fix/paired-buttons-badges-contrast`: `.bg-accent-paired`,
`.bg-success-paired`, `.bg-danger-paired` and their `hover-bg-*-paired`
variants now read `--btn-<role>-*` tokens in `src/themes.css`; warning keeps the
semantic pair (AA in every theme, already wired by BUG-0759). The 17 accent
buttons and the danger/success badges are fixed by the class change, and the
gate in `src/themes.buttonContrast.test.ts` checks the wiring of each utility
rule instead of the removed `DOCUMENTED_PAIRED_BUTTONS` allowlist.

## Out of scope

- Changing the button primitive or its geometry.
- Palette changes beyond what contrast requires.

## Links

- BUG-0972 — close-position submit button and the filled danger-button gate
- BUG-0728, BUG-0760 — filled-button contrast gates and mixed-pair cleanup
