---
id: BUG-1097
title: Sizes and two colours still bypass the design tokens where scripts or themes.css set them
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

# BUG-1097 — Sizes and two colours still bypass the design tokens where scripts or themes.css set them

## Symptom

A token or theme change does not reach these places. Nothing is known to look
wrong today. This is the rest of BUG-1066.

## Evidence

*Derived* from reading the code.

- `src/config/orderPopover.ts`: width, height and edge padding of the order panel
  are numbers, used to place it.
- `src/actions/inputEnhancements.ts`: the right padding of inputs is set from
  script (`48px`, the offset plus 20, `24px`).
- Canvas fonts are written out in `ChartPatternChart.svelte`, `FXOverlay.svelte`
  and `chartPatterns.helpers.ts`.
- `src/themes.css`: the track of `.atr-toggle-track::after` is `#eee`, and
  `.btn-primary-action.pro-execute` has a literal `text-shadow` colour. Neither
  colour test reads this file.

## Cause

BUG-1066 covered stylesheets and markup. A script cannot use a token without
reading it from the page.

## Fix

Decide per place: read the token in script, move the value into CSS, or keep it
with a reason next to it. Changing how anything looks is a separate decision.

## Acceptance criteria

- [ ] Each place above uses a token or has its reason written next to it
- [ ] A check covers literal colours in rules of `src/themes.css`

## Out of scope

Canvas art that is the same in every theme on purpose.

## Links

- BUG-1066
