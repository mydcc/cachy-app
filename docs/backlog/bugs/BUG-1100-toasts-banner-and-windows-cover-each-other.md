---
id: BUG-1100
title: Toasts, the connection-lost banner and windows cover each other's controls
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

# BUG-1100 — Toasts, the connection-lost banner and windows cover each other's controls

Since ADR-0040 the banner is not mounted, so what this item says about it no
longer happens. Whether toasts still cover controls of windows is open.

## Symptom

During an outage the trader cannot reach controls that lie under another layer.
On a wide screen, error toasts lie over the banner's buttons until they are
closed. On a phone, the banner lies over the header of the settings window,
including its close button, also when the window was opened from the banner.

## Evidence

*Demonstrated* in Chromium on the built app.

- 1440x900: a click on "Check Settings" timed out because a toast intercepted the
  pointer.
- 390x844 and 844x390: with the settings window open, the controls under the
  banner include the window's close button and search field.

## Cause

Derived from the code. The banner and `ToastContainer.svelte` both use
`--z-toast`, and `+layout.svelte` mounts the toast container after the banner, so
toasts win. `--z-toast` is above `--z-modal` (`src/themes.css`), so the banner
lies over windows. Nothing moves the page or the windows down while the banner is
up.

## Fix

Open. The warning must stay visible while a window is open, and every control
must stay reachable. Which layer gives way, or whether the banner takes its own
space, is a layout decision.

## Acceptance criteria

- [ ] With toasts shown, every button of the banner can be clicked
- [ ] With the banner up, a window can be closed on a phone in portrait and
      landscape
- [ ] The banner stays visible while a window is open

## Out of scope

When the banner appears (BUG-1102) and the text of the toasts (BUG-1101).

## Links

- BUG-1099
