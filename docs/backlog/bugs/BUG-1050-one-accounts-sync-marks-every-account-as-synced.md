---
id: BUG-1050
title: "Syncing one account marks the day as measured for every account"
type: bug
status: done
assignee: opencode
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

**Decided by the owner, 2026-12-26:** the trader chooses with a switch in the
risk settings whether the daily-loss limit covers all accounts together or each
account on its own.

- The default is all accounts together, as today. An unreadable or missing
  setting counts as that too, because it is the stricter reading.
- Per account, only the entries and the sync of the account that would execute
  the order count.
- Switching to per account can free an account that the shared limit had
  blocked. The switch says so and asks for confirmation.
- Entries without an account count for every account. Entries of a removed account
  count in the shared limit with the results they have, but no new sync is
  demanded for them, because none is possible. The trader is told.

## Acceptance criteria

- [x] A test with two accounts and one sync leaves the day unmeasured and fails without the fix
- [x] The old single time stamp counts for no account after the update, so a new sync is asked for
- [x] Entries of a removed account, or without an account, do not block trading forever
- [x] With one account nothing changes after the next sync
- [x] The switch exists, survives a reload, and starts as "all accounts together"
- [x] A missing or unreadable setting is treated as all accounts together
- [x] Per account, a loss on account B does not block account A, and a missing sync of B does not either; together, both do
- [x] Loosening the limit through the switch needs a confirmation
- [x] An entry without an account counts for every account
- [x] The refusal names the account
- [x] New texts exist in German and English

## Done

The stamp is kept per account and the switch is in the risk settings, on branch
`fix/bug-1050-per-account-sync-mark`. The single stamp stored before counts for
no account. The automatic kill switch reads the same assessment, so per account it
measures the account that would send the order; once engaged it still blocks
every account.

## Out of scope

Unresolved open entries ([BUG-1047](BUG-1047-synced-open-position-never-closes-in-the-journal.md)).
