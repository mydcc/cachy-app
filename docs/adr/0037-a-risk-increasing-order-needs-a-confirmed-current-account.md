# ADR-0037: A risk-increasing order needs a confirmed, current account; a risk-reducing one never waits for it

- **Status:** Proposed
- **Date:** 2026-12-15
- **Deciders:** Account holder

## Context

Three decisions about missing account data already live in the code, and they
do not agree with each other:

- IDEA-0563 settled "warn, don't block" for an open whose balance is absent:
  the skip is recorded as `availableMarginUnmeasured`, the panel hints that
  the venue decides, and the worst case was argued to be a venue reject.
- BUG-0947 then implemented `checkBalanceBasis` in
  `src/services/orderGate.ts`, refusing a manual live open or add that is not
  sized against a balance confirmed under the current session, and recorded
  that this "lifts IDEA-0563 for manual live opens" — in a code comment, with
  no ADR. Bot orders were exempted in the same breath, because a background
  tab throttles the 5 s balance poll and would otherwise stall a running bot.
- `checkMargin` still states that the balance carries no freshness limit
  (leverage and margin mode have `MAX_ACCOUNT_STATE_AGE_MS` = 60 s): a
  stale-high balance approves and only the venue's reject saves the trader.
  Positions and open orders have no freshness stamp reaching the gate at
  all, so nothing distinguishes "the venue holds no position" from "no read
  has landed since the switch".

On top of that, two risk-increasing paths are unclassified:
quantity-increasing modifies are not measured against the balance at all
(IDEA-0566), and moving a stop away from the entry grows the loss bound
without any rule naming it risk-increasing (BUG-0567 already refuses a
quantity-shrinking modify whose stop widens past the ceiling, but the
general classification does not exist).

The money question decides every one of these the same way: an order that
can grow exposure sized against the wrong account, the wrong venue, or a
stale-high balance is worse than a refused order. An order that reduces
exposure refused for the same reason is worse still — it can trap a position
during exactly the outage in which closing matters.

## Decision

1. **Classification is by resulting exposure, not by intent name.**
   - _Risk-increasing:_ an open, an add, a grid or bot entry, a modify that
     increases quantity, and moving a stop away from the entry (the loss
     bound grows). Placing the first stop on a new position belongs to the
     open that creates it.
   - _Risk-reducing or neutral:_ a close, a reduce-only order, a cancel,
     placing or narrowing a stop on an existing position, and take-profit
     changes (the loss bound does not move).
2. **A risk-increasing live order requires a confirmed, current account.**
   - _Confirmed:_ balance, positions and open orders were read under the
     current `accountEpoch` — same account, same venue, same mode. An
     empty positions or plans list counts as proof only when a successful
     read under the current epoch returned it; an untouched store proves
     nothing.
   - _Current:_ each of balance, positions and open orders is at most
     **15 s** old at verify time — three missed 5 s reconciliations. The
     existing 60 s limit for leverage and margin mode is unchanged by this
     ADR.
   - WebSocket push is the primary source where the venue provides it;
     the 5 s REST reconciliation is the backstop. Push and REST
     disagreeing means the account is unconfirmed until they agree again.
3. **A risk-reducing order is never refused for a missing, stale or
   divergent account.** The venue stays the authority; its reject is
   visible, a gate refusal could trap the exposure.
4. **Every absent, stale or divergent input is visible.** The refusal names
   the input and its age; no check is silently skipped. IDEA-0563's
   audit-visible principle survives; its warn-don't-block outcome does not,
   for the cases rule 2 covers.
5. **Bots keep their exemption until push-based AccountSync exists.** A
   background tab throttles polling, so bot entries cannot yet rely on
   currency. From the moment AccountSync confirms independently of the
   poll, bot entries are risk-increasing under rule 2 like any other.
6. **Paper mode is exempt.** The simulator is the account; there is no
   remote read to be stale against.
7. **Rollout is shadow-first, per venue.** AccountSync (FEAT-0967 Bitunix,
   FEAT-0968 Bitget) first logs what it _would_ refuse and where push and
   REST diverge, without refusing anything new. Enforcement of the new
   currency and divergence rules starts only after that evidence is
   reviewed. (Refusing a manual live open without a confirmed balance
   already ships via BUG-0947 and is not rolled back.)
8. **The typed-budget rule from BUG-0947 is unchanged:** a smaller manual
   account size is allowed, one above the confirmed basis is refused.

## Consequences

### What this enables

- One definition of "confirmed, current" shared by the order gate, the
  panel, live grids and bots, instead of three partial rules.
- Positions and open orders gain the freshness stamp the balance already
  has (`#snapshotAt` in `src/stores/account.svelte.ts`), so "no position"
  becomes a fact instead of a default.
- IDEA-0566 (quantity-increasing modifies) and the stop-widening case fall
  under one classification instead of needing their own money rules.
- Shadow mode quantifies push/REST divergence before it can refuse an
  order anyone relies on.

### What this costs

- Opens are refused during outages and at fresh load until the first sync
  lands. The cost is availability and missed entries, never exposure.
- AccountSync must prove channel completeness per venue (balance,
  positions, plans/open orders) before enforcement; that is weeks of
  shadow evidence for Bitunix, days for Bitget behind it.
- Until push-based sync exists, bots remain the one path that can open
  against an unconfirmed balance — a named, time-boxed exception.

### What is now forbidden

- Submitting a risk-increasing order sized or checked against a balance,
  position set or open-order set that is older than 15 s, or read under a
  previous `accountEpoch`, account, venue or mode.
- Refusing a close, reduce-only order, cancel, stop placement/narrowing
  or take-profit change on sync grounds (missing, stale or divergent
  account data).
- Treating an empty positions/plans store as proof that none exist,
  unless a successful read under the current epoch returned empty.
- Bridging a push/REST divergence by guessing a fill, a balance or a
  price.
- Extending the bot exemption beyond push-based AccountSync without an
  amendment to this ADR.
- Silently skipping a currency or confirmation check: the audit trail
  (`checked` / refusal reason) must name the input that was absent, stale
  or divergent.

## Alternatives considered

- **Keep IDEA-0563 (warn, don't block) for every open.** Rejected: its
  "worst case is a venue reject" argument does not survive a venue or
  account switch, where the size can come from another account entirely
  (BUG-0947's symptoms), nor a stale-high balance, which approves an
  oversized order the trader believes was checked.
- **Block everything while unconfirmed, closes included.** Rejected: a
  refused close during an outage can leave exposure unbounded. That cost
  ("unprotected exposure") needs a human decision, and the decision here
  is that protection outranks entry availability in both directions.
- **Refresh the account at submit time (IDEA-0563 option 2).** Rejected
  for now: it adds latency and a new failure mode at the exact moment of
  submission, and gives bots and grids no continuous currency. The 5 s
  reconciliation plus the 15 s window covers the manual case without it;
  submit-time refresh can return as an AccountSync detail if shadow data
  shows the window refusing too often.
- **A 60 s currency window, like leverage.** Rejected: a stale-high
  balance would approve oversized orders for up to a minute. 15 s still
  tolerates three missed reconciliations (throttled tab, slow venue)
  while bounding the stale-high window tightly.
- **Include bots immediately.** Rejected until push-based sync: the poll
  is throttled in background tabs, so a running bot would stall on a
  timer it cannot control. The exemption ends with AccountSync, not with
  a date.
- **Let the venue decide everything.** Rejected: that is the pre-BUG-0947
  state for crosses-session sizing, and it makes the gate's audit trail
  claim checks that never happened.
