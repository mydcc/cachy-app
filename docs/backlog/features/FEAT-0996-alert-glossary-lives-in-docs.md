---
id: FEAT-0996
title: Keep the alert glossary in docs, not in a done backlog entry
type: feature
status: done
priority: P3
milestone: none
editions: [community, pro, private]
area: docs
data_class: none
adr: none
depends_on: [FEAT-0991]
---

# FEAT-0996 — Keep the alert glossary in docs, not in a done backlog entry

Follow-up to the review of FEAT-0991.

## Problem

The glossary for the alert composer and automation desk (what "alarm", "bot",
"rule" and "arm" promise) sits in the body of FEAT-0991, a finished backlog
entry. Backlog entries describe work and are closed once it ships; nobody opens
a done item to find out which word to use in a new string, and the next change
to a term would edit a closed ticket.

## Proposal

- New `docs/alert-glossary.md` holds the table and the conventions that go with
  the words, and is listed in `docs/README.md`
- FEAT-0991 keeps its history and links to the page instead of carrying the
  table (one fact in one file)
- The row for "New alert" drops "empty list": the empty list no longer offers
  it (FEAT-0999)

## Acceptance criteria

- [x] The glossary exists once, in `docs/alert-glossary.md`
- [x] `docs/README.md` lists it
- [x] FEAT-0991 links to it and no longer repeats the table
- [x] `npm run backlog:check` passes

## Out of scope

- Changing any term or any string in `de.json` / `en.json`

## Open questions

None.

## Links

- [FEAT-0991](FEAT-0991-alert-composer-and-desk-wording.md)
- [FEAT-0999](FEAT-0999-automation-desk-empty-states-offer-each-action-once.md)
- `docs/alert-glossary.md`
