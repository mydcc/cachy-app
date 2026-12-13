---
id: FEAT-0952
title: "Re-audit and control the Bitunix and Bitget API doc mirrors against live vendor behaviour"
type: feature
status: specced
priority: P1
area: docs
created: "2026-12-13"
milestone: none
editions: ["community", "pro", "private"]
data_class: none
adr: none
depends_on: []
---

# Control both venue doc mirrors against live behaviour, not just vendor pages

## Problem

`docs/bitunix-api/` and `docs/bitget-api/` are Cachy's local mirrors of the
vendor API references. Code cites them as wire-format truth (BUG-0001: never
guess an exchange's wire format). Two findings on 2026-12-13 show the mirrors
are not controlled enough for that role:

1. **Bitunix `wallet` vs `balance` (BUG-0579).** The mirror recorded the
   private balance channel as `wallet`; the vendor page says `balance`. A
   credentialed live check (1 USDT Futures→Spot transfer by the account
   holder, no order) produced a push with `ch: "balance"` — the vendor was
   right, the mirror and the code were wrong, and no balance push could ever
   arrive on the subscribed name. The mirror had silently "repaired" the
   vendor page to match the code, and the code cited the mirror: a circle
   with no observation of the venue in it.
2. **Bitunix login reply shape (same session).** The venue answers
   `{op:"login", data:{nonce, result:true}}`; no mirror page documents a
   login *reply* at all, and the code was waiting for `{event:"login", …}`.
   Private subscriptions were therefore never sent. A mirror that documents
   requests but not replies leaves exactly this class of defect invisible.

The Bitget mirror (FEAT-0525, done) has the same structure and the same
exposure: `12_doc_defects.md` exists there too, but nothing re-checks either
mirror on a schedule, and neither mirror's claims are systematically traced
to (a) live vendor pages, (b) a credentialed live frame, or (c) the consuming
code. FEAT-0578 audited the Bitunix mirror once (2026-09-28); BUG-0579 proves
a one-off audit is not control.

## Evidence

- *Demonstrated* — BUG-0579 live frames, 2026-12-13: login reply
  `{op:"login", data:{nonce, result:true}}` (also an initial
  `{op:"connect", data:{result:true}}`), and after a 1 USDT
  Futures→Spot transfer a push
  `{ch:"balance", ts, data:{coin, available, frozen, isolationFrozen,
  crossFrozen, margin, isolationMargin, crossMargin, expMoney}}`, with the
  UI available balance moving by exactly −1.0 USDT. Recorded in BUG-0579.
- *Demonstrated* — the mirror dispute was already documented as unresolved
  in `docs/bitunix-api/08_websocket.md` (Balance Channel) and
  `12_doc_defects.md` ("Two private channel names") since FEAT-0578, i.e.
  the defect was known-as-unverified for ~2.5 months while code trusted it.
- *Derived* — the same unverified pattern applies to every wire claim in
  both mirrors that rests only on transcription: channel names, reply
  envelopes, enum values, field types/units (cf. the kline `decimal` vs
  `string` repair in FEAT-0578), and signing prehashes (both mirrors carry
  mutually contradictory prehash pages, see Bitunix `12_doc_defects.md`).

## Scope

For **both** `docs/bitunix-api/` and `docs/bitget-api/`:

1. **Claim-by-claim control pass.** Every normative wire claim (channel
   names, request/reply envelopes incl. login/connect replies, field names,
   types and units, enums, error codes, signing inputs) gets a provenance
   tag resolved to exactly one of: live vendor page (URL + crawl date),
   credentialed live frame (date + how it was triggered, no secrets, no
   orders), or consuming code (file:line) — and the tag is recorded in the
   mirror or its `12_doc_defects.md` quarantine.
2. **Corrections marked, never silent.** Any change to a transcribed value
   carries an explicit correction note (house rule from FEAT-0578), in both
   mirrors, including the `wallet`→`balance` correction (lands with the
   BUG-0579 fix; this item verifies it stayed correct).
3. **Reply shapes documented.** Login/connect/subscribe replies and error
   envelopes for the private sockets of both venues are documented from
   observed frames where obtainable without orders; where not obtainable,
   marked unverified rather than inferred from other venues.
4. **BUG-0579 open point `tp_sl` vs `tpsl` — DONE 2026-12-13 (protocol
   A).** The account holder opened a small SOL position with a TP
   bracket directly on Bitunix (Cachy's order path rejected every
   attempt — BUG-0953); the venue pushed `{ch:"tpsl", data:{event:
   "CREATE", status:"NEW", tpPrice, …}}`. Venue name is `tpsl`; code,
   dispatch, whitelist, and mirror corrected in BUG-0579's PR. An agent
   never places, modifies, or cancels orders — the holder did every
   value-moving action himself, the agent only observed frames.
5. **Auto-subscribe vs explicit subscribe — DONE 2026-12-13 (protocol
   B, same capture).** The probe listened in no-subscribe mode (and the
   deployed app sends no subscribe either, due to the login defect):
   `balance`, `order`, `position`, and `tpsl` all pushed after login
   with zero subscribe frames. The venue auto-subscribes after login;
   Cachy's explicit subscribe stays (harmless, works either way) and
   the mirror says so.
6. **Repeatable control, not a one-off.** Add a dated re-check procedure
   (vendor changelog pages in both mirrors, crawl-date stamps in each
   `README.md`, and a checklist in `12_doc_defects.md`) so the next audit
   is a diff, not an excavation. Note explicitly what cannot be controlled
   without credentials.
7. **Code divergences filed, not silently fixed here.** Where the control
   pass finds code consuming a wrong/undocumented wire shape, file or link
   a bug item per divergence (money paths: human review before merge, per
   AGENTS.md) — this item controls the *docs*; code fixes ride their own
   items/PRs like BUG-0579's did.

## Test protocols (executed 2026-12-13 — outcomes in scope points 4–5)

Both protocols run credentialed in the account holder's own browser
session on the private Bitunix socket. The agent only *observes* frames
(probe subscribed to both spellings where stated); the account holder
performs every value-moving action himself. No order is ever placed,
modified, or cancelled by an agent.

### Protocol A — `tp_sl` vs `tpsl`

1. Agent arms the frame probe on the private socket and confirms
   "listening" (login reply observed, probe subscribed to
   `position, order, wallet, tp_sl, balance, tpsl`).
2. Account holder opens his smallest test position/order himself, with a
   TP/SL bracket attached, at a pre-agreed minute.
3. Agent records every private push verbatim: subscribe ack/none per
   spelling, and the literal `ch` of any TP/SL attach/detach, fill, or
   cancel push.
4. Account holder closes/cancels and removes TP/SL himself immediately
   after the frames were seen.
5. Outcome recorded in BUG-0579, `08_websocket.md`, and
   `12_doc_defects.md`; if the venue name differs from `tp_sl`, code +
   dispatch + whitelist are corrected in their own PR (human review).

### Protocol B — auto-subscribe vs explicit subscribe

1. Fresh private login; probe sends **no** `subscribe` at all.
2. Account holder triggers a balance change himself (1 USDT
   Futures→Spot transfer, as on 2026-12-13).
3. Push arrives without any subscribe → venue auto-subscribes after
   login. No push within ~60 s → repeat with an explicit
   `subscribe {ch:"balance"}` only; push then proves explicit subscribe
   is required. Record ack/none per phase.
4. Outcome recorded in the mirror (Login section) and BUG-0579; code
   keeps the explicit subscribe either way unless the venue punishes it.

## Acceptance criteria

- [ ] Every file in `docs/bitunix-api/` and `docs/bitget-api/` re-audited;
      each normative wire claim carries provenance (vendor URL+date, live
      frame, or code file:line) in the mirror or its quarantine file
- [ ] Private-socket reply envelopes (login/connect/subscribe/error) for
      both venues documented from observed frames, or explicitly marked
      unverified with the missing trigger named
- [x] `tp_sl` vs `tpsl` settled via protocol A (2026-12-13): venue
      name `tpsl`, holder-opened Bitunix-direct order, agent observed
      only; code/mirror corrected in BUG-0579's PR
- [x] Auto-subscribe vs explicit subscribe settled via protocol B
      (2026-12-13, same capture): venue auto-subscribes after login —
      pushes arrived with zero subscribe frames; outcome in the mirror
- [ ] All corrections to transcribed vendor values carry explicit
      correction notes; no silent repairs remain undeclared in either
      `12_doc_defects.md`
- [ ] Both `README.md` files carry a current crawl/re-check date and the
      repeatable re-check procedure from step 6
- [ ] Every code divergence found is filed as its own backlog item and
      linked from here; none is silently fixed inside this item
- [ ] `npm run backlog:check` green; all relative links resolve
- [ ] From review-swarm on PR #4944 (2026-12-13): legacy aliases
      `wallet`/`tp_sl` in dispatch/whitelist marked `@deprecated` with
      a removal date or dropped; capture fixtures/docs use amounts
      rounded to cents (no full-precision balances in git history);
      `08_websocket.md` line citations replaced by section-name anchors
      (`§Tp Sl Channel`) so inserts cannot silently re-point them

## Out of scope

- Placing, modifying, or cancelling orders by an agent, even test ones.
  In protocol A the account holder opens/closes any test order himself;
  the agent only observes wire frames.
- Entering or handling API credentials beyond what a credentialed check
  in the account holder's own browser session already provides.
- Changing integration code (except doc comments/citations that point at
  the mirror); behaviour fixes get their own items and PRs.
- Re-translating either mirror; this is a fidelity/control pass.

## Links

- BUG-0579 — Bitunix private channel names; balance proven live
  2026-12-13, both channel names + auto-subscribe proven live; this
  item carries the remaining mirror control forward
- FEAT-0578 — the one-off Bitunix fidelity audit this item turns into
  recurring control
- FEAT-0525 — the Bitget mirror, same exposure class
- BUG-0580 — Bitget query-param ordering unverified; same provenance gap
- `docs/bitunix-api/12_doc_defects.md`, `docs/bitget-api/12_doc_defects.md`
  — the quarantine files this item keeps current
- BUG-0001 — never guess an exchange's wire format
