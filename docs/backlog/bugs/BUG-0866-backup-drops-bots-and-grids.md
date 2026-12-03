---
id: BUG-0866
title: A backup restores the paper book but not the bots and grids that own its orders
type: bug
status: done
priority: P2
milestone: none
editions: [community, pro, private]
area: alerts
data_class: none
adr: none
depends_on: []
assignee: opencode
branch: fix/backup-bots-and-grids
shipped: unreleased
---

# BUG-0866 — A backup restores the paper book but not the bots and grids that own its orders

## Symptom

After a restore, the bots and grids are gone. The paper book comes back with
their resting orders and positions, which are still stamped with a bot id
that no longer exists. So a grid's orders keep resting with nobody to stop
them, and its position cannot be closed by the grid.

## Evidence

**Demonstrated.** The backup file of 2026-12-03 carried the sections
`settings`, `journal`, `tradeState`, `paperTrading` and `orderAudit`. Its paper
book held fills attributed to two grids, but no section held the grids
themselves, their runtime state or any rule. Three cases in
`src/services/backupService.test.ts` (`BUG-0866 …`) fail without the fix: the
section-to-key map, the export/restore round trip, and the shape check for a
malformed grid list.

## Cause

`getBackupPayload` and `restoreFromBackup` list their sections by hand.
`cachy_rules_v1`, `cachy_rule_state_v1`, `cachy_rule_origin_v1`,
`cachy_grids_v1` and `cachy_grid_state_v1` were added after that list and
never joined it.

## Fix

Five new sections (`rules`, `ruleState`, `ruleOrigin`, `grids`, `gridState`)
are exported and restored. Each is checked for the shape its store reader
accepts (list or keyed object). `BACKUP_VERSION` goes to 5. A current-version
restore replaces the stores, and an older backup leaves them alone, as
BUG-0621 decided. The keys are literal strings, pinned to the stores' own
constants by a test, so the backup service does not join the alert engine's
import cycle.

## Acceptance criteria

- [x] A test reproduces the defect and fails without the fix
- [x] The test passes with the fix
- [x] Rules, rule state, rule origin, grids and grid state survive a backup round trip
- [x] A malformed section is rejected by name, and nothing is written
- [x] A backup from before version 5 does not wipe the bot stores

## Out of scope

- The shadow ledger, the bot guard log and the legacy alert store: these are
  diagnostic history or migration input, not state anything owns.
- Re-validating rule and grid documents against their schemas at restore.
  The stores' own readers already fail closed on what they cannot parse.

## Links

- Related: BUG-0621 (a current-version restore replaces every section)
