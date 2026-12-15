# ADR-0035: Bracket prices round towards the entry, entry prices are never moved

- **Status:** Accepted
- **Date:** 2026-12-13
- **Deciders:** Account holder, implementation by Claude

## Context

A Bitunix bracket order was rejected with `10002 Parameter error`; the
request carried `slPrice: "57.800857142857142857"` on a symbol whose price
precision is 2 (`docs/backlog/bugs/BUG-0953-…`). The stop came from the ATR
formula (`entry ± atr × multiplier`) and was never rounded. `10002` names no
parameter, so the precision link is inferred, not proven.

The calculator sizes the position from the stop distance. If rounding happens
after sizing, the size, the displayed figures, the order gate and the wire
carry different prices. If rounding moves the stop away from the entry, the
distance — and with a locked position size, the risk — grows silently.

## Decision

1. Stop and take-profit prices are rounded to the symbol's decimal precision
   (`quotePrecision`) **before** sizing, so size, display, order gate and wire
   carry one number.
2. Rounding direction is **towards the entry**: a long stop rounds up, a long
   target down; a short stop rounds down, a short target up. The distance can
   only shrink, never grow.
3. The rounded values are written back into the trade form, because the
   staleness gate compares calculation and form and would otherwise refuse
   every submit.
4. A **limit or trigger entry price is never rounded silently**. If it carries
   more decimals than the venue allows, the calculator refuses and names the
   price and the allowed decimals. Moving a limit changes its fill
   probability; that is the trader's decision, not the calculator's.
5. Without `quotePrecision` nothing orderable is emitted. Without
   `symbolMeta` the calculator refuses (`BUG-0501`).
6. A take-profit that would round below the smallest price step refuses the
   calculation instead of being written as 0 or kept at an unrepresentable
   value.

## Consequences

### What this enables

- Every bracket price that leaves the calculator is representable at the
  venue, including manual stops and user-entered targets.
- A locked position size cannot derive a larger risk than displayed.
- The form and the calculation cannot disagree after a rounding step.

### What this costs

- Rounded targets can pay slightly less than the typed level. That is the
  conservative direction and is visible before submission.
- A limit price with too many decimals now blocks the calculation until the
  trader rounds it. Refusal is intentional.
- The write-back schedules one extra calculation run; it is idempotent.

### What is now forbidden

- Sending a bracket price finer than the symbol's `quotePrecision`.
- Rounding a bracket price away from the entry.
- Rounding a limit/trigger entry price to make it fit.
- Emitting an orderable size when the price precision is unknown.

## Alternatives considered

- **Round only at the wire.** Rejected: the order gate recomputes the size from
  the displayed values and would compare a different price than the one sent.
- **Round after sizing.** Rejected: the sized risk no longer matches the sent
  stop when a locked size disables re-sizing.
- **Round half-up (the usual convention).** Rejected: it can move the stop away
  from the entry, increasing the loss beyond what was sized.
- **Truncate the entry price.** Rejected: changes fill probability without the
  trader deciding.
- **Fall back to a guessed precision (2/4/20).** Rejected: a guess that is too
  fine is rejected by the venue; too coarse moves the price.
