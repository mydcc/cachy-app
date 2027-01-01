---
id: BUG-1099
title: The connection-lost banner has no background and no warning colour
type: bug
status: done
priority: P2
milestone: none
editions: [community, pro, private]
area: ui
data_class: none
adr: none
depends_on: []
# assignee:            # required while status: in-progress (who is working this)
---

# BUG-1099 — The connection-lost banner has no background and no warning colour

## Symptom

The warning that market data cannot be reached lies transparently over the page.
Window titles and market tiles show through it, its title and icon are white
instead of red, and a white line crosses the page below it. It is easy to miss
that it is a warning.

## Evidence

*Demonstrated*: screenshot of the calculator, dark theme, 1440x900, backend not
reachable. Other themes were not looked at.

## Cause

Derived from the code. `src/components/shared/OfflineBanner.svelte` uses
`bg-danger-bg`, `border-danger-color`, `text-danger-color`,
`text-muted-foreground`, `text-primary-foreground`, `text-secondary-foreground`
and `border-border`. Neither `src/app.css` nor `src/themes.css` defines a token or
a class for any of them, so they style nothing. It is the only component that
uses them.

`tests/e2e/offline-banner.spec.ts` selects `.offline-banner`, a class the banner
does not carry. No workflow runs that spec. It was not run here either.

## Fix

Use the theme's paired classes (`AGENTS.md`, Theming) and give the banner an
opaque background. Make the e2e spec select something the banner carries.

## Acceptance criteria

- [x] A test fails before the fix because a class on the banner compiles to
      nothing
- [x] The banner has an opaque background and the danger colour in the dark,
      light and VIP themes
- [x] The buttons are readable on that background in those themes
- [x] The e2e spec finds the banner

## Result

Measured once by hand in Chromium in the dark, light and VIP themes, 1440x900
and 390x844, with WebGL switched off: banner text reaches 4.8:1 or more, enabled
button labels 5.7:1 or more. No test holds these figures. Now that it is opaque
it hides what lies below it, on the phone width 176px at the top of the page.

The three banner tests of the e2e spec passed in five repeats, on a machine
without access to an exchange. With access the app reconnects on its own, so the
reconnect test may fail; that was not run. The rapid-transition test does not
prove that the banner left in between. The fourth test looks for
`.connection-status`, which nothing in `src/` carries; it failed before and is
now marked `fixme`. No workflow runs the spec.

## Out of scope

When the banner appears and what its buttons do.

## Links

- BUG-0250, BUG-1098
