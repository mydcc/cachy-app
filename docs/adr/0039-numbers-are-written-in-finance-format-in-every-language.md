# ADR-0039: Write numbers in finance format in every language

- **Status:** Accepted
- **Date:** 2026-12-28
- **Deciders:** project owner

## Context

FEAT-0998 wrote money figures the way the app language writes numbers, so the
German UI showed `65.000,50`. Exchanges (Bitunix), APIs, CSV files and the
input fields use `65,000.50` / `65000.50`. A trader therefore saw two formats
for one price, and `1.000` could read as one or as one thousand.

## Decision

Every number the app shows uses a decimal point and comma thousands
(`65,000.50`), in every UI language. Texts and dates stay localised.

- `formatDecimalFixed` / `formatDecimalDynamic` take no locale.
- Chart.js is pinned to `en-US` in `src/lib/chartSetup.ts`.
- Number examples inside translated texts use the same format.

## Consequences

### What this enables

One reading of a figure across the app, the venue and exported files.

### What this costs

German readers get a number format that differs from their prose. Browser
`type="number"` fields are still rendered by the browser and may show a comma.
Some surfaces still print figures without thousands separators (BUG-1074).

### What is now forbidden

- Formatting a number with the UI or browser locale.
- A number with a decimal comma or dot thousands in a translated text.

## Alternatives considered

- Locale-dependent numbers (FEAT-0998): rejected by the owner for the reasons above.
- A user setting: a second format is the ambiguity this removes.
