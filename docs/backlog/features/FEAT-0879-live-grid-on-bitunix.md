---
id: FEAT-0879
title: Run a grid on a Bitunix account inside the trader's own limits
type: feature
status: specced
priority: P2
milestone: none
editions: [community, pro, private]
area: execution
data_class: A
adr: ADR-0031
depends_on: [FEAT-0011, FEAT-0013, FEAT-0819, FEAT-0876]
size: XL
---

# FEAT-0879 — Run a grid on a Bitunix account inside the trader's own limits

## Problem

A grid runs only on the paper account (ADR-0027 point 6). A trader who has
tested a grid there cannot run the same document on their Bitunix account.

## Proposal

Implement [ADR-0031](../../adr/0031-a-live-grid-trades-one-account-inside-the-traders-own-limits.md)
in stages, each its own PR with human review:

1. **Settings.** Two new limits beside FEAT-0013's: maximum budget per live
   grid and across all live grids. A "live grids" opt-in, off by default.
   A pure readiness check names every unset limit. No live path yet.
2. **Binding and refusals.** `send` grids validate in the core; the account id
   is stored beside the document at confirmation. Start, arming and resume
   refuse with a named reason: opt-in off, a limit unset, budget above a
   limit, leverage above the limit, venue not Bitunix, account not executing.
3. **Venue runtime.** A live `GridRuntimeEnv`: placement through the trade
   service and the gate (`POST_ONLY` openings, reduce-only closes), fills from
   the private `order` channel, REST reconciliation before any placement after
   a gap, restart or refusal; an unaccounted order halts placements.
4. **Surfaces.** Live start confirmation naming account, budget and limits;
   the bot lists show live grids only under their account (ADR-0028).

## Acceptance criteria

- [ ] A live start with any ADR-0031 decision 5 limit unset is refused, and
      the refusal names it; a test per limit
- [ ] No default value ships for any of those limits
- [ ] A grid budget above the per-grid limit, or one that would take all live
      grids above the total, is refused at start and at resume
- [ ] Every live grid order passes `orderGate`, proven by a test that adds a
      bypassing path and fails
- [ ] The kill switch stops new openings mid-run and lets closes and cancels
      through, without unwinding the position
- [ ] The account id is stored beside the document; the hash does not move
- [ ] After a socket gap or restart, nothing is placed before reconciliation;
      a test drops the socket mid-run
- [ ] A partial fill books exactly its size
- [ ] An order the runtime cannot account for halts placements and is not
      cancelled or adopted
- [ ] Openings are `POST_ONLY`, closes reduce-only
- [ ] A non-Bitunix live grid is refused with a named reason
- [ ] German and English strings
- [ ] Live grid state never leaves the device

## Out of scope

- Bitget and other venues (own item once Bitunix is proven).
- An agent that chooses grids (FEAT-0035).
- Changing paper behaviour.

## Links

- [ADR-0027](../../adr/0027-a-grid-bot-owns-an-order-set-and-its-position.md)
- [ADR-0028](../../adr/0028-a-bot-executes-against-one-account.md)
- [`FEAT-0013`](FEAT-0013-risk-limits-and-kill-switch.md)
- [`FEAT-0035`](FEAT-0035-autonomous-execution-agent.md)
