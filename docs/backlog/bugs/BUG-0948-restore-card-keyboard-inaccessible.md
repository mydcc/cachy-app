---
id: BUG-0948
title: The Load Backup card cannot be reached or activated by keyboard
type: bug
status: ready
priority: P2
milestone: none
created: "2026-12-13"
editions: [community, pro, private]
area: ui
data_class: none
adr: none
depends_on: []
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

- [ ] A component test tabs to the restore control and activates it with
      Enter and Space; both reach `handleRestore` (asserted by a click spy on
      the file input, not by a snapshot)
- [ ] The test fails with the current label markup
- [ ] Mouse click still opens the picker and restores a file
- [ ] The visible text is the accessible name; no new translation keys
- [ ] No visual change to the card

## Out of scope

The `div.grid` wrapper (layout only). The restore behaviour itself — parsing,
validation, confirmation — is not touched.

## Links

- `src/components/settings/tabs/SystemTab.svelte`
- PR #4939 (review finding)
- BUG-0714 (keyboard users never reach a `title`-only hint)
