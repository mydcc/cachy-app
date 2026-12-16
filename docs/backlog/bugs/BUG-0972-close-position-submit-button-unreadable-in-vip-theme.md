---
id: BUG-0972
title: Close-position submit button text is unreadable in the VIP theme (white on gray)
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

# BUG-0972 — Close-position submit button text is unreadable in the VIP theme (white on gray)

## Symptom

In the close-position dialog reported on 2026-12-16 on `dev.cachy.app`,
the primary "Position schließen" submit button is not readable: the
label is white on a light-gray fill, visually blending into the button.
The cancel button is readable. The trader still attempted the close
(failed for a separate reason, BUG-0971).

## Evidence

**Demonstrated** — screenshot from the live session; derived from the
theme tokens:

- The dialog's submit button uses the semantic pair directly:
  `class="... bg-danger-paired ..."` in
  `src/components/shared/ClosePositionModal.svelte:240`.
- `.bg-danger-paired` paints `background-color: var(--danger-color);
  color: var(--text-on-danger)` (`src/themes.css:3496`).
- `.theme-VIP` sets `--danger-color: var(--gray-500)` (`#9c9c9c`,
  `src/themes.css:905`) and `--text-on-danger: var(--white)`
  (`src/themes.css:911`). White on `#9c9c9c` is about **2.75:1**,
  below WCAG AA (4.5:1 for normal text) — the same ratio BUG-0760
  recorded for VIP danger.
- The same theme's filled-button pair is readable:
  `--btn-danger-bg: var(--red-800)` (`#b71c1c`) with
  `--btn-danger-text: var(--white)` (`src/themes.css:` Button Colors
  block in `.theme-VIP`). The `Button` primitive's `variant="danger"`
  uses the `--btn-*` pair; BUG-0760 migrated filled buttons to that
  primitive, but this modal button still uses `bg-danger-paired`.
- The screenshot's lime accent ("Realisiert: +0.03") and gray button
  fill match `.theme-VIP`.

## Cause

The close-position submit button uses the semantic danger fill
(`bg-danger-paired`) instead of the filled-button primitive pair. In
the VIP theme the semantic `--danger-color` is a neutral gray, and
`--text-on-danger` is white, producing unreadable contrast. The
contrast gate from BUG-0728/BUG-0760 covers `--btn-*` pairs and mixed
families, not this raw semantic pair in a button.

## Fix

- Move the submit button to the `Button` primitive with
  `variant="danger"` (keeping size/layout/loading behavior), or give
  it an explicit readable pair; do not hardcode a color.
- Add a contrast test/guard covering the close-position dialog's
  submit control (and any other filled `bg-danger-paired` buttons) in
  every theme, or enforce the primitive usage in the same scan that
  banned mixed pairs.
- Leave the cancel button and the modal error display unchanged.

## Acceptance criteria

- [x] A test reproduces the low-contrast submit button pair in
      `.theme-VIP` and fails without the fix
- [x] The close-position submit button meets 4.5:1 in every theme
- [x] No hardcoded colors introduced; other modal behavior unchanged

Shipped on `fix/close-position-button-contrast`: the submit button and the
other filled danger buttons (`ConfirmActionModal`, `PositionsList` close-all
and flash-close) now take the `--btn-danger-*` pair. BUG-0974 finished the
gate: `src/themes.buttonContrast.test.ts` verifies the paired utility classes
and scans components for raw semantic fill/label pairs that miss AA; the
interim allowlist was removed.

## Out of scope

- Changing the VIP palette beyond what the button contrast requires.
- The close-request rejection itself (BUG-0971).

## Links

- BUG-0728, BUG-0760 — button contrast gates and mixed-pair cleanup
- BUG-0971 — close-position Bitunix 30019 rejection from the same dialog
- BUG-0974 — remaining accent buttons and paired semantic badges
