---
id: BUG-0933
title: Escape pressed on a focused element inside a window never reaches the global handlers
type: bug
status: done
shipped: unreleased
assignee: claude
branch: fix/bug-0933-escape-propagation
priority: P3
milestone: none
editions: [community, pro, private]
area: ui
data_class: none
adr: none
depends_on: []
---

# BUG-0933 — Escape pressed on a focused element inside a window never reaches the global handlers

## Symptom

With the focus on a field or button inside a window, Escape does not close the
desk's inspector.

## Evidence

**Demonstrated** for the mechanism: `WindowContainer.svelte` stops `keydown`
propagation on every floating window, and a probe component showed a
`<svelte:window>` handler receiving nothing from inside such a wrapper. The
`window` listener in `WindowManager.svelte.ts` is behind the same wrapper.

## Cause

`onkeydown={(e) => e.stopPropagation()}` on the window wrapper.

## Fix

The wrapper stays: letting Escape through would reach every `window` listener at
once, so one key could close a second window. The desk handles the key on its
own root element instead.

Still open: other windows (among them the alert composer) do not close on Escape
while one of their fields has the focus.

## Acceptance criteria

- [x] Escape from a focused element closes the desk's inspector, proven by a test with a wrapper that stops the key
- [x] Global hotkeys still do not fire from inside a window

## Out of scope

The discard dialog's own focus (BUG-0934).

## Links

- [BUG-0877](BUG-0877-closing-the-desk-inspector-drops-an-unsaved-draft-unasked.md)
