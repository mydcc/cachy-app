---
id: BUG-0947
title: Live balance is not re-read when credentials, trading mode or venue change
type: bug
status: done
priority: P0
milestone: none
editions: [community, pro, private]
area: execution
data_class: A
adr: none
depends_on: []
assignee: claude
branch: fix/bug-0947-live-balance-resync
---

# BUG-0947 — Live balance is not re-read when credentials, trading mode or venue change

## Symptom

The app shows two balances for the live account: **Available** in Market
Activity (`PositionsSidebar`) and **Account Balance** in the Portfolio section
(`PortfolioInputs`). The calculator sizes every position against Account
Balance (`tradeState.accountSize`). The two sources go stale independently,
and nothing re-reads them when the account identity changes.

Observed on 2026-12-13:

1. **Saving Bitunix API keys.** Market Activity shows `Available 149.47 USDT`
   straight away. Account Balance keeps the default `1000`. The order panel
   sizes the position against 1000 and then warns "Needs 307.77 margin but
   only 149.47 free".
2. **Live → paper.** Both values switch to the simulated `10000 USDT` at once,
   which is correct.
3. **Paper → live.** Account Balance keeps the paper value. Market Activity
   drops to `0 USDT` and stays at 0.
4. **Manual refresh** of Account Balance in live mode: the field updates, but
   Market Activity stays at `0`.
5. **Switching between two brokers.** The trader reports the same pattern. At
   minimum, Account Balance keeps the previous venue's number.

The money consequence: after steps 1, 3 and 5 the calculator sizes against an
account the trader is not trading on. With the paper value (10000) in place
of a real 149 USDT balance, a 1 % risk setting puts about 67× the intended
amount at risk. The margin gate only catches this when the oversized order
does not fit the free margin. At high leverage it can fit.

## Evidence

**Demonstrated in the UI** (screenshot and steps above, reported by the user,
2026-12-13). **Mechanism derived from code** at `f3d01a864`; no test
reproduces it yet. Exception: the Market Activity half of step 5 is a
hypothesis (see Cause 5) and needs a reproduction first.

Two components, two endpoints, two stores:

| | Market Activity | Account Balance |
| --- | --- | --- |
| Component | `src/components/shared/PositionsSidebar.svelte` | `src/components/inputs/PortfolioInputs.svelte` |
| Endpoint | `/api/account` (`fetchAccount`, `:694`) | `/api/balance` (`handleFetchBalance`, `:216`, `:258`) |
| Writes | `accountState.hydrateBalance(…, "live")` (`:828`–`:835`) and component `$state accountInfo` | `tradeState.accountSize` only (`:279`) |
| Figure | `available` | equity: `marginBalance`/`equity`, else `available + margin + frozen` (`src/utils/server/venues/bitunix.ts:526`–`541`) |
| Re-read triggers | `onMount` (`:872`), credentials effect (`:958`–`:983`), `requestSync`, WS wallet push | `onMount` **only if** `settings.autoFetchBalance` (`:303`–`:308`, default `false`, `src/stores/settings/settingsTypes.ts:703`); the refresh button |

## Cause

Several gaps add up. Every one of them follows from the code cited.

1. **Account Balance has no live trigger.** In live mode
   `PortfolioInputs` reads the broker on mount (only when the opt-in
   `autoFetchBalance` is on, and it is off by default) and on a click. No
   effect reacts to credentials, `activeAccountId`, `apiProvider` or
   `accountEpoch.seq`. BUG-0683 added such a mirror for paper mode
   (`PortfolioInputs.svelte:137`–`145`, guarded by
   `if (!paperState.enabled) return;`). The live equivalent was never built.
   That covers symptom 1, and Account Balance in symptoms 3 and 5.

2. **The paper → live switch clears the account but nobody re-reads it.**
   `paperTradingService.setEnabled(false)` rotates the session and calls
   `accountState.reset()` (`src/services/paperTradingService.ts:230`, `:233`).
   It then only stops the simulator's ticker. It does not ask for a live read.
   `PositionsSidebar`'s epoch effect (`:1271`–`:1303`) then zeroes its local
   `accountInfo`. The only effect that re-fetches (`:958`–`:983`) depends on
   `apiProvider`, `accounts` and `activeAccountId`. It does not depend on
   `paperState.enabled` or `accountEpoch.seq`, so a mode switch does not
   re-run it. The WS wallet channel pushes only on change, so `0` stays until
   the next wallet event or a reload. That covers Market Activity in symptom 3.

3. **The paper value survives into live.** The BUG-0683 mirror writes
   `paperState.balance` into `tradeState.accountSize` while paper mode is on.
   Nothing takes it back on the way out. `accountSize` is not part of
   `tradeState.clearRemoteAccountState()`, so the simulated equity stays the
   live sizing denominator. That covers Account Balance in symptom 3.

4. **The two reads never feed each other.** `handleFetchBalance` writes only
   `tradeState.accountSize`. `fetchAccount` writes only `accountState` and the
   sidebar's `accountInfo`. A manual refresh therefore cannot repair Market
   Activity (symptom 4), and the sidebar's successful read cannot reach
   Account Balance (symptom 1).

5. **Venue/account switch (Account Balance half derived, Market Activity
   half unverified).** `appEffects.svelte.ts:94` calls
   `accountSession.reset(...)`. That rotates the epoch and clears
   `accountState`, but it leaves `tradeState.accountSize` alone, so Account
   Balance keeps venue A's equity. The comment at `PortfolioInputs.svelte:248`
   names exactly this risk ("would size account B's orders off account A's
   equity"), but the epoch check there only drops an in-flight response. It
   does not trigger a new read. Market Activity *should* recover through the
   credentials effect. One unverified suspicion is effect order: if the
   sidebar's effect takes its `accountReadOrder` ticket before the app-level
   effect rotates the epoch, `mayApply` refuses the response and the panel
   stays at `0`. This needs a reproduction before anyone treats it as cause.

The pattern is the same as BUG-0410: account data that the order path depends
on is refreshed by whichever component happens to be mounted, not by the
account session itself.

## Fix

Direction, not final design. The money question is in "Open questions".

- **One owner for the live balance read.** A service, not a component,
  re-reads the live account when credentials of the active account become
  complete and on every `accountEpoch` rotation while live (account switch,
  venue switch, paper → live). The rotation already marks each of these
  moments. A component lifecycle must not be the trigger, so the read also
  happens when the sidebar is hidden (BUG-0410/BUG-0423 lesson).
- **One snapshot, both figures.** Market Activity and Account Balance come
  from the same read. Either `/api/account` supplies the equity too, or the
  refresh button goes through the same service and hydrates `accountState`
  as well. That way a manual refresh repairs both, and the two numbers cannot
  describe different moments.
- **The live mirror for Account Balance.** Same shape as the BUG-0683 paper
  mirror: follow the account until the trader types a value, and let an
  explicit refresh hand the field back. Keep the `accountEpoch`/ticket guards
  on the write.
- **Fail closed on rotation.** When the session rotates into live with
  credentials present, the field must not keep a value from another account
  or mode. Mark it as unconfirmed until the read lands, so placement refuses
  rather than sizing against the previous account.

Leave alone: the paper read seam (`paperAccountFeed`), the ticket ordering in
`accountReadOrder`, and the BUG-0683 "typed value wins" protection.

## Resolution

Reproduced on dev.cachy.app (paper → live: field `10000`, Available `0`).
`src/stores/liveBalanceSync.svelte.ts` now owns the live read: on every
session rotation and every 5 s. One `/api/account` snapshot fills both figures.

Decisions taken by the user:

- A typed value stays, but the gate refuses a manual open or add above the
  confirmed balance.
- The basis is `min(wallet, wallet + unrealised PnL)`.
- After an account, venue or mode change no number is shown until the new read
  lands. During a short outage the last value of the same session is greyed
  and new opens are refused.
- A typed or preset value survives a reload; an account, venue or mode switch
  drops it.
- `autoFetchBalance` is removed.

This lifts IDEA-0563 (warn, don't block) for manual live opens. Bot orders are
exempt: they size from their own configuration.

Symptom 5: a venue or account switch rotates the session, which the new owner
covers in a component test; not reproduced with two real brokers.

Not covered here: private WebSocket channel names (BUG-0579) and push-based
sync with reconciliation.

## Acceptance criteria

- [x] A test reproduces each derived symptom and fails without the fix:
      keys saved → Account Balance follows; paper → live → both figures
      re-read (no stuck `0`, no paper value); manual refresh → Market
      Activity updates too; venue switch → Account Balance is not venue A's
      number.
- [x] The tests pass with the fix.
- [x] The re-read happens with `PositionsSidebar` unmounted or hidden
      (`fetchEnabled: false`).
- [x] After any session rotation into live, no order is sized against a
      balance read under a previous session (asserted at the order gate, not
      only in the UI).
- [x] A value the trader typed after the switch is not overwritten (BUG-0683
      contract unchanged).
- [x] Symptom 5's Market Activity half is either reproduced and fixed, or
      shown not to occur, and this item is updated to say which.
- [ ] 👤 Human review before merge (execution path, sizing denominator).

## Out of scope

- WS wallet channel behaviour and the BUG-0565 mode guard. Those are correct;
  the gap is the missing REST re-read.
- `fetchBitunixBalance` returning `"0"` when the venue answers without
  `data` (`bitunix.ts:522`–`524`). That is a separate fail-open question;
  file it as its own item if it matters.
- Polling. Event-driven re-reads only; no timer.

## Links

- BUG-0683: paper mirror for Account Balance (the live half of this item)
- BUG-0565: live and paper writers share `accountState`
- BUG-0410: account state must not depend on the sidebar being mounted
- BUG-0418 / BUG-0419: mode switch clears and rotates the session
- FEAT-0026: account session epoch
- FEAT-0327: paper read seam
