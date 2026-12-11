# Vision

What Cachy is for, who it is for, and how it is meant to pay for itself. This
document changes rarely. When it does, [`MILESTONES.md`](MILESTONES.md) and
[`ROADMAP.md`](ROADMAP.md) have to be re-checked against it.

---

## What Cachy is

A trading terminal for crypto derivatives that a trader can run on their own
machine, understand completely, and trust with real money.

It started as a position-size calculator. It is now a calculator, a risk engine,
a journal, a live market feed, an indicator engine and — technically — an order
router. That last one is the reason the rest of this document is careful: the
moment software can place an order, every unclear requirement becomes a way to
lose money.

Since the rule engine shipped, the promise has a second half, and it is the one
the roadmap now builds toward. The agreed goal:

> The trader can create **any bot he wants** — from a plain alarm to a
> strategy with his own exits. He keeps the **complete overview** of
> everything running, including bots that have not yet acted, and can
> **change any running strategy at any time without losing the track
> record**.

A bot is the trader's own rule, armed by the trader, evaluated locally on the
device — never a signal Cachy sells. A waiting bot behaves like a resting
conditional entry but is not an order; that boundary is defined in exactly one
place,
[`alert-system.md`](alert-system.md#bot-vs-order-where-the-trigger-order-metaphor-ends)
("Bot vs. order"), and every other document references it rather than
restating it. What makes the goal safe to keep — a bot owning the position it
opens, exits through the same gate, a firing policy with limits, grid
ownership — has shipped as the foundation of the bot epic
([`FEAT-0805`](backlog/features/FEAT-0805-bot-system-v2-from-conditional-orders-to-strategies.md)):
exits, guards and grid ownership are done and accepted in
[ADR-0026](adr/0026-a-bot-owns-the-position-it-opens.md) and
[ADR-0027](adr/0027-a-grid-bot-owns-an-order-set-and-its-position.md). The
epic's remaining stages are planned rather than shipped, and are stated as
plan wherever these documents mention them.

## Who it is for

Traders who size positions deliberately rather than by feel, and who care where
their data goes — whether that trader is one person or a desk. Not people who
want a signal service.

The design consequence: the user is assumed competent and is never protected by
hiding information from them, but is always protected from the software doing
something they did not ask for.

**"Institutional" is a scale question, not a different product, and the answer
depends on which of two things is meant.** Individuals who happen to work at an
institution — analysts, discretionary traders — are squarely in scope; nothing
about commitment 1 changes because the person using the calculator has a Bloomberg
terminal on the other monitor. That is the direction to be "unentbehrlich"
(indispensable) for, the same way the leading charting tools are: people at institutions use them
by choice, not because their institution operates them for them.

What is **not** in scope is Cachy operating a multi-tenant service *for* an
institution — the thing regulated finance actually needs from an institutional
tool: centralised audit logging, retention under a compliance officer's control,
tenant administration, SSO. That is structurally the opposite of commitment 1,
because it requires the operator to hold and control user data, not the user.

The resolution is already implicit in [ADR-0004](adr/0004-spacetimedb-data-scope.md)'s
user-operated-instance distinction, made explicit here: **an institution reaches
that capability by deploying the Private edition on its own infrastructure**,
where it is the data controller. It gets Local-First and its compliance
requirements, because both are now the same thing — its own governance over its
own deployment. What Cachy will not build is a hosted multi-tenant back end that
makes Cachy the data controller for a client's trading activity. The commercial
answer to "make it indispensable for large investors" is therefore an enterprise
licence for the self-hosted build, not seats in a Cachy-run cloud.

## The three commitments

Everything below follows from these, and they are ordered. When two conflict,
the higher one wins.

### 1. The user's data stays the user's

Journal, settings, credentials, presets, notes and trade drafts live on the
device. Not as a default that can be configured away — as an architectural
boundary with an ADR behind it ([ADR-0001](adr/0001-local-first-boundary.md),
[ADR-0004](adr/0004-spacetimedb-data-scope.md)).

This is the commitment most likely to be quietly broken by a convenient feature,
which is why it is first and why it has the most enforcement machinery.

### 2. The software does nothing with money that the user did not ask for

Every order is intended, verifiable before it is sent, and stoppable. This
applies with equal force to a manual click and to an autonomous agent — an agent
is not an exception to this commitment, it is the reason the commitment needs to
be enforced structurally rather than by careful UI.

A concrete consequence, and the reason the roadmap is ordered the way it is:
**no autonomous execution ships before the safety layer that would contain it.**
Not as a matter of taste. An agent that can place orders on top of an
unverified execution path is a way to lose money at machine speed.

### 3. It works alone

The calculator, the journal, the risk engine and the exchange connection work
with every Cachy server unreachable. A trader who is mid-position when the
project's infrastructure goes down — or when the project ends — loses nothing.
[ADR-0003](adr/0003-edition-boundary.md) makes this a property of the build
rather than a promise.

## Where it is going

Three layers, built in this order, each one useless or dangerous without the one
below it.

**A safe execution layer.** Pre-flight verification, a paper-trading mode that
is genuinely the same code path, hard risk limits, and a kill switch. This is
the foundation for everything else and it is deliberately unglamorous.

**A real trading terminal.** The order types, margin and position modes, alerts,
confirmations and multi-account handling that a trader actually needs — built
against an exchange abstraction so that supporting the next broker is a
configuration task rather than a rewrite.

**An analyst that becomes an operator.** AI that reads the market, crawls news,
forms a view, selects a strategy — and eventually executes it. This is the
long-term goal and it is last for the reason given under commitment 2.

What that layer is made of is settled, because the shape decides whether
commitment 2 survives it: a strategy is a rule the trader can read, not code and
not a model's opinion. The same rule that raises an alert is the one a backtest
replays and the one an agent would execute, so "it tested well" and "it ran well"
stay comparable. The model proposes; a person arms; the execution gate is the
same one a manual click passes through. See
[ADR-0012](adr/0012-a-strategy-is-checkable-data-not-code-and-not-a-model-s-opinion.md).
Since 1.6.0 the first half of that path is built: an armed alert promotes to a
simulated bot in Alerts & Bots without being rewritten, and the bot's order
passes the same gate as a manual click — see
[ADR-0020](adr/0020-automation-envelope-promotion-and-simulate-bots.md). Live
sending stays a separate, undecided step. The stretch in between — direct
creation, exits a bot owns, a firing policy with limits, the complete
overview — is the bot epic
([`FEAT-0805`](backlog/features/FEAT-0805-bot-system-v2-from-conditional-orders-to-strategies.md)),
scheduled as [M4.5](MILESTONES.md#m45--bot-system-v2-from-conditional-orders-to-strategies).

Collaboration features (chat, copy trading) sit alongside these rather than
between them: they are optional modules, they never gate the core, and each one
needs its data boundary decided before it is built rather than after.

## How it pays for itself

Development and servers cost money, and AI costs money per query. The honest
version of the business model, including the part that constrains it:

**The core is free and complete.** The calculator, risk engine, journal and
exchange connections are the product's substance and they are not the thing
being sold. Selling a crippled calculator would contradict commitment 3 —
someone must be able to self-host the real thing.

**What can be sold** is what genuinely costs money to provide, or what only
makes sense hosted:

- **Whitelabel/Community licences** — the serverless build, rebranded, sold to
  someone who wants to run it for their own audience.
- **Hosted server-backed modules** — collaboration, cross-device sync of Class B
  data, hosted AI inference. These have a marginal cost per user, which is what
  makes charging for them defensible.
- **Plugins** — paid extensions that add capability rather than un-removing it.
- **Enterprise licences for the self-hosted build** — the "Who it is for"
  section above spells out why this, not a hosted institutional service, is how
  Cachy reaches institutional desks: support, deployment assistance and
  institution-specific plugins (audit export, SSO against the institution's own
  identity provider) sold against infrastructure the institution controls.

**What cannot be sold**, as a rule and not a preference: capability removed from
the core in order to sell it back. If a feature belongs in the core by the
definition in ADR-0003, it ships in Community.

**Self-hosting is always the alternative.** Anyone can run the full thing on
their own infrastructure and pay nothing. That is not a leak in the business
model, it is what makes the privacy claim credible.

## Product boundaries

- **User-decided trading.** Users decide what to trade; Cachy provides position sizing, risk management and journaling. Since the bot era, the trader's own armed rule may act as a bot on the paper account, through the same order gate as a manual click
  ([ADR-0020](adr/0020-automation-envelope-promotion-and-simulate-bots.md)) —
  automation is the trader's rule, never the software's initiative.
- **Non-custodial by design.** It never holds funds. Credentials are the
  user's and stay on the device.
- **Live-state tool.** Historical strategy research is a different
  product; Cachy operates on live and near-live state.
- **Neutral interface for real money.** The 3D background stays decoration:
  trading is where users lose real money and the interface does not
  suggest otherwise. A gamified fork would ship under a separate name,
  not as a feature here.

## Non-negotiables for anyone building on this

Restated from `AGENTS.md` because they are consequences of the commitments
above, not house style:

- `decimal.js` for every price, amount and balance. Native `number` for a
  financial value is a rounding error waiting to become a loss.
- Verification over assertion. A change is done when a test proves it, not when
  it compiles.
- No deletion of code whose purpose is unclear.
- Class A data never leaves the device.
