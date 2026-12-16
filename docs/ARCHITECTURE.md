# Architecture

Where things are and what they are for. Written from the tree as it stands on
2026-09-28; updated 2026-10-09 for FEAT-0342 (trade lanes, settings facade —
see below). It replaces `module-overview.md`, which described the layout before
the folder refactor and pointed at files that no longer exist.

If this document and the code disagree, the code is right and this is a bug —
say so in the backlog rather than working around it.

- **Rules for changing any of this:** [`../AGENTS.md`](../AGENTS.md)
- **Boundaries that are not negotiable:** [`adr/`](adr/README.md)

---

## Shape

A SvelteKit application (Svelte 5, runes only) with a small server side. The
server exists for three reasons and no others: proxying exchange, AI and
external-data requests that cannot be made from the browser, issuing client
tokens, and serving the app. It holds no user data — see
[ADR-0001](adr/0001-local-first-boundary.md). Its own code lives in
`src/routes/api/` plus the server-only helpers under `src/utils/server/` and
`src/lib/server/`.

```
browser                                                 server (SvelteKit node adapter)
├─ components/   UI                                     └─ routes/api/   proxy routes only
├─ stores/       rune state                                ├─ exchange: klines, tickers,
├─ services/     logic, I/O, calculation                │   orders, positions, balance,
├─ lib/          calculator core, windows               │   account, tpsl, sync/*
├─ workers/      off-main-thread compute                ├─ ai: openai, gemini, anthropic
└─ localStorage + IndexedDB   ALL user data (Class A)   └─ external: cmc, news, rss

                    optional, off by default
                    └─ SpacetimeDB (server/spacetimedb/) — Global Chat only
```

---

## Directories

### `src/lib/` — the core that everything else serves

- **`calculator.ts`** — position size, risk, leverage, fees, multi-target
  take-profit, performance statistics. The oldest and most load-bearing file in
  the repository. Covered by `calculator.test.ts`,
  `calculator_charts.test.ts`, `calculator_duration.test.ts` and
  `whitepaper-claims.test.ts` — the last one asserts that the numbers published
  in the whitepaper are what the code actually produces.
- **`calculators/`** — `core.ts`, `stats.ts`, `charts.ts`, `aggregator.ts`:
  the pieces `calculator.ts` composes.
- **`windows/`** — the floating-window system. `WindowBase.svelte.ts` is the
  abstract base, `WindowManager` and `WindowRegistry` orchestrate the windows,
  and `implementations/` holds the concrete ones (academy, assistant, channel,
  chart, control center, dialog, iframe, markdown, modal, symbol picker), with
  the alert panel and the modal frame living beside their components.
- **`spacetimedb/`** — generated client bindings. **Never hand-edited**; regenerate
  with `spacetime generate` instead.
- **`server/`** — code imported only by server-side entry points
  (`src/routes/api/**`, `src/hooks.server.ts`): `logger.ts` (with key redaction),
  `clientToken.ts`, `aiEndpoint.ts`, `aiProxyError.ts`, `aiRequestGuard.ts`,
  `clientAddress.ts`, `urlValidator.ts`, `sanitizer.ts`, `rateLimit.ts`,
  `cache.ts`, `klineCache.ts`, `klineCacheKey.ts`, `ollamaBaseUrl.ts`.
  Note that `appAuth.ts` is **not** here — it sits at
  `src/lib/appAuth.ts` and is client-shared (imported by `PortfolioInputs.svelte`,
  `PositionsSidebar.svelte` and the chart/iframe windows), so treat it as
  client code, not as a server boundary.
- **`physics/`, `pets/`** — the 3D/visual layer.
- `constants.ts`, `version.ts`, `chartSetup.ts`, plus the Svelte action
  directories `lib/actions/` (click-outside, portal) and `src/actions/`
  (assistant markdown, burn, markdown, tracking, input enhancements) — there is
  no flat `actions.ts`.

### `src/stores/` — Svelte 5 rune state

One store per topic, tests beside them. `*.svelte.ts` because they use runes.

`trade`, `results`, `market` (plus `market/` helpers), `account`,
`accountVerification`, `journal`,
`settings` (plus `settings/` helpers — `settingsTypes`, `persistenceSchema`,
`tracking`, `secretsLoader`, `migrations`, `accounts`, `aiProviders` (a
re-export barrel for the pure registry in `src/lib/ai/aiProviders.ts`),
`resets`, `sourceScan`, and the `core`/`display` sub-stores), `preset`, `notes`, `favorites`,
`analysis`, `indicator`, `news`, `ai`, `chat`, `modal`, `ui`, `effects`,
`quiz`, `fireStore`, `alerts`, `alertPanel`, `drawings`, `externalChannels`,
`externalDeliveryLog`, `confirmationPolicy`, `entitlement`,
`notifications`, `notificationSound`, `onboarding`, `paperTrading`,
`riskLimits`, `tpsl`.

Imperative adapters that only orchestrate stores live here too rather than in
`src/lib/`: `navigation/open-entry.ts`, `alerts/openAlertPanel.ts`,
`alerts/openAutomationDesk.ts`, `academy/useLiveExplanation.svelte.ts`.

`settings/secretsLoader.ts` is the sensitive one: it holds `SENSITIVE_KEYS`, the
credentials encrypted with the device key (IndexedDB-backed, with a canary that
detects a lost key instead of decrypting to garbage).

`settings.svelte.ts` is a facade since FEAT-0342 /
[ADR-0024](adr/0024-settings-store-split-behind-facade.md): the `display` and
`core` schema groups live in the `DisplaySettingsStore` /
`CoreSettingsStore` sub-stores (field counts are in
`persistenceSchema.ts`, not repeated here), and autosave tracking
is a declared list in `tracking.ts` (generated from the schema, not a
`toJSON()` side effect). The manager keeps every field name via delegating
getters/setters, so consumers keep importing `settings.svelte.ts` unchanged (facade-compatible). The
account cluster (`apiProvider`, accounts, credentials) deliberately stays on
the manager as coordinator — atomic identity writes, Class A lock
orchestration.

### `src/services/` — logic and I/O

After `components/`, the largest module directory, with tests alongside. The
groups that matter:

| Group | Modules | Note |
| --- | --- | --- |
| **Exchange boundary** | `src/services/exchange/` (`types.ts`, `bitunixAdapter.ts`, `bitgetAdapter.ts`, `registry.ts`, `errors.ts`) | The one interface every venue sits behind. Components, stores and calculations import `services/exchange` and nothing venue-specific — enforced by `src/tests/architecture/exchange_boundary.test.ts`. A verb the venue cannot perform is refused here before it travels: reads resolve empty, writes throw `ExchangeUnsupportedError` — [ADR-0008](adr/0008-refuse-unsupported-verbs-before-they-travel.md), enforced verb by verb in `src/services/exchange/unsupportedVerbs.test.ts`. [FEAT-0016](backlog/features/FEAT-0016-exchange-adapter-interface.md), [ADR-0007](adr/0007-exchange-adapter-boundary.md) |
| **Exchange implementations** | `bitunixWs.ts`, `bitgetWs.ts`, `tradeService.ts` (+ `trade/` lanes), `syncService.ts`, `apiService.ts`, `connectionManager.ts` | What the adapters delegate to. `connectionManager` keeps the connection lifecycle; moving each socket behind its own adapter is [FEAT-0227](backlog/features/FEAT-0227-adapter-owns-its-socket.md). `tradeService.ts` is a facade since FEAT-0342: the order paths live in `src/services/trade/` lanes (`tradeErrors`, `tradeParams`, `payloadCodec`, `dispatchSession`, `pairMeta`, `tpSlService`, `accountSettings`, `positionLifecycle`, `flashClose`, `modifyOrder`, `placeOrder`, `addToPosition`, `closePosition`, `closeAllPositions`, `gridOrder`) and the manager keeps thin delegates (facade-compatible, no consumer needed changes). `signedRequest` stays on the manager deliberately — it is the FEAT-0011 enforcement point |
| **Order state** | `omsService.ts`, `rmsService.ts` | Order and risk management. `rmsService` holds the risk limits and the kill switch and reports them to the gate — [FEAT-0013](backlog/features/FEAT-0013-risk-limits-and-kill-switch.md) |
| **Order audit** | `orderAuditService.ts` | Append-only local record of every submission attempt, refusals included. Class A, redacted before writing — [FEAT-0015](backlog/features/FEAT-0015-order-audit-trail.md) |
| **Paper trading** | `paperExchange.ts`, `paperTradingService.ts` | A simulated exchange behind the transport. Live and paper differ at one call site in `tradeService.signedRequest` — [FEAT-0012](backlog/features/FEAT-0012-paper-trading-mode.md) |
| **Execution gate** | `orderGate.ts` | The one checkpoint between order construction and transport. `tradeService.signedRequest` refuses a state-mutating order without a pass from it — see [FEAT-0011](backlog/features/FEAT-0011-preflight-order-verification.md) |
| **Order placement** | `orderPlacementService.ts`, `exchangeCapabilities.ts` | Entry plus its protection as one unit, then verified separately — an attached stop that was dropped looks like a success until someone looks. Never auto-closes an unprotected entry — [FEAT-0021](backlog/features/FEAT-0021-order-types.md) |
| **Calculation** | `calculatorService.ts`, `calculationStrategy.ts`, `tradeCalculator.svelte.ts` | Orchestrates `lib/calculator.ts` |
| **Technicals** | `technicalsService.ts`, `wasmCalculator.ts`, `activeTechnicalsManager.svelte.ts` | Two engines behind one service: WASM, JS |
| **Rule engine** | `src/services/alertEngine/` (`armRule.ts`, `botStore.ts`, `botOrders.ts`), `src/lib/rules/` (schema, types) | `RuleDocument` evaluation on candle close, firing into the sink in `src/stores/alerts.svelte.ts`; plus the Automation envelope: alerts promote to `simulate` bots, bot orders submit through `orderPlacementService` into the same gate — [ADR-0012](adr/0012-a-strategy-is-checkable-data-not-code-and-not-a-model-s-opinion.md), [ADR-0020](adr/0020-automation-envelope-promotion-and-simulate-bots.md) |
| **Analysis** | `marketWatcher.ts`, `marketAnalyst.ts`, `chartPatterns.ts`, `candlestickPatterns.ts`, `mdaService.ts` | |
| **Data** | `storageService.ts`, `dbService.ts`, `backupService.ts`, `csvService.ts`, `serializationService.ts`, `dataRepairService.ts` | `localStorage` and IndexedDB |
| **External** | `newsService.ts`, `cmcService.ts`, `rssParserService.ts`, `imgbbService.ts`, `discordService.ts` | |
| **Cloud** | `cloudService.ts` | The **only** SpacetimeDB client. Optional, off by default |
| **Security** | `cryptoService.ts` | Web Crypto, AES-GCM, PBKDF2 |

### `src/utils/` — helpers, and the server-side venue transport

Two things here are load-bearing and easy to miss:

- **`server/`** — the outbound transport to the venues, imported only by
  server-side code (`src/routes/api/**`, `src/lib/server/`): `venues/` (`bitget`,
  `bitunix`, `types`, `upstreamRetry`, `index`), the per-venue builders
  `bitget.ts` and `bitunix.ts`, `presignedEnvelope.ts`, `fetchWithTimeout.ts`,
  `httpErrors.ts`, `marketDataError.ts`, `symbolParam.ts`,
  and `exchangeResponse.ts` (which owns `readExchangeJson`, the
  19-digit-ID-safe reader).
- **`technicalsCalculator.ts` / `indicators.ts`** — the JS indicator path.

`crypto/`, `exchange/` and `safeJson.ts` (the 19-digit-ID guard) round it out.
There is a second logger at `src/services/logger.ts`, distinct from
`src/lib/server/logger.ts`.

### `src/components/` — UI

`inputs/` (trade parameters), `results/` (calculation output), `layout/`,
`alerts/` (alert definitions), `settings/` (seven tabs: AI, Chart, Cloud,
Connections, System, Trading, Visuals, plus indicator configuration),
`shared/`.

### `src/routes/`

- **`[[lang]]/`** — the SEO pages, with optional language prefix: `(seo)/`
  holds academy, changelog, guide, privacy and whitepaper. The app shell itself
  is `src/routes/+page.svelte` / `+layout.svelte`. German and English;
  new UI text goes in **both** `src/locales/locales/{de,en}.json`.
- **`api/`** — server routes. Exchange proxies (`klines`, `tickers`, `orders`,
  `positions`, `position-tiers`, `trading-pairs`, `funding-rate`, `balance`,
  `account`, `account-settings`, `leverage-margin-mode`, `tpsl`, `bitget/contracts`,
  `sync/*`), AI proxies
  (`ai/{openai,gemini,anthropic,ollama,openrouter}` plus `openai-responses`,
  each chat venue except `openai-responses` with its own `models` sub-route,
  and `sentiment`), external data
  (`external/{cmc,news,article-content,check-frame-support}`, `rss-fetch`,
  `fear-greed`, `open-interest`), auth
  (`auth/token`), plus `health` and `stream-logs`.

  `checkClientToken` guards every route that spends credentials or reads
  account data — [ADR-0002](adr/0002-api-authentication-fails-closed.md) makes
  that fail closed. Three groups are deliberately open instead: `auth/token`
  (rate-limited, issues the client token), `health`, and the public market-data
  routes (`klines`, `tickers`, `funding-rate`, `position-tiers`,
  `trading-pairs`, `bitget/contracts`, `fear-greed`, `open-interest`) — they
  carry no credentials and no user data. `stream-logs` is guarded by `LOG_STREAM_KEY` rather than a client token.
  Exchange responses are read through
  `readExchangeJson` rather than `response.json()`, because `JSON.parse` rounds
  19-digit order IDs; `src/routes/api/sync/orders/security.test.ts` guards it.

### `src/workers/`, `technicals-wasm/`

`technicals.worker.ts` keeps indicator computation off the main thread.
`technicals-wasm/` is the Rust/WASM indicator module, built by
`scripts/build_wasm.sh`, which `npm run dev` and `npm run build` run first.
`technicals-wasm/src/rule/` is the rule evaluator for `RuleDocument`s — one
condition language for alerts, bots and (later) backtests, evaluated on candle
close, never per tick.

### `src/types/`

Zod schemas and TypeScript types. `apiSchemas.ts`, `orderSchemas.ts`,
`accountSchemas.ts`, `newsSchemas.ts`, plus per-exchange types and validation
(`bitunix.ts`/`bitunixValidation.ts`, `bitget.ts`/`bitgetValidation.ts`).

Exchange payloads are validated at the boundary. Where a schema and a handler
disagree, that is a bug rather than a style question — see
[BUG-0001](backlog/bugs/BUG-0001-bitget-ws-field-mismatch.md).

### `server/spacetimedb/`

The optional server module. Two tables of user data — `global_message` with
`sender`, `text`, `sent_at`, and `sender_activity` (`sender`, `window_start`,
`count`, `last_sent_at`), which is the identity-keyed rate-limit window and is
therefore user data too — plus a scheduled retention sweep. Its own generated
bindings are never hand-edited.

---

## Data, and where it is allowed to be

The single most important thing to understand before changing anything.

| Class | What | Where it may live |
| --- | --- | --- |
| **A** | Journal, settings, credentials, presets, notes, trade drafts | `localStorage`, plus IndexedDB for the trading journal (`CachyJournalDB`), the device key, and the credentials encrypted with it. Never on a Cachy-operated server — not as telemetry, not in a crash report, not in a debug log |
| **B** | Currently only Global Chat message content | A Cachy-operated server, under four conditions: opt-in and off by default, authenticated, minimal, non-essential |
| **C** | Public market data and derived analysis | Anywhere — but never joined to a user identity |

[ADR-0001](adr/0001-local-first-boundary.md) defines A and B.
[ADR-0004](adr/0004-spacetimedb-data-scope.md) adds C and the
user-operated-instance distinction. [ADR-0003](adr/0003-edition-boundary.md)
forbids core code from importing the server client at all.

The one exception, and it is narrow: API keys are the credential of a
**user-initiated** exchange request. Since
[ADR-0013](adr/0013-client-side-exchange-signing.md) they never transit as raw
secrets at all — the browser signs the request with WebCrypto and the proxy
forwards the signature (Bitget's `ACCESS-PASSPHRASE` transport header is the
single named exception). That is not persistence and it does not go to a Cachy
data store.

---

## Rules with teeth

Each of these is enforced by something, not just written down.

| Rule | Enforced by |
| --- | --- |
| Svelte 5 runes only — no `export let`, `$:`, `createEventDispatcher`, `<slot>` | Review, `npm run check` |
| `decimal.js` for every price, amount and balance | Review. Native `number` here is a rounding error waiting to become a loss |
| No hardcoded colours — CSS variables only, paired classes from `themes.css` | 20+ themes break visibly otherwise |
| Filled controls use `--btn-<role>-*`, foreground text/icons `--<role>-ink` or a text token, focus uses `--focus-ring-color`, input boundaries `--input-border-color`, disabled floor 0.75, no text/icons on semantic tints or dimmed with opacity; no raw semantic foreground or hardcoded foreground hex | `src/themes.buttonContrast.test.ts`, `tests/e2e/theme-contrast.spec.ts`, [ADR-0038](adr/0038-contrast-tokens-for-controls-and-indicators.md) |
| Every `$effect` registering a listener returns a cleanup | Review only. `scripts/detect_leaks.cjs` exists but is wired into neither `package.json` nor CI, only warns (never fails) and inspects `setInterval`/`clearInterval` — not listener registration |
| No `any`, no unused vars | ESLint, both at `error`, backlog at zero |
| New UI text exists in German **and** English | `scripts/lint-i18n.js` in CI |
| Every env var read is in `.env.example` | `src/tests/env_documentation.test.ts` |
| Backlog front matter is valid and the index is current | `npm run backlog:check` |
| The position mode is written only through its stamping setter | `scripts/audit-account-state.mjs` in CI, and private fields in `account.svelte.ts` |
| Account state is read under an ordering ticket, and two values are never paired across time | [ADR-0015](adr/0015-account-state-is-read-under-a-ticket-and-never-paired-across-time.md) — the ticket is branded, the pairing rule is review |
| The import graph does not get more entangled | `scripts/arch-cycles.mjs` and `src/tests/architecture/cycle_ratchet.test.ts`, against a burn-down baseline in `scripts/arch-cycles.baseline.json` |

### The cycle ratchet

The ESLint boundaries judge one file at a time. Whether module A and module B
can still reach each other is a graph property, so it is measured separately:
`scripts/arch-cycles.mjs` walks the static import graph, and
`src/tests/architecture/cycle_ratchet.test.ts` fails when a cycle grows, a new
cycle appears, or a layer pair gains edges.

It measures two graphs — value imports, and those plus runtime `import()` — and
freezes only the uphill layer pairs and the cycles. Type imports are erased by
the compiler and are not counted, which is why the 2026-11 audit's "237 files"
is larger than the 197 reported here: reproducing 237 needs
`import("./x").Member` type references counted as edges as well. The reasoning
is in the script's header; read it before changing the baseline.

A component importing from a service is what the layering wants, so downhill
counts are reported but never gated. Only the direction that is a violation is
ratcheted.

```bash
npm run check:cycles                            # report, then check
npm run check:cycles -- --update-baseline       # refuses to raise a value
npm run check:cycles:baseline                   # the same, against the merge base
```

The baseline only goes down. Lower it in the PR that removes the cycle or the
edge — never in a PR that adds one.

Both files travel in the same commit, so the test above cannot tell a burn-down
from a baseline raised by hand to accommodate a regression: `--update-baseline`
refuses a raise, editing the JSON does not. That is why CI's `arch-ratchet` job
runs `scripts/arch-baseline-guard.mjs` as well: it reads the baseline from the
**merge base** and fails if any frozen pair rose or the frozen cycle mass grew.
It fails closed when the history is missing, so the job needs `fetch-depth: 0`.

---

## Verifying a change

```bash
npm run check                  # svelte-check — required before completion; mid-task cadence by blast radius
npm test                       # full unit suite
npx vitest run <path>          # one file
npm run test:e2e               # Playwright
npm run test:perf              # wall-clock/heap tests, deliberately outside the gate
```

The `/verify` skill runs the relevant subset and reports honestly. Per
`AGENTS.md`: verification, not assertion — a change is done when a test proves
it, not when it compiles.

`npm run test:perf` is separate on purpose: those tests compare wall-clock
measurements and a single GC pause moves them more than a real regression
would. The reasoning is in
[`archive/engineering-log-2026-h1.md`](archive/engineering-log-2026-h1.md),
item 18.
