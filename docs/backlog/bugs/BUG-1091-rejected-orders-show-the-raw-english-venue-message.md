---
id: BUG-1091
title: Rejected orders show the raw English venue message although a translation exists
type: bug
status: done
priority: P3
milestone: none
editions: [community, pro, private]
area: exchange
data_class: none
adr: none
depends_on: []
---

# BUG-1091 — Rejected orders show the raw English venue message although a translation exists

## Symptom

An order Bitunix refuses with a known code shows the venue's English text only.
The German and English texts under `bitunixErrors.<code>`, such as "check open
orders and positions before retrying" for 10009, never reach the trader.

## Evidence

**Read in code, 2026-12-30.** `getDisplayMessage` returns `rawMessage` for a
`BitunixApiError`; `PlaceOrderPanel` translates only dotted keys.

## Cause

The error keeps the venue code, but no display path turns it into a translation.

## Fix

A Bitunix venue code with a translation shows that text with the venue message in
brackets. Without a translation, or with a placeholder in it, the venue message
stays alone. Error classification, retry behaviour and the grid engine stay as
they are.

## Acceptance criteria

- [x] A test shows the translated text plus venue message for a rejected order entry and fails without the fix
- [x] Display paths using `getDisplayMessage` with a translator, and flash close, show the same
- [x] Bitget errors, HTTP statuses, unknown codes and placeholder texts are unchanged

**Limits found in review, 2026-12-30.** The TP/SL proxy route returns no venue
code and the account settings route drops it for venue rejections, so both keep
showing the venue message. Close-all cuts a reason at 140 characters: the check
advice survives, the venue message in brackets may not.

## Out of scope

Retry behaviour. Grid engine reason texts. Bitget translations.
