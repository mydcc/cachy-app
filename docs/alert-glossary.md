# Alert and automation glossary

The words the alert composer and the automation desk use, in both locales, and
what each one promises. A new string for either surface uses these terms; a
term that changes meaning changes here first. Copy lives in
`src/locales/locales/{de,en}.json`.

| Term (DE / EN) | Means | Used for |
|---|---|---|
| Alarm / alert | Only notifies; never places an order | Every list, button and message about an alarm. "Alert" is not used in German. |
| Bot / bot | An alarm's signal plus a paper order | Bot rows, bot editor |
| Grid / grid | A grid bot | Grid rows, grid editor |
| Regel / rule | The stored document behind an alarm or bot | Only where the kind is open: name field, "This rule means", refusals |
| Neuer Alarm / New alert | Starts a fresh alarm draft | Desk button, composer reset button |
| scharf schalten / arm | Switches a rule on | New alarms, and saving a paused or spent alarm |
| Änderungen speichern / Save changes | Stores an edit of an armed alarm | Composer main button while editing |

## Conventions that go with the words

- Saving an alarm that is already armed reads "Save changes" and reports
  "Changes saved". Saving a paused or spent alarm stores it armed, so its
  button keeps saying so ("Save and arm"): the label must not hide that a press
  arms.
- Confirmation buttons are "Cancel", then the action, in every question.
  `RowConfirm` owns that order.
- Refusal texts name the field in quotation marks; counts use ICU plurals.
- Money figures are written from `Decimal` with fixed places; only the
  separators come from `Intl` (`src/lib/i18n/formatDecimal.ts`).

## Where it came from

[FEAT-0991](backlog/features/FEAT-0991-alert-composer-and-desk-wording.md)
introduced the glossary; the backlog entry keeps what was changed, this page
keeps what the words mean.
