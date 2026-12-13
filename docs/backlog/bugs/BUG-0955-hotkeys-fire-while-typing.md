---
id: BUG-0955
title: Hotkeys fire while typing in a text field in direct and hybrid mode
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

# BUG-0955 — Hotkeys fire while typing in a text field in direct and hybrid mode

## Symptom

In the direct (`mode1`) and hybrid (`mode3`) hotkey modes, and in `custom`
mode with a plain-key binding, typing in any text field also runs the bound
action. A trader typing a query into the settings search, a journal note or a
risk-limit field could reset the order form (`R`), switch the trade side (`S`),
load another favourite (`1`–`4`) or add a take-profit row (`T`) — and the
character is swallowed by `preventDefault()`.

The default mode is `mode2`, where every binding carries a modifier, so the
defect is invisible until the trader picks direct or hybrid mode.

## Evidence

*Demonstrated* — `src/services/hotkeyService.test.ts` reproduced it as two
failing tests before the fix, with a real `<input>` whose `isContentEditable`
is `false`, as a browser reports it:

```
× should ignore hotkeys when a text field is focused
AssertionError: expected "preventDefault" to not be called at all, but actually been called 1 times
```

*Derived* — the guard asked for both conditions at once
(`src/services/hotkeyService.ts:68-76`):

```ts
return (
  (tagName === "input" || tagName === "textarea" || tagName === "select") &&
  (activeElement as HTMLElement).isContentEditable !== false
);
```

A form field is never `contenteditable`; a browser reports
`isContentEditable === false` there, so the second half is `false` for exactly
the elements the first half matches, and `isInputActive()` always returned
`false`. The existing test passed because its hand-made object left
`isContentEditable` `undefined`, which is `!== false`.

## Cause

Wrong predicate shape: two alternatives were ANDed instead of ORed. A
rich-text host (`contenteditable`, e.g. a notes editor) was not covered either,
because the tag check came first.

## Fix

`isInputActive()` now returns true for a form field **or** a contenteditable
host:

```ts
const tagName = activeElement.tagName.toLowerCase();
if (tagName === "input" || tagName === "textarea" || tagName === "select") return true;
return activeElement.isContentEditable === true;
```

Nothing else changes: the mode tables, the modifier/function-key exceptions in
`mode3` and `custom`, and the `mode2` behaviour stay exactly as they are.

## Acceptance criteria

- [x] A test reproduces the defect and fails without the fix
- [x] The test passes with the fix
- [x] A contenteditable host is covered too
- [x] `mode1` still fires bindings when no field has focus

## Out of scope

- Whether `mode1` should exist at all, and whether a text field inside a modal
  should behave differently from one in the main window.
- The settings-search keystrokes that surface the defect; they are fixed by the
  guard, no per-field handlers are added.

## Links

- `src/services/hotkeyService.ts`
- `src/routes/+page.svelte` (`<svelte:window onkeydown>`)
