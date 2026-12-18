---
id: FEAT-0995
title: Let test translators resolve ICU plurals
type: feature
status: done
priority: P3
milestone: none
editions: [community, pro, private]
area: ui
data_class: none
adr: none
depends_on: [FEAT-0991]
---

# FEAT-0995 — Let test translators resolve ICU plurals

Follow-up to the review of FEAT-0991 (finding on the plural copy).

## Problem

Component tests stand in for the dictionary with their own small translator.
Most of them substitute plain `{name}` placeholders only. A message such as
`{count, plural, one {# signal bot} other {# signal bots}}` then renders as raw
ICU text, so a test that asserts on that sentence either pins the raw ICU
string or silently passes over a wrong plural. Of about 45 test files with such
a translator, four resolved plurals through `resolvePlurals`
(`src/tests/helpers/i18nMessages.ts`); the rest did not.

Only 22 messages in `en.json` use ICU, so the real exposure is narrow: three
tests mount a component that renders one of them with a naive translator
(`GridBacktestPanel`, `GridRiskPanel`, `AuthoringTab`). A new ICU message in
any other component would repeat the gap unnoticed.

## Proposal

- The shared `translateFrom` (and so `translate` and `i18nModule`) resolves
  plurals before substituting placeholders
- The three affected tests use `resolvePlurals` in their own translators
- A guard test lists every component test that has a naive translator and
  whose sibling `.svelte` file renders an ICU message, and fails on a new one

Review (2026-12-18) widened the guard: the substitution shapes in this tree
(`.replace(\`{${…}\`)`, `new RegExp`, `.split(\`{`, the `\{([A-Za-z0-9_]+)\}`
literal form) are recognised, both locales are walked, and a key match
requires a non-word character after the key. Two further translators
(`AlertPanelView`, `ControlCenterView`) now resolve plurals, and
`resolvePlurals` throws on a missing value or an ICU shape it does not
support instead of rendering `undefined` or raw ICU.

Not changed: the other ~40 naive translators. They sit beside components that
render no ICU message; the guard catches the day that changes.

## Acceptance criteria

- [x] `translate("…plural key…", { count: 1 })` and `{ count: 2 }` return the
      singular and plural text, not the raw ICU string
- [x] The three affected tests resolve plurals in their translator
- [x] A guard test fails for a component test that renders an ICU message
      through a translator that cannot resolve it
- [x] No translation key changes, no runtime code changes

## Out of scope

- Migrating every local translator onto the shared helper
- Real-store plural tests: `src/locales/i18n.plural.component.test.ts` and
  `i18n.alertPlurals.component.test.ts` keep pinning both locales

## Open questions

None.

## Links

- [FEAT-0991](FEAT-0991-alert-composer-and-desk-wording.md)
- `src/tests/helpers/i18nMessages.ts`
