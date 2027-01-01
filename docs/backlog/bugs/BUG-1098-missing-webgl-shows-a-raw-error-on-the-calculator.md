---
id: BUG-1098
title: Without WebGL the calculator shows a raw renderer error
type: bug
status: specced
priority: P2
milestone: none
editions: [community, pro, private]
area: ui
data_class: none
adr: none
depends_on: []
# assignee:            # required while status: in-progress (who is working this)
---

# BUG-1098 — Without WebGL the calculator shows a raw renderer error

## Symptom

In a browser without WebGL, the calculator shows
`Uncaught Error: THREE.WebGLRenderer: Error creating WebGL context.` in red
below the Place Order button. A trader reads that as a fault in the order panel.

## Evidence

*Demonstrated*: Chromium started with `--disable-3d-apis`, app opened on the
calculator, 1440x900.

## Cause

Derived from the code. `src/components/shared/FXOverlay.svelte:628` creates the
renderer in `onMount` without `try`. `src/routes/+layout.svelte:403` passes every
uncaught error message to `uiState.showError`. `FireOverlay.svelte` and
`AmbientTopline.svelte` wrap their renderer.

Not checked: what else stops working because the rest of that `onMount` does not
run, and how the renderers in the background workers behave.

## Fix

Catch the failure in `FXOverlay.svelte`, log it, and leave the effects off.

## Acceptance criteria

- [ ] A component test whose renderer throws on construction fails without the
      fix
- [ ] With the fix, mounting does not throw and nothing reaches
      `uiState.showError`
- [ ] Triggering an effect afterwards does nothing and does not throw

## Out of scope

What the global error handler shows for other errors.

## Links

- BUG-1099
