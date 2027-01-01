---
id: BUG-1092
title: Venue text reaches toasts without secret masking
type: bug
status: done
priority: P2
milestone: none
editions: [community, pro, private]
area: security
data_class: A
adr: none
depends_on: []
---

# BUG-1092 — Venue text reaches toasts without secret masking

## Symptom

A venue or gateway error message that echoes a key, signature or token is shown
as it is in modals and toasts that read the error directly.

## Evidence

**Read in code, 2026-12-30.** `getDisplayMessage` and `mapApiErrorToLabel` return
the venue message without the check that `formatVenueActionError` and
`extractEntryErrorDetail` apply.

## Cause

Masking sits in two wrapper functions, not in the functions every surface uses.

## Fix

Both functions replace a message that carries a sensitive token with the generic
error label. The positions panel does the same for its error banners and for a
cancel refusal that is returned instead of thrown (found in review).

## Acceptance criteria

- [x] A test fails without the fix for `getDisplayMessage`, with and without a translator
- [x] A test fails without the fix for `mapApiErrorToLabel`
- [x] Messages without a sensitive token, and the outputs of the two wrapper functions, are unchanged

- [x] The positions panel's banners and returned cancel refusal are masked, each with a failing test first

## Out of scope

Log lines that write an error object or its raw text. The patterns that define a
sensitive token.
