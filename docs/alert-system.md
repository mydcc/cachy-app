# The alert system

How a trader arms a rule in Cachy, what happens when it fires, and why the same
machinery serves both an alarm and a bot.

This document describes the **system**. The decision behind it lives in
[`adr/0012-a-strategy-is-checkable-data-not-code-and-not-a-model-s-opinion.md`](adr/0012-a-strategy-is-checkable-data-not-code-and-not-a-model-s-opinion.md);
the work is tracked in `docs/backlog/` under `area: alerts`. Neither
is repeated here. The protection parity between the manual trade form and
bots has its own document, [`bot-parity.md`](bot-parity.md).

## One document, three surfaces

A strategy in Cachy is a `RuleDocument` — data, validated on the way in, never
executable code. What it is allowed to *do* is a single field:

```
action.consequence_level:   notify  <  simulate  <  send
```

The ladder is ordered and load-bearing. `RuleDocument::authorise(requested)` refuses
when a caller asks for more than the document grants, so a `notify` rule cannot place
an order — not because a screen hides the button, but because the document says no.
`may_read_account_state()` is false below `simulate`, so an alarm rule cannot even
read the position book.

That is why alerts and bots are not two systems:

| Surface | Shows rules with | Where | Status |
|---|---|---|---|
| **Alert panel** | `notify` | Bell in the left control panel, chart right-click, indicator settings | Shipped — FEAT-0389 (the panel), FEAT-0395 (chart and indicator entry points) |
| **Alerts & Bots → Bots** | `simulate` | Control center, beside the alerts the bot was promoted from | Shipped — FEAT-0396 (moved there by FEAT-0749) |
| **Alerts & Bots → Bots** | `send` | Control center, behind the order gate | Live grids only, through the grid start confirmation (FEAT-0879, ADR-0031); general signal-bot sending planned as [`FEAT-0035`](backlog/features/FEAT-0035-autonomous-execution-agent.md) |

One condition language, one evaluator, one set of tests. A backtest and a live alarm
cannot disagree about what "RSI(14) below 30 on the 4h close" means, because there is
only one implementation of it.

### From alert to bot: promotion derives, never mutates

Promoting an alert does not upgrade it in place — it derives a **new**
document with a new `id` and records the source's content hash in
`provenance.derived_from_hash`. Raising `consequence_level` changes the
content hash, and the hash is the strategy's identity: mutating it would
rewrite what every past firing of that alert meant. The source alert stays
armed and announcing unless the trader disables it — "test it as an alarm,
then let it act while the alarm keeps watching". The full envelope,
including why a bot's order goes through `OrderGate` instead of around it,
is [ADR-0020](adr/0020-automation-envelope-promotion-and-simulate-bots.md).

### Bot vs. order: where the trigger-order metaphor ends

A waiting bot *presents* like a resting conditional order — it lies there
until its condition holds, then it acts exactly once for that signal. That
is a presentation truth, and the UI leans on it deliberately: a bot row in
the orders view is planned to read as a "conditional entry"
([FEAT-0808](backlog/features/FEAT-0808-show-bots-in-the-positions-sidebar.md),
phase B). But a bot is **not** an order, and three differences draw the
line:

1. An order is one-shot and stateless; a bot's repetition follows its
   rule's `frequency` — promotion copies it unchanged. A fresh draft
   defaults to `once` (fire, then disarm), but repeating values
   (`every_time`, `once_per_candle_close`) are shipped too, so a promoted
   bot *can* act again on later candles today. The firing policy around that
   repetition shipped with
   [FEAT-0822](backlog/features/FEAT-0822-bot-firing-policy-and-guards.md): the
   rule document carries `firing_policy`, `max_positions`,
   `max_entries_per_day`, `max_risk_per_position` and `budget_cap`, enforced
   with `policy-once` / `limit-*` refusals and recorded in the guard ledger.
2. An order fills at its trigger price the moment the market touches it; a
   bot **evaluates locally, by default on candle close**, and enters at
   that close — the deterministic baseline for a multi-condition rule. A
   rule may opt into intrabar evaluation (shipped
   `evaluation_mode: "intrabar"`; see Evaluation), but even then the
   evaluation runs on the device against the forming candle: a
   many-condition bot never *rests on the venue* the way a price-triggered
   order does. Protection is the exception: stops rest in the book
   tick-accurately, as they do for manual trades.
3. An order owns nothing after it fills; a bot **owns the position it
   opens** — attribution in the book and the journal is
   [shipped](backlog/features/FEAT-0806-attribute-paper-trades-and-journal-entries-to-their-bot.md):
   the position, its entry metadata, the opening fill and the journal entry
   carry the bot's origin, rule id and strategy hash, so a trade stays
   attributed even after its rule is deleted. A derived lifecycle is
   [shipped](backlog/features/FEAT-0807-derive-bot-lifecycle-state.md); exits
   evaluated against its own position are shipped too
   ([FEAT-0809](backlog/features/FEAT-0809-rule-exit-conditions-in-the-strategy-document.md),
   [FEAT-0810](backlog/features/FEAT-0810-execute-bot-exits-through-the-order-gate.md),
   [FEAT-0811](backlog/features/FEAT-0811-superbot-editor-for-exit-conditions.md)),
   and only a version history for bots remains planned
   ([ADR-0026](adr/0026-a-bot-owns-the-position-it-opens.md), Accepted).

So: *behaves like a resting conditional entry — is a strategy with a
lifecycle.* Both halves are documented because a trader who conflates them
will expect fills at trigger prices the default evaluation model does not
give.

## The data

`RuleDocument` is **Class A** — it lives in `localStorage` and never leaves the
device, model-proposed rules included. See
[`adr/0001-local-first-boundary.md`](adr/0001-local-first-boundary.md).

| Field | What |
|---|---|
| `schema_version` | Migrated on read, refused if unreadable |
| `symbol`, `trigger_timeframe` | The market and the evaluation anchor |
| `conditions` | A tree: `Compare`, `Cross`, `Pattern`, `Group{all\|any\|none}`, `Position`, `Account`, `ExternalFeed`, `Session` (a daily UTC window, FEAT-0815). Operands include `atr_percentile`, the rank of the current ATR among its last N values |
| `veto` | Optional suppression. The only place a third-party feed is legal |
| `action` | `consequence_level` and, above `notify`, an `OrderIntent`: side, size, size basis, an optional `reduce_only`, and the `stop` distance the size is measured against |
| `id`, `name`, `enabled` | Local identity, display name, arm state. None hashed, none affecting what the rule means |
| `provenance` | `human` or `model`, a caller-supplied timestamp, and `derived_from_hash` when the document was derived from another (promotion, or duplication — where it equals the copy's own hash). Excluded from the content hash |

Two rules that mean the same thing have the same **content hash**. Renaming a rule,
arming it, or disarming it does not change the hash; changing its symbol, timeframe,
conditions or consequence level does. That is what makes a journal entry able to say
*which* strategy produced a trade.

## Evaluation

> Status: one engine. FEAT-0399 retired the legacy per-tick engine and its
> `cachy_alerts_v1` store, so every `RuleDocument` is evaluated on candle close
> by the rule evaluator and nothing else. There is no coverage computation, no
> per-minute re-sync, and no `alertsForLegacyEngine` — any text still
> describing them as live machinery describes a system that no longer exists.
> (Historical references — `[Cutover]` log tags, the cutover notice,
> FEAT-0387/0399 comments — intentionally keep the names for archaeology; they
> describe what was, not what runs.)
>
> The legacy store is not gone from the device: the startup path in
> `initAlertEngine` — the one-shot FEAT-0388 migration plus its
> verify/reconcile/handoff helpers — is now the only remaining consumer of
> `cachy_alerts_v1`. It converts each stored alert into a `RuleDocument` and
> records the origin in the migration ledger; deleting that path would strand
> every trader who has legacy alerts and has not started the app since they
> were written.

A `RuleDocument` is evaluated **once per close of its trigger timeframe**. Every condition then
reads the last candle of *its own* timeframe that had already closed at that instant.

Two rules follow from this, and both are enforced rather than documented:

- A condition may not name a timeframe **finer** than the trigger. A 4h-triggered rule
  reading a 15m candle has no well-defined answer, so it is refused by name.
- A rule produces no verdict at all until `warmup_candles()` of trigger-timeframe
  history exists. An indicator answering from a half-filled buffer is worse than an
  indicator not answering.

Closed-candle evaluation is the default because an alarm that fires on a value which
reverts before the candle closes teaches a trader to distrust every alarm.

`evaluation_mode: intrabar` opts one rule out of that, for a trader who wants the
touch rather than the close. It is the exception and it announces itself as one: a
firing on a candle that has not closed carries a *provisional* caveat into the
notification itself (`firingMessage`, FEAT-0477), because the value it fired on can
be gone by the close — and the alarm is read hours later, with a decision in front
of it.

### Cutover note for alerts armed before this system

Alerts armed through the legacy price-alert panel (`Super-Alert Side Panel`, stored under
`cachy_alerts_v1`) evaluated on **every incoming price tick** — a threshold crossed
intra-tick fired immediately. [`FEAT-0388`](backlog/features/FEAT-0388-migrate-alerts-to-rule-documents.md) has
since converted each stored alert into a `RuleDocument`, so it now fires **once per
closed candle of its `trigger_timeframe`**, per the rule above. A price that touches the
threshold and reverts within the same candle no longer fires it, and a fire can lag the
old tick-based behaviour by up to one candle.

This is a deliberate behaviour change, not a regression: it is the same trade-off
described above, now also applied to alerts that predate it. A trader relying on
sub-candle timing for an existing alert can re-arm it with a finer
`trigger_timeframe`, or with `evaluation_mode: intrabar`; the migration itself does
not alter `symbol` or threshold (see `FEAT-0388`'s acceptance criteria).

## Where a trader arms a rule

| Entry point | Gives |
|---|---|
| Bell → alert panel | The full builder: templates, combos, price, indicators, candlestick patterns |
| Right-click on the chart | "Alert here", price pre-filled from the click |
| Indicator settings | "Alert on this indicator", parameters carried over as they are configured |
| Persistent chart drawing → bell | Opens the panel's Drawing tab, bound to the drawing's level (FEAT-0029, FEAT-0480, FEAT-0752) |
| Manage row → pencil | The stored rule back in its builder (or Drawing/Combo), same id (FEAT-0542) |
| Alerts & Bots → Bots | Bots, one document each |

A drawing-bound alert follows the drawing, not the price it was created at.
If the drawing's anchor is lost (deleted or unresolvable series), the alert
refuses loudly instead of firing at the abandoned level — a silent freeze at
a stale price would be a decision made on a lie (BUG-0498).

The panel is a **side panel, not a modal**: alarms are set while reading the chart,
and a dialog that covers the chart forces a close-and-reopen cycle for every
adjustment.

### Panel tabs

| Tab | Builds |
|---|---|
| Templates | A ready `RuleDocument` from a named strategy, editable before arming |
| Combo | Up to sixteen conditions, mixed indicator, price, pattern, volatility-regime and session rows (FEAT-0815), joined with AND/OR, with one level of nested groups as cards (FEAT-0813); a rule beyond that opens read-only with the reason named |
| Price | Rises above / falls below / rise reaches / fall reaches, last or mark price |
| Indicators | Indicator, trigger object, rule (Threshold or Crossing), the comparison operand (a value, the price, another indicator, or its own window high/low), parameters |
| Candlesticks | Single, multiple and structural patterns |
| Drawing | The drawing's own level, read-only; appears when a drawing draft is seeded — by the chart's bell or by editing a drawing-bound rule from Manage (FEAT-0752, FEAT-0542); the lifecycle stays in the footer |
| Manage | Armed rules and history; the pencil loads a rule back into its builder (FEAT-0542), pause/resume flips only `enabled`, duplicate creates a paused copy (FEAT-0746), and each valid row expands to its full stored configuration (FEAT-0543) |

Every builder ends in the same footer — labelled **New alert** for a fresh draft
and **Editing alert** after a Manage row was loaded — with trigger method,
frequency, validity period and note, and above the arm button, **the rule written
out in plain language, in German and English**. A rule a trader cannot read back
is a rule they cannot trust. The one exception is a drawing draft: the arm press
rebuilds the rule from the live line, so the Drawing tab shows the line's own
level instead of a sentence built from the draft's condition (FEAT-0752,
FEAT-0542).

Below the lifecycle fields sits the **veto** (FEAT-0814), on every builder tab
but a drawing draft: the same condition tree as Combo, plus an external-feed
row that is legal there and nowhere else. "No veto" is the absence of the
field, never an empty group, so a rule without one keeps its hash; opening the
section writes nothing until the trader edits it. A feed no source delivers yet
(FEAT-0816 wires them) reads as unavailable, so the verdict is indeterminate
and the rule does not fire — the feed row says so. A rule with a veto carries a
badge on its Manage row; its sentence already ends in "unless …".

An armed rule is not a dead end: the pencil on a Manage row loads it back into the
builder that owns its condition — or into Combo, read-only when no single builder can
render it, where only the lifecycle fields remain editable. The rule keeps its id, so
arming updates it in place rather than adding a duplicate (FEAT-0542). A drawing-bound
rule opens the Drawing tab from its anchor-ledger entry instead, because its level
belongs to the line. A hand-edited or truncated rule that cannot be phrased keeps
its row and delete action but shows no detail: it stays removable instead of
breaking the list. A rule suspended by reconciliation, by the one-shot firing
path, or by a pause from Manage is no longer shown as armed — the row carries a
**Suspended** badge naming the reason the report gives (drawing deleted, source
alert not reconciled, or a generic disabled hint).

Pause/resume flips only `enabled`; the evaluation anchors and fired count stay,
so resuming cannot replay a candle the rule already saw. Duplicate creates a
paused copy with a new id and a provenance link to the source hash; a
drawing-bound copy keeps its binding. A spent `once` row has no pause toggle;
a repeating rule that fired keeps it. Re-arming a spent rule goes through the
edit path, which clears its fire state.

## When a rule fires

The verdict goes to `notificationService`. In-app, browser and sound (FEAT-0392)
are built in and never reach the network — the rule and its evaluation stay on
the device. External channels (Email, Discord, Telegram) are **opt-in** via
[`FEAT-0397`](backlog/features/FEAT-0397-notification-channels.md): the trader
configures credentials, and the service calls those APIs only where the policy
asks for it.

Which channels announce a firing is decided in two steps. A rule's stored
`trigger_methods` are the whole local decision for that rule: once at least one
is ticked, exactly the ticked channels among in-app, browser and sound announce,
including one the category leaves off. With none ticked, the notification policy
in Settings decides — a per-channel, per-category, opt-in matrix
([ADR-0018](adr/0018-user-directed-egress-of-class-a-announcements.md), decision 1).
If every ticked local channel refuses at the moment it fires (permission never
granted, a muted tab), in-app stands in where the category still wants it: an
alarm the trader armed must not be heard by nobody. The external channels follow
the policy alone — a per-alert switch can neither add nor remove one — and a
category with no channel enabled at all stays silent.

Above `notify`, the verdict instead becomes an order intent, and every existing
guard — the order gate, the risk limits, the confirmation settings — applies
unchanged. The rule engine proposes; it does not send.

A trigger whose conditions held but whose veto refused it is a **suppression**,
not a firing: it never reaches the firing sink, so it neither announces nor
orders. In live mode it is written to the firing ledger under its own source
(`veto`), once per rule and candle, with a share of the ledger's cap of its own
so a veto refusing every close cannot push real announcements out; the Log tab
lists it, filterable, with the veto clause that refused. A bot additionally
gets the guard line "not traded: veto". Intrabar rules record no suppressions —
they re-read the same forming candle many times — and shadow mode records none.

The bot editor cannot author a `send` document: it writes `simulate` only,
and `authorise(Send)` on a `simulate` document refuses. The one live path is
the grid: its start confirmation derives a `send` copy of the grid rule
(FEAT-0879, [ADR-0031](adr/0031-a-live-grid-trades-one-account-inside-the-traders-own-limits.md)),
gated by the grid's own limits and the order gate. Should a `send` rule fire
outside that path, it is refused with `level-not-supported` through the normal
refusal channel (BUG-0487) — never silently dropped, never submitted.

## Related

- [`adr/0012-…`](adr/0012-a-strategy-is-checkable-data-not-code-and-not-a-model-s-opinion.md) — why a strategy is data
- [`adr/0020-…`](adr/0020-automation-envelope-promotion-and-simulate-bots.md) — promotion, simulate bots, and the gate
- [`adr/0018-…`](adr/0018-user-directed-egress-of-class-a-announcements.md) — why external channels are opt-in and unencrypted-at-rest by decision
- [`adr/0001-local-first-boundary.md`](adr/0001-local-first-boundary.md) — why rules never leave the device
- [`ARCHITECTURE.md`](ARCHITECTURE.md) — where the code lives
- `backlog/INDEX.md` (generated; `npm run backlog:index`) — filter `area: alerts`
