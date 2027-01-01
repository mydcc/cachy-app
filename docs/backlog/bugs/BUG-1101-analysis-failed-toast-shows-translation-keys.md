---
id: BUG-1101
title: The analysis-failed toast shows translation keys instead of their text
type: bug
status: specced
priority: P3
milestone: none
editions: [community, pro, private]
area: ui
data_class: none
adr: none
depends_on: []
# assignee:            # required while status: in-progress (who is working this)
---

# BUG-1101 — The analysis-failed toast shows translation keys instead of their text

## Symptom

The toast reads "Analysis failed for SOLUSDT: apiErrors.generic" or
"… : apiErrors.klineError".

## Evidence

*Demonstrated*: both toasts on screenshots of the built app with no exchange
reachable.

## Cause

Derived from the code. The market data functions throw an `Error` whose message
is a translation key (`src/services/api/marketData.ts`).
`src/services/marketAnalyst.ts:407` puts `e.message` into the translated
sentence as it is.

## Fix

Translate the message before it goes into the toast. `getDisplayMessage` in
`src/utils/errorUtils.ts` is the likely helper. Keep the raw message in the log
and in the recorded failure.

## Acceptance criteria

- [ ] A test reproduces the key in the toast and fails without the fix
- [ ] The toast shows the translated text in German and English
- [ ] A message that is not a key is shown unchanged

## Out of scope

Why the requests fail, and how often the toast appears.

## Links

- BUG-1100
