---
id: BUG-1007
title: Account switch racing a Bitunix close can mix state from two accounts
type: bug
status: specced
priority: P2
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: none
depends_on: [BUG-1001]
---

# BUG-1007 — Account switch racing a Bitunix close can mix state from two accounts

## Symptom

If the active account, credentials, provider or paper/live setting
changes while a Bitunix close is being prepared — between the position
read, the mode resolution (including the one-shot fresh refresh), and
the gate/dispatch — the close can mix state from two accounts: the
position comes from account A while the refreshed account position mode
is read under account B (or the reverse). No incident has been
observed; this is derived from the code.

## Evidence

**Derived** — PR #5080 review finding H, grounded in the code at HEAD:

- `src/services/trade/closePosition.ts` reads the position first via
  `ports.ensurePositionFreshness(...)`, then calls
  `resolveClosePositionModeFresh(...)` with
  `ports.accountPositionMode()` and the refresh callback
  `() => ports.refreshAccountPositionMode()`.
- `src/services/trade/flashClose.ts` has the same
  position-then-mode sequence.
- `src/services/tradeService.ts` wires that refresh to
  `fetchPositionMode()` (`TradeService.fetchPositionMode`), which reads
  the mode for whichever account is active when it resolves.
- `src/services/trade/gridOrder.ts` resolves the close-leg mode
  synchronously from `ports.positionModeOf(positionId)` /
  `accountPositionMode()` with no fresh read.
- The gate's `checkCloseAndIdentity` validates the payload against the
  `displayed` state built when the request is submitted; the provenance
  checks (`OrderGate.checkProvenance` / `checkAccountIdentity`, and
  `assertGatePass` comparing recorded pass vs transport context) bound
  an account switch between approval and transmission to a refusal, but
  do not bind the earlier mode-resolution read to the account identity
  that the subsequent close names.

The existing provenance checks may already turn a mid-resolution switch
into a refusal for some lanes; before adding a guard, prove which lane
and switch window escapes them with a failing test (see AC1), or record
that the lane is already refusal-only and keep a regression pin.

## Cause

Mode resolution and the close payload are not tied to one captured
account identity; a switch between the position read, mode refresh and
dispatch can resolve the mode against a different account than the
position.

## Fix

- Capture the account identity (provider, account id/fingerprint and
  active-mode epoch as available) before the position read, thread it
  through the mode resolution/refresh, and verify it is unchanged
  before building/dispatching the close (dialog, flash-close and grid
  close leg).
- On any change, refuse before send (`OrderRefusedError`, translated)
  rather than rebuilding against the new account.
- Reuse the gate's existing pass/provenance check where possible;
  state the exact check added per lane. Do not weaken or duplicate the
  provenance gates.

## Acceptance criteria

- [ ] Dialog lane test: account identity/epoch changes during the fresh
      mode refresh (refresh resolves under another account) → close
      refuses before any transport/`gatedRequest` call and no mixed
      payload is sent; fails without the identity binding when the
      current code would resolve/send
- [ ] Flash-close lane test: same switch window → refuses before send
- [ ] Grid close-leg test: account switch between position-mode lookup
      and submit → refuses at the named guard; fails if the guard is
      reverted
- [ ] If a lane is already refusal-only via existing provenance on the
      reproduced scenario, that scenario is pinned as a regression test
      and no duplicate guard is added; the item says which lanes got a
      new guard and which were already covered
- [ ] Normal same-account closes still pass all BUG-1001 tests

## Out of scope

- Non-close orders' provenance checks.
- The payload-claimed mode reconciliation itself (BUG-1005).

## Links

- BUG-1001 — close lanes and fresh-mode refresh
- BUG-1005 — gate/server trust in the payload-claimed mode
- PR #5080 review finding H (derived from the code above; no GitHub
  review comment exists for that PR)
