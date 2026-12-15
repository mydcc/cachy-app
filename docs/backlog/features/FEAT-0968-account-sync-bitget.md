---
id: FEAT-0968
title: Extend AccountSync to Bitget under ADR-0037
type: feature
status: ready
priority: P2
milestone: none
editions: [community, pro, private]
area: execution
data_class: A
adr: ADR-0037
depends_on: [FEAT-0967]
---

# FEAT-0968 — Extend AccountSync to Bitget under ADR-0037

## Problem

ADR-0037's confirmed/current rule and the AccountSync owner are built for
Bitunix first (FEAT-0967). Bitget has its own account channels and its own
field mapping (BUG-0001 showed how silently a mismatch can pass), so the
same rule needs a Bitget-shaped source before it can cover Bitget orders.

## Proposal

- Feed the AccountSync owner from the Bitget private WebSocket account
  channels, with the 5 s REST reconciliation as backstop, exactly as
  FEAT-0967 does for Bitunix.
- Shadow mode first, on the Bitget source: divergence and would-refuse
  logging (local only, Class A), no new refusals.
- Enforce ADR-0037 rule 2 for Bitget after its shadow evidence is
  reviewed; the bot exemption for Bitget bot entries ends at the same
  moment.
- Prove the field mapping end-to-end (the BUG-0001 lesson): a channel
  payload must land in the fields the gate actually reads.

## Acceptance criteria

- [ ] Bitget push fills balance, positions and open orders with read
      stamps under the current `accountEpoch`; a switch invalidates all.
- [ ] Test: a Bitget channel update changes the exact store fields the
      gate reads (RED if the mapping names drift again).
- [ ] Shadow report for Bitget reviewed; enforcement switched on only
      after, with the promotion criteria recorded in this item.
- [ ] Test: risk-increasing Bitget intent refused when stale/divergent
      under ADR-0037; risk-reducing intents never refused on sync grounds.
- [ ] 👤 Human review before enforcement (execution path, sizing basis).

## Out of scope

- Bitunix AccountSync — FEAT-0967.
- Classic-account support (ADR-0023: Bitget is UTA only).
- Any change to ADR-0037's windows or classification.

## Open questions

- None blocking the start; the promotion threshold follows the Bitget
  shadow evidence, as in FEAT-0967.

## Links

- ADR-0037, FEAT-0967 (the owner and pattern this extends), BUG-0001
  (Bitget WS field mismatch), ADR-0023 (UTA only)
