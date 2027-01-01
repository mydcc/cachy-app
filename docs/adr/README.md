# Architecture Decision Records

An ADR records **one** architectural decision: what was decided, why, and what
it costs. It is written once, reviewed in a pull request, and then left alone.
When a decision changes, the old ADR is marked `Superseded` and a new one is
written — records are never rewritten, because the point is to preserve the
reasoning that was true at the time.

## Why this exists

Cachy handles real money. The expensive failures are not typos, they are
architectural claims that quietly stop being true — a privacy guarantee in the
whitepaper that the code no longer honours, a "Local-First" rule in `AGENTS.md`
that a later feature broke. An ADR makes the boundary explicit enough that a
violation is visible in review instead of discovered by a user.

## When to write one

Write an ADR when a change:

- alters where user data lives or what leaves the device,
- introduces or removes a server component or external dependency,
- changes the financial calculation core or its precision guarantees,
- picks one approach where a reasonable engineer would have picked another.

Do **not** write one for ordinary features, refactors, or bug fixes.

## Process

1. Copy `template.md` to `NNNN-short-title.md`, using the next free number.
2. Open it as `Proposed` in a pull request. The discussion happens there.
3. On merge, set the status to `Accepted` and add the date.
4. If a later decision replaces it, set `Superseded by ADR-NNNN` and link both.

## Index

| ADR | Title | Status |
| --- | --- | --- |
| [0001](0001-local-first-boundary.md) | Local-First boundary and optional server features | Proposed |
| [0002](0002-api-authentication-fails-closed.md) | API authentication fails closed | Proposed |
| [0003](0003-edition-boundary.md) | The core runs without a server; editions are additive | Proposed |
| [0004](0004-spacetimedb-data-scope.md) | What SpacetimeDB is allowed to hold, and who operates it | Accepted |
| [0005](0005-extension-model.md) | Extensions are tiered by capability, and isolation comes first | Proposed |
| [0006](0006-one-window-stacking-authority.md) | Every overlay goes through the window manager, and there is one stacking authority | Accepted |
| [0007](0007-exchange-adapter-boundary.md) | Every exchange sits behind one client-side adapter; session and gateway layers stay put | Accepted |
| [0008](0008-refuse-unsupported-verbs-before-they-travel.md) | A verb the venue cannot perform is refused before it travels; reads resolve empty, writes throw | Accepted |
| [0009](0009-candle-depth-and-background-store-isolation.md) | A candle request delivers the depth it asks for, and background work stays out of the foreground's store | Proposed |
| [0010](0010-estimates-inform-but-never-determine-what-is-sent.md) | An estimate may inform the trader, but never determines a value sent to an exchange | Proposed |
| [0011](0011-ai-context-consent-and-local-boundary.md) | AI context consent and the local-first egress boundary | Accepted |
| [0012](0012-a-strategy-is-checkable-data-not-code-and-not-a-model-s-opinion.md) | A strategy is checkable data, not code and not a model's opinion | Accepted |
| [0013](0013-client-side-exchange-signing.md) | Client-side exchange request signing and zero-transit credential boundary | Accepted |
| [0014](0014-layout-design-tokens.md) | Layout design tokens are the single source for radius, spacing and type scale | Accepted |
| [0015](0015-account-state-is-read-under-a-ticket-and-never-paired-across-time.md) | Account state is read under a ticket and never paired across time | Accepted |
| [0016](0016-a-claim-about-a-window-is-an-operand.md) | A claim about a window of candles is an operand, not a fifth condition shape | Accepted |
| [0017](0017-required-ci-gates-fail-closed-after-bounded-retry.md) | A required CI gate fails closed after bounded retry | Accepted |
| [0018](0018-user-directed-egress-of-class-a-announcements.md) | A trader may point an announcement at a service they own, and Cachy must say what that costs | Accepted |
| [0019](0019-multi-provider-registry-and-credential-transit.md) | User-managed AI providers, wire-format flavors, and the credential-transit boundary | Accepted |
| [0020](0020-automation-envelope-promotion-and-simulate-bots.md) | Promotion derives a bot, and simulate bots submit through the gate | Proposed |
| [0021](0021-decimal-money-boundary-display-stays-f64.md) | The decimal money boundary stops where the display does | Proposed |
| [0022](0022-cache-key-from-normalized-request.md) | A cache key is derived from a normalized request, not from the URL | Proposed |
| [0023](0023-bitget-uta-only.md) | Bitget speaks UTA only; Classic is refused, not ported | Accepted |
| [0024](0024-settings-store-split-behind-facade.md) | The settings store splits behind a facade, gated on explicit autosave ownership | Accepted |
| [0025](0025-academy-lesson-fields.md) | Academy lesson fields are four prose keys, placement is a catalogue property | Proposed |
| [0026](0026-a-bot-owns-the-position-it-opens.md) | A bot owns the position it opens | Accepted |
| [0027](0027-a-grid-bot-owns-an-order-set-and-its-position.md) | A grid bot owns an order set and its position | Accepted |
| [0028](0028-a-bot-executes-against-one-account.md) | A bot executes against one account, and only that account's bots are shown | Accepted |
| [0029](0029-an-external-feed-names-its-source-and-its-age.md) | An external feed names its source and its age, and an unreadable veto fails open | Accepted |
| [0030](0030-a-strategy-draft-goes-out-browser-direct-and-comes-back-unarmed.md) | A strategy draft goes out browser-direct under its own consent, and comes back unarmed | Accepted |
| [0031](0031-a-live-grid-trades-one-account-inside-the-traders-own-limits.md) | A live grid trades one account, behind the gate and inside the trader's own limits | Proposed |
| [0032](0032-an-unreadable-journal-is-saved-before-it-is-replaced.md) | An unreadable journal is saved before it is replaced, and only on the trader's word | Proposed |
| [0033](0033-a-grid-backtest-is-a-stated-pessimistic-simulation-of-the-same-document.md) | A grid backtest is a stated, pessimistic simulation of the same document | Proposed |
| [0034](0034-every-journal-entry-carries-its-own-timeframe.md) | Every JournalEntry carries its own timeframe for fail-closed ATR | Accepted |
| [0035](0035-bracket-prices-round-towards-the-entry.md) | Bracket prices round towards the entry | Accepted |
| [0036](0036-journal-indexeddb-persistence-and-sync-wal.md) | Journal persistence in IndexedDB with synchronous write-ahead log and shallow reactivity | Accepted |
| [0037](0037-a-risk-increasing-order-needs-a-confirmed-current-account.md) | A risk-increasing order needs a confirmed, current account; a risk-reducing one never waits for it | Proposed |
| [0038](0038-contrast-tokens-for-controls-and-indicators.md) | Filled controls, focus rings and semantic tints use the gated contrast tokens | Proposed |
| [0039](0039-numbers-are-written-in-finance-format-in-every-language.md) | Numbers are written in finance format (`65,000.50`) in every language | Accepted |
| [0040](0040-a-connection-is-what-the-stream-delivers.md) | A connection is what the stream delivers, judged the same way for every venue | Proposed |

_Statuses move to `Accepted` when the pull request introducing them merges._
