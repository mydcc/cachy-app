# Roadmap

What gets built, in what order, grouped by the release it is aimed at.

This document schedules; it does not specify. Every entry links to a backlog
item that holds the actual requirements. If you are about to write a paragraph
of detail here, it belongs in the item.

- **Why this order:** [`MILESTONES.md`](MILESTONES.md)
- **What each item requires:** `backlog/INDEX.md` (generated; `npm run backlog:index`)
- **Decisions waiting on a person:** [`TODO.md`](TODO.md)

> The previous roadmap — 4252 lines covering the engineering-foundation phase —
> is at [`archive/engineering-log-2026-h1.md`](archive/engineering-log-2026-h1.md).
> It is a work log rather than a plan, and it is worth reading before touching
> the exchange or calculation paths: it records what several changes turned out
> to break.

---

## How target versions work here

`semantic-release` owns the version numbers. Every `feat:` commit bumps the
minor automatically on merge to `develop`, so nobody decides that a release is
"1.3" — the commits decide.

The versions below are therefore **planning anchors, not promises**. Cachy will
pass through many minors inside one release group. What is fixed is the order
and the exit criteria; the number floats.

When a group completes, record the version it actually landed in. Drift is
information — a group that slipped six minors was bigger than it looked.

Current: the **1.6** line on `develop` (beta channel; see `package.json` as
single source); the next planned cut is the **1.6.0** stable release from
`main`.

---

## Release 1.0 — close out the beta

**Milestone [M0](MILESTONES.md#m0--stable-10).** No new features. The point is a
known-good line to measure everything else against.

| Item | Prio | What |
| --- | --- | --- |
| [BUG-0001](backlog/bugs/BUG-0001-bitget-ws-field-mismatch.md) | P0 | Bitget WS account sync sends fields the store never reads |
| [BUG-0002](backlog/bugs/BUG-0002-numeric-zero-target-price.md) | P0 | Trade state stores numbers where its type says strings |
| [BUG-0003](backlog/bugs/BUG-0003-oms-preserve-latest-unenforced.md) | P1 | Force-prune can evict an order it should protect |
| [BUG-0004](backlog/bugs/BUG-0004-legacy-aes-cbc-blobs.md) | P1 | Legacy credential blobs may decrypt to silent garbage |
| [BUG-0005](backlog/bugs/BUG-0005-gpu-chop-field-mismatch.md) | P2 | GPU Choppiness writes where nothing reads |
| [BUG-0006](backlog/bugs/BUG-0006-sentiment-response-unvalidated.md) | P2 | Sentiment response trusted without validation |
| [TODO 1](TODO.md) | — | ✅ Resolved 2026-08-02; shipped key removed (BUG-0720) |

[BUG-0001](backlog/bugs/BUG-0001-bitget-ws-field-mismatch.md),
[BUG-0002](backlog/bugs/BUG-0002-numeric-zero-target-price.md),
[BUG-0003](backlog/bugs/BUG-0003-oms-preserve-latest-unenforced.md),
[BUG-0004](backlog/bugs/BUG-0004-legacy-aes-cbc-blobs.md),
[BUG-0005](backlog/bugs/BUG-0005-gpu-chop-field-mismatch.md) and
[BUG-0006](backlog/bugs/BUG-0006-sentiment-response-unvalidated.md) are all done — the
string-versus-number question, the eviction rule, and the legacy-blob
fallback are each decided and enforced, with tests. (Status source: `backlog/INDEX.md`.)

**Exit:** no open P0, the money-affecting defects fixed or accepted in writing,
`npm run check` clean, suite green, `npx eslint .` clean.

---

## Interlude — decimal correctness and structural refactoring

**Delivered.** All four epics are done
([BUG-0182](backlog/bugs/BUG-0182-epic-decimal-migration-rust.md),
[BUG-0183](backlog/bugs/BUG-0183-epic-decimal-migration-core.md),
[BUG-0184](backlog/bugs/BUG-0184-epic-decimal-migration-ui.md),
[FEAT-0190](backlog/features/FEAT-0190-epic-split-god-functions.md)), and the
record below is kept as the reason the order was what it was.

**No milestone; scheduled between 1.0 and 1.1 by explicit decision (August
2026):** the decimal migration runs before any new feature work, and the
structural refactoring runs directly after it, because both rewrite the same
files M1 would otherwise build on top of.

| Item | Prio | What |
| --- | --- | --- |
| [BUG-0182](backlog/bugs/BUG-0182-epic-decimal-migration-rust.md) | P1 | Epic: Rust/WASM backend to `rust_decimal` |
| [BUG-0183](backlog/bugs/BUG-0183-epic-decimal-migration-core.md) | P1 | Epic: core & services to `decimal.js` |
| [BUG-0184](backlog/bugs/BUG-0184-epic-decimal-migration-ui.md) | P1 | Epic: UI components & stores to `decimal.js` |
| [FEAT-0190](backlog/features/FEAT-0190-epic-split-god-functions.md) | P2 | Epic: split the five oversized functions along the module boundary |

**Strictly in that order** — the epics are `depends_on`-chained, and
[FEAT-0190](backlog/features/FEAT-0190-epic-split-god-functions.md) waits for
all three because refactoring a file while its arithmetic is being migrated
guarantees conflicts. The cost, stated honestly: M1 (and with it paper
trading) starts roughly six weeks later than it otherwise would. The
alternative — parallel work in `settings.svelte.ts`, `market.svelte.ts` and
`bitunixWs.ts` — was rejected as a merge-conflict generator.

---

## Release 1.1 — safe execution

**Milestone [M1](MILESTONES.md#m1--safe-execution-foundation).** The floor
everything else stands on, and the reason nothing below this line ships first.

**Items delivered.** All four are done; the M1 exit criterion is still pending
proof (see [MILESTONES.md](MILESTONES.md#m1--safe-execution-foundation)).

| Item | Prio | What |
| --- | --- | --- |
| [FEAT-0011](backlog/features/FEAT-0011-preflight-order-verification.md) | P0 | Verify every order against displayed state before transport |
| [FEAT-0013](backlog/features/FEAT-0013-risk-limits-and-kill-switch.md) | P0 | Hard risk limits and a kill switch at the execution boundary |
| [FEAT-0012](backlog/features/FEAT-0012-paper-trading-mode.md) | P0 | Paper trading on the live code path |
| [FEAT-0015](backlog/features/FEAT-0015-order-audit-trail.md) | P1 | Record every submission attempt locally |

**Build in that order.** The gate defines the seam; the limits plug into the
gate; paper mode is the same seam with a different transport; the audit trail
records what passed through it. Built the other way round, each one has to be
retrofitted into the next.

**Do the call-site enumeration once.** Both
[FEAT-0011](backlog/features/FEAT-0011-preflight-order-verification.md) and
[FEAT-0012](backlog/features/FEAT-0012-paper-trading-mode.md) need a complete
list of outbound order calls — including TP/SL and flash close, which take
different routes from ordinary orders. That list is the first task of the
release, not a step inside one item.

**Exit:** no order-placing path reaches an exchange except through the gate,
proven by a test that adds a bypassing call site and fails.

---

## Release 1.2–1.4 — broker abstraction

**Milestone [M2](MILESTONES.md#m2--broker-abstraction).** After M1, because the
verification gate defines what an adapter has to guarantee.

**Items delivered.** All three are done; the M2 exit criterion (a third
exchange) is still open.

| Item | Prio | What |
| --- | --- | --- |
| [FEAT-0016](backlog/features/FEAT-0016-exchange-adapter-interface.md) | P1 | One adapter interface, one normalised internal shape |
| [FEAT-0017](backlog/features/FEAT-0017-exchange-capability-model.md) | P1 | Declare what each exchange can do; the UI reads it |
| [FEAT-0018](backlog/features/FEAT-0018-adapter-conformance-suite.md) | P1 | One conformance suite every adapter must pass |

[BUG-0001](backlog/bugs/BUG-0001-bitget-ws-field-mismatch.md) is fixed in 1.0 as
a stopgap and fixed *structurally* here — it exists because this abstraction is
missing.

**Exit:** a third exchange is added as an adapter plus fixtures, with no changes
to UI, stores or calculation code.

---

## Release 1.5–1.6 — trade panel

**Milestone [M3](MILESTONES.md#m3--trade-panel).** The milestone the Bitunix
reference screenshots describe. Third, because every control here is an
order-placing path (needs M1) and an exchange-specific behaviour (needs M2).

| Item | Prio | What |
| --- | --- | --- |
| [FEAT-0017](backlog/features/FEAT-0017-exchange-capability-model.md) | P1 | Capability model — blocks FEAT-0020 and FEAT-0247 below |
| [FEAT-0020](backlog/features/FEAT-0020-account-settings-panel.md) | P1 | Margin, position and asset mode; leverage |
| [FEAT-0021](backlog/features/FEAT-0021-order-types.md) | P1 | Market, limit, trigger, fixed-risk; TP/SL at entry |
| [FEAT-0254](backlog/features/FEAT-0254-tpsl-input-range-slider-ux.md) | P1 | TP/SL range-slider input (By PnL/ROI/Change) shared by the three items below |
| [FEAT-0070](backlog/features/FEAT-0070-bitunix-tpsl-placement.md) | P1 | Create a TP/SL plan where a position has none yet |
| [FEAT-0023](backlog/features/FEAT-0023-position-management.md) | P1 | Flash close, partial close, trailing stop and TP/SL |
| [FEAT-0247](backlog/features/FEAT-0247-chart-position-tpsl-drag.md) | P2 | Draggable TP/SL price lines on the chart |
| [FEAT-0024](backlog/features/FEAT-0024-confirmation-policy.md) | P1 | Per-action confirmation policy |
| [FEAT-0026](backlog/features/FEAT-0026-multi-account.md) | P1 | Several accounts, unmistakable active one |
| [FEAT-0025](backlog/features/FEAT-0025-trading-notifications.md) | P2 | Fills, margin thresholds, connection loss |

**Start with [FEAT-0017](backlog/features/FEAT-0017-exchange-capability-model.md).**
Both [FEAT-0020](backlog/features/FEAT-0020-account-settings-panel.md) and
[FEAT-0247](backlog/features/FEAT-0247-chart-position-tpsl-drag.md) depend on
it and it depends on nothing left in M2 — it is the actual root of this
milestone's dependency graph, not FEAT-0020. Margin mode and position mode
still change how everything else behaves — a position sized for isolated
margin means something different in a cross-margin account — so FEAT-0020
itself still comes before building order types against an unknown.

[FEAT-0254](backlog/features/FEAT-0254-tpsl-input-range-slider-ux.md) has no
dependency and can run in parallel with the above from day one: it is the
shared TP/SL price-entry component (range slider, By PnL/ROI/Change) that
FEAT-0070, FEAT-0023 and FEAT-0247 each need once they reach their own UI
work, specified once instead of three times.

**One question blocked [FEAT-0021](backlog/features/FEAT-0021-order-types.md):**
what happens when the entry fills and the attached stop is rejected. It is
answered now — alert loudly and retry the stop, never auto-close — and the item
is `done`.

**Exit:** a full session — open, adjust, partially close, close — on both
exchanges without opening the exchange's own UI.

---

## Release 1.7 — alerting (delivered in the 1.6.0 beta line)

**Milestone [M4](MILESTONES.md#m4--alerting).** Shipped a release early: every
item below is done (see `backlog/INDEX.md`), so the group is recorded here
with its actual version rather than rescheduled. The stable 1.6.0 cut from
`main` is still pending.

| Item | Prio | What |
| --- | --- | --- |
| [FEAT-0027](backlog/features/FEAT-0027-alert-engine.md) | P1 | Local alert engine, price alerts |
| [FEAT-0028](backlog/features/FEAT-0028-indicator-alerts.md) | P2 | MACD, RSI, Bollinger, volume, MA crosses |
| [FEAT-0030](backlog/features/FEAT-0030-combined-alerts.md) | P2 | AND/OR conditions with a validity window |
| [FEAT-0303](backlog/features/FEAT-0303-strategy-rule-schema.md) | P1 | One rule schema alerts, backtests and bots all read |
| [FEAT-0387](backlog/features/FEAT-0387-expose-rule-evaluator.md) | P1 | Expose the rule evaluator to JS; evaluate on candle close |
| [FEAT-0388](backlog/features/FEAT-0388-migrate-alerts-to-rule-documents.md) | P1 | Migrate stored price alerts to rule documents |
| [FEAT-0389](backlog/features/FEAT-0389-super-alert-panel.md) | P2 | Super-Alert side panel replaces the alert modal |
| [FEAT-0390](backlog/features/FEAT-0390-price-alert-conditions.md) | P2 | Rises above, falls below, percentage moves, mark price |
| [FEAT-0393](backlog/features/FEAT-0393-rule-trigger-method-and-lifecycle.md) | P2 | Trigger method, frequency, validity period, note |
| [FEAT-0392](backlog/features/FEAT-0392-notification-sound-channel.md) | P2 | A sound channel for notifications |
| [FEAT-0397](backlog/features/FEAT-0397-notification-channels.md) | P2 | Configure Email, Discord, Telegram delivery channels |
| [FEAT-0394](backlog/features/FEAT-0394-candlestick-pattern-conditions.md) | P2 | Candlestick pattern conditions |
| [FEAT-0391](backlog/features/FEAT-0391-alert-template-library.md) | P2 | A template library for alert rules |
| [FEAT-0395](backlog/features/FEAT-0395-alert-entry-points.md) | P2 | Alert from the chart and from indicator settings |
| [FEAT-0029](backlog/features/FEAT-0029-drawing-alerts.md) | P2 | Alerts bound to chart drawings |

[FEAT-0029](backlog/features/FEAT-0029-drawing-alerts.md) is last because it
needs persistent, addressable chart drawings first — most of the work, shipped
as [FEAT-0480](backlog/features/FEAT-0480-persistent-chart-drawings.md).

**Build [FEAT-0027](backlog/features/FEAT-0027-alert-engine.md)'s evaluation
core in Rust → WASM from the start**, extending the existing `technicals-wasm/`
toolchain. Not optional polish: a Cachy-operated server evaluating alerts is
forbidden outright by [ADR-0004](adr/0004-spacetimedb-data-scope.md), so a
native companion is the only way background alerting ever leaves the browser —
and the same Rust crate cross-compiles for Android, which is what stops that
companion from needing a second implementation of the alert logic. See
[`IDEA-0037`](backlog/ideas/IDEA-0037-android-alert-companion.md).

**Exit:** an armed alert fires within one candle, with the tab backgrounded, and
does not fire twice for one crossing.

---

## Release 1.7+ — the bot system

**Milestone [M4.5](MILESTONES.md#m45--bot-system-v2-from-conditional-orders-to-strategies).**
The epic [`FEAT-0805`](backlog/features/FEAT-0805-bot-system-v2-from-conditional-orders-to-strategies.md)
turns the promoted-alert bot into a strategy the trader authors directly.
Built in the epic's own stages, in this order — Foundation, then Exits, safety, scale, then Conditions, then Awareness, then Grid, with account binding
last as its own decision. Inside a stage, the engine items are sequential:
they share the rule document and the automation envelope, so the order is
part of the epic, not a scheduling choice. The docs item runs parallel
from day one — goal and vocabulary land early so docs and UI tell one
story. Nothing here touches live execution: bots trade the paper account,
and `send` stays with
[Release 3.0](#release-30--autonomous-execution).

| Stage | Item | Prio | What |
| --- | --- | --- | --- |
| Foundation | [FEAT-0806](backlog/features/FEAT-0806-attribute-paper-trades-and-journal-entries-to-their-bot.md) | P2 | Attribute paper trades and journal entries to their bot |
| Foundation | [FEAT-0807](backlog/features/FEAT-0807-derive-bot-lifecycle-state.md) | P2 | Derive the bot lifecycle state from rule and position |
| Foundation | [FEAT-0808](backlog/features/FEAT-0808-show-bots-in-the-positions-sidebar.md) | P2 | Show waiting bots in the positions sidebar |
| Foundation | [FEAT-0826](backlog/features/FEAT-0826-overhaul-the-public-documentation-for-the-bot-era.md) | P2 | Overhaul the public documentation for the bot era |
| Exits, safety, scale | [FEAT-0809](backlog/features/FEAT-0809-rule-exit-conditions-in-the-strategy-document.md) | P2 | Exit conditions as checkable data in the strategy document |
| Exits, safety, scale | [FEAT-0810](backlog/features/FEAT-0810-execute-bot-exits-through-the-order-gate.md) | P2 | Execute bot exits through the one order gate |
| Exits, safety, scale | [FEAT-0822](backlog/features/FEAT-0822-bot-firing-policy-and-guards.md) | P2 | Firing policy, per-bot limits and guard history |
| Exits, safety, scale | [FEAT-0823](backlog/features/FEAT-0823-confirmation-candle-as-an-entry-trigger-mode.md) | P3 | Confirmation candle as an entry trigger mode |
| Exits, safety, scale | [FEAT-0811](backlog/features/FEAT-0811-superbot-editor-for-exit-conditions.md) | P2 | The bot editor: exits, firing policy, limits, direct creation |
| Exits, safety, scale | [FEAT-0812](backlog/features/FEAT-0812-per-bot-journal-analytics.md) | P2 | Per-bot analytics in the journal |
| Exits, safety, scale | [FEAT-0824](backlog/features/FEAT-0824-show-n-concurrent-positions-in-the-trading-frontend.md) | P2 | Show N concurrent positions in the trading frontend |
| Conditions | [FEAT-0813](backlog/features/FEAT-0813-condition-builder-v2-more-conditions-and-nested-groups.md) | P2 | Condition builder v2: more conditions, nested groups |
| Conditions | [FEAT-0814](backlog/features/FEAT-0814-author-and-audit-veto-conditions.md) | P2 | Author and audit veto conditions |
| Awareness | [FEAT-0815](backlog/features/FEAT-0815-volatility-regime-and-session-operands.md) | P2 | Volatility-regime and session operands |
| Awareness | [FEAT-0816](backlog/features/FEAT-0816-external-market-context-as-a-veto-feed.md) | P3 | External market context as a veto feed |
| Awareness | [FEAT-0817](backlog/features/FEAT-0817-ai-assisted-rule-authoring.md) | P3 | AI-assisted rule authoring, audited by a human |
| Awareness | [FEAT-0818](backlog/features/FEAT-0818-curated-literature-strategy-templates.md) | P3 | Curated literature strategy templates, user templates |
| Grid | [FEAT-0819](backlog/features/FEAT-0819-grid-bot-runtime-on-the-paper-account.md) | P3 | Grid runtime on the paper account (ADR-0027) |
| Grid | [FEAT-0820](backlog/features/FEAT-0820-grid-bot-controls-and-chart-visualisation.md) | P3 | Grid controls and chart visualisation |
| Own decision | [FEAT-0825](backlog/features/FEAT-0825-bind-every-bot-to-one-account-and-show-only-the-active-account.md) | P2 | Bind every bot to one account, show the active one |

The manual-vs-bot protection parity is
[`docs/bot-parity.md`](bot-parity.md), guarded by a test — a manual
protection cannot ship without its bot equivalent being answered.

**Exit:** the milestone's exit criterion, in
[MILESTONES.md](MILESTONES.md#m45--bot-system-v2-from-conditional-orders-to-strategies).

---

## Release 1.8 — Community & whitelabel edition

**Milestone [M5](MILESTONES.md#m5--community--whitelabel-edition).** Blocked by
M1–M3: shipping execution to an audience that did not build it requires the
safety layer to exist first.

| Item | Prio | What |
| --- | --- | --- |
| [FEAT-0014](backlog/features/FEAT-0014-edition-build-targets.md) | P1 | Community/Pro/Private build targets from one tree |
| [FEAT-0187](backlog/features/FEAT-0187-edition-entitlement-switch.md) | P2 | Offline-verifiable entitlement replaces the cheat code |
| [FEAT-0031](backlog/features/FEAT-0031-whitelabel-theming.md) | P2 | Branding as configuration |
| [FEAT-0039](backlog/features/FEAT-0039-data-extensions.md) | P2 | User-supplied prompts, presets and themes as data files |

[FEAT-0014](backlog/features/FEAT-0014-edition-build-targets.md) is what turns
[ADR-0003](adr/0003-edition-boundary.md) from prose into a lint rule and a CI
build. Until it exists, "the core runs without a server" is a claim nobody has
tested.

**One thing has to be settled before anything is sold:** Cachy is
AGPL-3.0-or-later, and that has real consequences for a whitelabel product.
That is a decision, so it belongs in [`TODO.md`](TODO.md) once someone opens it.

**Exit:** CI produces a serverless artefact every build; it runs with no
SpacetimeDB reachable; the suite passes against it.

---

## Release 2.0 — extensions and Pro modules

**Milestone [M6](MILESTONES.md#m6--extensions--pro-modules).**

| Item | Prio | What |
| --- | --- | --- |
| [FEAT-0040](backlog/features/FEAT-0040-computation-extensions.md) | P2 | User-written indicators in an isolated worker |
| [FEAT-0032](backlog/features/FEAT-0032-plugin-contract.md) | P2 | Licensing, installation and revocation on top |

**Order matters here more than usual.**
[FEAT-0039](backlog/features/FEAT-0039-data-extensions.md) ships back in 1.8 —
it is declarative data with no sandbox to get wrong, and it establishes the
import/validate/store path the code tiers reuse.
[FEAT-0040](backlog/features/FEAT-0040-computation-extensions.md) adds
isolation. Only then does [FEAT-0032](backlog/features/FEAT-0032-plugin-contract.md)
put a licence on it: designing a sandbox under pressure to ship something
sellable is how the sandbox ends up being "we review submissions".

[ADR-0005](adr/0005-extension-model.md) governs all of it — three tiers, no
extension reaching Class A data, and no order path except through
[FEAT-0011](backlog/features/FEAT-0011-preflight-order-verification.md)'s gate.
**The one thing that cannot be deferred is isolation:** extensions that once
run in the main realm can never be moved out of it, because an ecosystem makes
that a breaking change. Tier 3 (UI panels, exchange adapters) is deliberately
not scheduled until the first two have been used in anger.

---

## Release 2.x — collaboration and AI analysis

Milestones [M7](MILESTONES.md#m7--collaboration) and
[M8](MILESTONES.md#m8--ai-analyst). Independent of each other; both need M5's
module boundary.

| Item | Prio | What |
| --- | --- | --- |
| [FEAT-0033](backlog/features/FEAT-0033-chat-hardening-and-reputation.md) | P2 | Chat moderation, rate limiting, peer reputation |
| [FEAT-0034](backlog/features/FEAT-0034-copy-trading.md) | P2 | Live setup sharing — price levels only |
| [FEAT-0304](backlog/features/FEAT-0304-model-proposes-rules.md) | P2 | Let the assistant propose a rule the trader arms |
| [IDEA-0305](backlog/ideas/IDEA-0305-external-market-context-as-veto.md) | P3 | Use external market context as a veto, never as a trigger |
| [FEAT-0306](backlog/features/FEAT-0306-allow-custom-baseurl-for-all-ai-providers.md) | P2 | Allow custom baseUrl configuration for all AI providers |
| [FEAT-0019](backlog/features/FEAT-0019-agentic-web-search.md) | P2 | The assistant researches the web |

**Two of these are not the feature that was asked for, and the difference is
recorded rather than glossed over.** Success-based chat filtering cannot be
built — the ranking would derive from the journal, which
[ADR-0001](adr/0001-local-first-boundary.md) forbids as Class B metadata, and
it was already built once and removed for exactly that reason. Copy trading
shares price levels only, because sharing position size publishes the sharer's
account balance by arithmetic. Both are decided in
[ADR-0004](adr/0004-spacetimedb-data-scope.md) §3.

---

## Release 3.0 — autonomous execution

**Milestone [M9](MILESTONES.md#m9--autonomous-execution).**

| Item | Prio | What |
| --- | --- | --- |
| [FEAT-0035](backlog/features/FEAT-0035-autonomous-execution-agent.md) | P2 | An agent that trades inside limits it cannot exceed |

Hard-blocked by M1 and M8, and the item stays `idea` until both are done. An
agent placing orders on an unverified execution path is the one thing in this
plan that could do real harm if built early.

---

## Unscheduled

Real, wanted, not aimed at a release yet. In
`backlog/INDEX.md` (generated) under "Unscheduled":
[FEAT-0022](backlog/features/FEAT-0022-settings-search.md),
[IDEA-0036](backlog/ideas/IDEA-0036-gamification-fork.md).

([BUG-0007](backlog/bugs/BUG-0007-hardcoded-ui-strings.md),
[BUG-0008](backlog/bugs/BUG-0008-toast-array-unbounded.md),
[BUG-0009](backlog/bugs/BUG-0009-symbolpicker-null-resolution.md) and
[BUG-0010](backlog/bugs/BUG-0010-modal-extraclasses-ignored.md) were listed
here as filler and have since shipped — see `backlog/INDEX.md`.)

The two unscheduled P3 items are `idea`, not `ready` — good filler work once
someone specifies them.

---

## Keeping this document true

- A backlog item's schedule lives **here**; its requirements live in the item.
  One fact, one place.
- When an item ships, update its front matter (`status: done`, the version it
  landed in) and run `npm run backlog:index`.
- When a release group completes, record the actual version next to its target
  in [`MILESTONES.md`](MILESTONES.md).
- When something is decided *not* to be built, mark the item `dropped` and say
  why. A dropped item that comes back a year later should meet its own tombstone.
