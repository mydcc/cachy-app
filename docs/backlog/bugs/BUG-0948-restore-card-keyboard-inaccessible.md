---
id: BUG-0948
title: The Load Backup card cannot be reached or activated by keyboard
type: bug
status: done
priority: P2
milestone: none
created: "2026-12-13"
editions: [community, pro, private]
area: ui
data_class: none
adr: none
depends_on: []
assignee: opencode
branch: fix/restore-card-keyboard
---

# BUG-0948 — The Load Backup card cannot be reached or activated by keyboard

## Symptom

The restore card on Settings → System → Data can only be used with a mouse. A
keyboard user tabs through the backup card and the two cards beside it, but
never lands on "Load Backup": the card and the file input inside it are both
outside the tab order, so Enter and Space never open the file picker. Screen
readers do not announce a control either — the visible text is a plain
`<label>` without an accessible role.

## Evidence

**Derived.** `src/components/settings/tabs/SystemTab.svelte:613-655`:

```svelte
<div class="grid" data-setting-id="system.data.restore">
<label class="flex ... cursor-pointer group">
    ...
    <input type="file" accept=".json" onchange={handleRestore} class="hidden" />
</label>
</div>
```

A `<label>` is not focusable, and the input it wraps carries `class="hidden"`
(`display: none`), so it is not focusable either. Clicking the label's visible
text forwards the click to the input — the only path that exists today.

Not reproduced in a browser session; the finding comes from the markup while
reviewing the settings search (PR #4939). The neighbouring backup card is a
`<button>`, so the differing element is visible in the same grid.

## Cause

The card was modelled as a label around a hidden file input to style the
surface. That works for pointer input but has no keyboard path: a hidden file
input is not in the tab order, and a label has no role and no key handling.

## Fix

Make the card a real button, the same pattern the backup card beside it already
uses: `<button type="button" onclick={() => restoreInput.click()}>` with the
`<input type="file" class="hidden">` moved next to it instead of wrapping it.
A native button is focusable, announces its visible text as the accessible
name, and Enter/Space open the picker. Keep the input hidden and keep
`handleRestore` unchanged; the click simply forwards to the input.

Leave the visual surface and the `div.grid` search wrapper alone.

## Acceptance criteria

- [x] A component test reaches the restore control and activates it; the
      click reaches the file input (asserted by a click spy, not a snapshot).
      *Enter/Space themselves cannot be dispatched: happy-dom 21.0.4 does not
      synthesise activation on a button (checked). The test pins the mechanism
      the browser keys off — a native, focusable `<button>` — and the rest of
      the chain.*
- [x] The test fails with the old label markup
      (`the restore card is not a button: expected null not to be null`)
- [x] Mouse click still opens the picker and restores a file (the change path
      is asserted end to end, including the error branch)
- [x] The visible text is the accessible name; no new translation keys
- [x] No visual change: the same classes on the surface, only the element
      changed (the file input moved beside it, still `hidden`)

## Result

Fixed in `fix/restore-card-keyboard`: the card is a `<button type="button">`
that forwards its click to the hidden file input beside it. `handleRestore`,
the input's `accept`, the hidden class and the visual surface are unchanged.
Test: `src/components/settings/tabs/SystemTab.restore.component.test.ts` (2
cases). Ships with the release after this PR merges.

## Out of scope

The `div.grid` wrapper (layout only). The restore behaviour itself — parsing,
validation, confirmation — is not touched.

## Links

- `src/components/settings/tabs/SystemTab.svelte`
- PR #4939 (review finding)
- BUG-0714 (keyboard users never reach a `title`-only hint)
