---
id: BUG-1050
title: "Syncing one account marks the day as measured for every account"
type: bug
status: specced
priority: P1
milestone: none
editions: [community, pro, private]
area: journal
data_class: A
adr: none
depends_on: [BUG-1047]
---

# BUG-1050 — Syncing one account marks the day as measured for every account

## Symptom

With two accounts, a sync of account A lets the daily-loss limit treat account
B's trades as up to date too.

## Evidence

**Derived** from the code, not reproduced: `lastHistorySyncAt`
(`src/stores/riskLimits.svelte.ts`) is one time stamp without an account.
`assessDailyLoss` (`src/services/rmsService.ts`) reads the entries of all
accounts and checks them against that one stamp.

## Money consequence

A loss on account B that was never synced is missing, while the limit reports
the day as measured. The trader can trade on past their own limit. Traders with
one account are not affected.

## Fix

Store the time of the last complete sync per account. The day is measured only if
every account with synced entries that could belong to today has been synced
today. The refusal names the account.

**Open, owner decides before release:** whether the daily-loss limit covers all
accounts together, as today, or each on its own. The same decision has to say how
entries of a removed account and old entries without an account count.

## Acceptance criteria

- [ ] A test with two accounts and one sync leaves the day unmeasured and fails without the fix
- [ ] The old single time stamp counts for no account after the update, so a new sync is asked for
- [ ] Entries of a removed account, or without an account, do not block trading forever
- [ ] With one account nothing changes after the next sync
- [ ] The refusal names the account, in German and English

## Out of scope

Unresolved open entries ([BUG-1047](BUG-1047-synced-open-position-never-closes-in-the-journal.md)).
