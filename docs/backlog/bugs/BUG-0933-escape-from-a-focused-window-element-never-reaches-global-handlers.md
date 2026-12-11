---
id: BUG-0933
title: Escape pressed on a focused element inside a window never reaches the global handlers
type: bug
status: specced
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

Open. The wrapper keeps keys away from global hotkeys; letting Escape alone
through changes behaviour for every window type, so each handler has to be
checked first.

## Acceptance criteria

- [ ] Escape from a focused element closes the desk's inspector, proven by a test through the window wrapper
- [ ] Global hotkeys still do not fire from inside a window

## Out of scope

The discard dialog's own focus (BUG-0934).

## Links

- [BUG-0877](BUG-0877-closing-the-desk-inspector-drops-an-unsaved-draft-unasked.md)
