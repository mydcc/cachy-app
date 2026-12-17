---
id: FEAT-0990
title: Keep every control of the alert composer and automation desk visible at any window width
type: feature
status: done
priority: P2
milestone: none
editions: [community, pro, private]
area: alerts
data_class: none
adr: none
depends_on: [FEAT-0982]
---

# FEAT-0990 — Layout of the alert composer and automation desk

Fourth of five UI/UX items from a review of the alert composer
(`AlertPanelView`) and the automation desk (`ControlCenterView`), after
FEAT-0982 (accessibility).

## Problem

Measured in the running app (German locale, window widths 620–1400 px):

- **"New alert" is cut off (M13).** At the minimum desk width the header needs
  683 px in 594 px.
- **Row actions leave the screen (m1).** Above 900 px container width every
  table cell is `nowrap`: the alarm table is 1470–1720 px wide, the bot and
  grid tables about 1230–1270 px. Pause, delete and stop sit outside the
  window until the trader scrolls sideways.
- **The "no stop" warning vanishes.** Below 900 px container width, which
  includes the default window, the bot table hides side, stop distance and the
  "no stop" badge. The grid table hides the direction.
- **Frequency choices are cut off.** The composer's frequency control needs
  414 px in 221–301 px and scrolls without a visible scrollbar.
- **Small targets (m4)** of 12–23 px, **micro text (m5)** of 9.9–10.9 px,
  **a second row per alarm in the wide layout (m8)**, **three warning banner
  styles (m9)**, and filters that appear and disappear between desk tabs.

## Proposal

1. The desk header wraps.
2. Long text cells wrap, the narrow layout starts at 960 px container width,
   and the actions column stays pinned to the right edge.
3. The narrow layout repeats side, stop or "no stop", and grid direction under
   the name.
4. Segmented controls wrap.
5. Targets are at least 24 px; small labels use one `--text-2xs` token.
6. In the wide layout an alarm is one row; everything the detail row held is in
   a column or under the name.
7. One banner component for the three warnings.

## Acceptance criteria

- [x] At 620, 1000, 1200 and 1400 px window width the desk header and all desk
      tables need no sideways scrolling
- [x] Pause, delete and stop actions are visible without scrolling
- [x] A bot without a stop says so in both layouts
- [x] Every frequency option is visible at 340 px composer width
- [x] No measured target in composer or desk is below 24 × 24 px, or it meets
      the WCAG 2.5.8 spacing exception
- [x] No text in composer or desk renders below 11 px at the default text scale
- [x] In the wide layout the note and the full condition of an alarm are
      readable without opening the inspector

## Out of scope

- The sidebar list (`BotsList`)
- Number formatting, glossary, button order (item 5)
- The grid help "?" existing only on the desk (feature parity)

## Open questions

None.

## Links

- [FEAT-0982](FEAT-0982-alert-composer-and-desk-accessibility.md)
- `src/components/alerts/controlcenter/ControlTable.svelte`
