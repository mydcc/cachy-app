---
id: BUG-1095
title: The fire borders of windows and modals are drawn below the surfaces they outline
type: bug
status: specced
priority: P3
milestone: none
editions: [community, pro, private]
area: ui
data_class: none
adr: ADR-0006
depends_on: []
# assignee:            # required while status: in-progress (who is working this)
---

# BUG-1095 — Fire borders of windows and modals are drawn below them

## Symptom

With burning borders switched on, the effect of a window or modal would be
hidden where the window itself, or another window, covers it.

## Evidence

**Derived.** Nobody has checked this in a browser.

- `src/routes/+layout.svelte:645-647` mounts `FireOverlay` three times: tiles at
  `10`, windows at `200`, modals at `20000`. The overlay applies that number as
  its own `z-index` (`src/components/shared/FireOverlay.svelte:376`).
- A window registers its border on layer `windows` or `modals`
  (`src/components/shared/windows/WindowFrame.svelte:997-1004`).
- Windows stack from `11000`, modals from `1030000`
  (`src/lib/windows/zLayers.ts`). Both are above the canvas meant for them.

Still to check: whether a stacking context around `WindowContainer` changes the
order, and how much of the effect stays visible outside the window's edge.

## Cause

Most likely the window layers moved up (ADR-0006) and the overlay values did not
follow. Not verified in history.

## Fix

Confirm in a browser first. One overlay per layer cannot sit between two
individual windows, so raising the two values alone would draw the fire of a
covered window over the window covering it. Decide that trade-off before
changing the numbers; a new value comes from a `--z-*` token and leaves the
named one-offs in `src/tests/layerTokens.structure.test.ts`.

## Acceptance criteria

- [ ] The behaviour is confirmed or refuted in a browser
- [ ] The fire border of a focused window and of a modal is visible
- [ ] A covered window's fire does not paint over the window covering it, or
      that limit is written down as accepted

## Out of scope

The tiles layer, and the window-controls title bar in `+layout.svelte`.

## Links

- [ADR-0006](../../adr/0006-one-window-stacking-authority.md) — one stacking authority
- [BUG-1066](BUG-1066-order-lists-bypass-design-tokens.md) — step 5a named these
  numbers
