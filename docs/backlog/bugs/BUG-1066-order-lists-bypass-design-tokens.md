---
id: BUG-1066
title: UI styling uses fixed values instead of design tokens
type: bug
status: specced
priority: P2
milestone: none
editions: [community, pro, private]
area: ui
data_class: none
adr: none
depends_on: []
---

# BUG-1066 — UI styling uses fixed values instead of design tokens

## Symptom

Parts of the interface ignore the theme and the token scales, so changing a theme
or a token does not change them. Colours, spacing, sizes, font sizes and layers
should come from tokens; a fixed value needs a stated reason.

## Evidence

*Derived* from reading the code. Only the order lists were read; they are
examples, not the full list.

- `OrderHistoryList.svelte` and `OpenOrdersList.svelte`: the buy/sell badge uses
  the raw palette classes `bg-green-900`, `text-green-300`, `bg-red-900` and
  `text-red-300`. `AGENTS.md` forbids hardcoded colours.
- Both files and `OrderDetailsTooltip.svelte`: literal sizes such as
  `text-[9px]`, `text-[10px]`, `text-[11px]`, `w-[100px]` and `max-h-[500px]`.
- `src/config/orderPopover.ts`: the order panel size and padding are numbers in
  script, not theme tokens.

## Cause

Unknown. The token foundation (FEAT-0336, FEAT-0337, FEAT-0340) is marked done;
why these places were left out was not examined.

## Fix

1. Search the whole interface for fixed values and list what was found.
2. Replace them with theme colours and token scales from `src/themes.css`,
   adding a token where none fits.
3. Keep an exception only with a reason written next to it.

BUG-1046 moved the order panel size and close delay into
`src/config/orderPopover.ts` and its layer into `--z-popover`.

## Acceptance criteria

- [ ] Every component under `src/` was checked and the findings are listed
- [ ] No raw palette colour classes or hardcoded colours remain
- [ ] Spacing, size, font-size and layer values come from tokens, or carry a reason
- [ ] A check fails when a new fixed value is added

## Out of scope

Changing how anything looks. This item moves values into tokens.

## Links

- FEAT-0336, BUG-1046
