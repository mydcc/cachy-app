---
id: BUG-1097
title: Sizes set by scripts and literal colours in themes.css still bypass the design tokens
type: bug
status: specced
priority: P3
milestone: none
editions: [community, pro, private]
area: ui
data_class: none
adr: none
depends_on: []
# assignee:            # required while status: in-progress (who is working this)
---

# BUG-1097 — Sizes set by scripts and literal colours in themes.css still bypass the design tokens

## Symptom

A token or theme change does not reach these places. Nothing is known to look
wrong today. This is the rest of BUG-1066.

## Evidence

*Derived* from reading the code. Line numbers as of `8d98d5cc3`.

Sizes set by scripts or out of reach of the size tests, under `src/`:

- `config/orderPopover.ts`: width, height and edge padding of the order panel.
- `components/shared/OrderDetailsDisclosure.svelte:155`: `calc(100vw-20px)`
  repeats twice that edge padding.
- `actions/inputEnhancements.ts:60,64,67`: right padding of inputs (`48px`, the
  offset plus 20, `24px`).
- `components/shared/windows/WindowFrame.svelte:979,984`: size of a minimized
  window (`210px`, `34px`).
- `components/shared/windows/AssistantView.svelte:185`: height cap of `200`.
- `components/shared/OnboardingSpotlight.svelte:231,235`: card width (`24rem`,
  `380`).
- `components/inputs/TradeSetupInputs.svelte:642`: `rightOffset: "16px"`.

Font sizes set by scripts:

- `components/shared/ChartPatternChart.svelte:83`
- `services/chartPatterns.draw.ts:363,374,911,939`
- `services/chartPatterns.helpers.ts:186,247`
- `lib/chart/crosshairValueBadge.ts:64,170`
- `components/shared/journal/JournalCharts.svelte:375`
- `components/shared/charts/RadarChart.svelte:95`

Literal colours in five rules of `themes.css`, which neither colour test reads:

- `.atr-toggle-track` (lines 3067 to 3084): `hsla()` gradient and shadows.
- `.atr-toggle-track::after` (lines 3094 to 3104): the thumb is `#eee`, plus
  `hsla()` gradient and shadows.
- `.btn-primary-action:hover` (lines 3162, 3163): `rgba()` shadows, one of them
  an indigo glow that no token holds.
- `.btn-primary-action.pro-execute` (line 3170): `text-shadow`.
- `.btn-primary-action.pro-execute::before` (line 3185): `rgba()` sheen.

## Cause

BUG-1066 covered stylesheets and markup. A script cannot use a token without
reading it from the page.

## Fix

Decide per place: read the token in script, move the value into CSS, or keep it
with a reason. Changing how anything looks is a separate decision.

## Acceptance criteria

- [ ] A structure test counts, per file and with a reason, the fixed sizes and
      font sizes that scripts write: `.style.*` and `style:` values, `.font =`,
      Chart.js `font.size`, size arguments of `drawText`. A new one fails it
- [ ] Each size listed above uses a token or is on that list
- [ ] A check flags literal colours (hex, `rgb()`, `hsl()`, named) in every
      declaration of `src/themes.css` that is not a custom property
- [ ] Each colour listed above uses a token or is counted there with a reason

## Out of scope

- Layout geometry that scripts calculate with: sidebar widths, window header
  height, chart pane heights, sparkline box.
- Positions and sizes computed at run time, and values the user sets.
- Console styles.
- Textures and 3D art, including the coin and matrix fonts in `FXOverlay.svelte`.

## Links

- BUG-1066
