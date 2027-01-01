---
id: BUG-1099
title: The connection-lost banner has no background and no warning colour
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

- [ ] A test fails before the fix because a class on the banner compiles to
      nothing
- [ ] The banner has an opaque background and the danger colour in the dark,
      light and VIP themes
- [ ] The buttons are readable on that background in those themes
- [ ] The e2e spec finds the banner

## Out of scope

When the banner appears and what its buttons do.

## Links

- BUG-0250, BUG-1098
