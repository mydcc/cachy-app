---
id: BUG-0937
title: Escape with the focus on the desk's window frame does nothing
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

# BUG-0937 — Escape with the focus on the desk's window frame does nothing

## Symptom

After a click on the desk's header or an empty area, Escape closes neither the
inspector nor the desk.

## Evidence

**Derived**, found in the review of BUG-0933. The desk listens on its own root
element; `WindowFrame` takes the focus on `tabindex="-1"`, which sits above that
root, and the window wrapper stops the key before it reaches `window`.

## Cause

The listener is below the element that holds the focus.

## Fix

Listen on the closest `.window-frame`, as `DialogView` does.

## Acceptance criteria

- [ ] A test with the focus on the frame fails without the fix
- [ ] One press still closes only one thing

## Out of scope

Escape in other windows.

## Links

- [BUG-0933](BUG-0933-escape-from-a-focused-window-element-never-reaches-global-handlers.md)
