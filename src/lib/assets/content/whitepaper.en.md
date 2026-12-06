# Cachy Technical Whitepaper

**Last Updated:** December 2026
**Verified Against Code:** The architecture, mathematics and security chapters have been checked against the implementation, and the worked example in chapter 3 is covered by an executable test (`src/lib/whitepaper-claims.test.ts`). File, path and command references below are maintained best-effort; known deviations are recorded in `docs/REPO-AUDIT.md`, section 6.

---

## Executive Summary

Cachy is a privacy-centric, local-first crypto trading companion designed to bridge the gap between professional trading terminals and user-friendly portfolio trackers. Unlike traditional cloud-based platforms that store sensitive user data (API keys, trade history) on centralized servers, Cachy adopts a **Local-First** architecture. This ensures that the user retains absolute control over their data while benefiting from institutional-grade analytics, real-time risk management, and seamless exchange integration.

Cachy is no longer purely a position-size and risk manager. The same local-first core now carries a rule engine, and through it the trader builds his own bots:

> The trader can create **any bot he wants** — from a plain alarm to a strategy with his own exits. He keeps the **complete overview** of everything running, including bots that have not yet acted, and can **change any running strategy at any time without losing the track record**.

A bot is the trader's own rule, armed by a person and evaluated on the device — never a signal Cachy sells.

The platform is built on a modern, reactive tech stack (SvelteKit, TailwindCSS, WebSocket) to deliver a "desktop-class" experience in the browser. It prioritizes **Capital Protection ("Money First")**, **User Experience ("User First")**, and **Data Sovereignty ("Community First")**.

This document serves as a comprehensive technical manual for developers, investors, and stakeholders, detailing the system architecture, mathematical core, security protocols, and future scalability roadmap.

---

## Table of Contents

1. [Product Philosophy & Core Values](#1-product-philosophy-core-values)
2. [System Architecture](#2-system-architecture)
3. [Core Logic & Mathematics ("The Heart")](#3-core-logic-mathematics-the-heart)
4. [The Trade Lifecycle ("The Nervous System")](#4-the-trade-lifecycle-the-nervous-system)
5. [External Integrations & Data Feeds](#5-external-integrations-data-feeds)
6. [Security & Privacy Model](#6-security-privacy-model)
7. [Scalability & Future Roadmap](#7-scalability-future-roadmap)
8. [Developer Guide](#8-developer-guide)

---

## 1. Product Philosophy & Core Values

Cachy was not built as just another trading terminal; it was architected to solve specific pain points in the retail trader's workflow: latency, complexity, and lack of true data ownership.

### User First: The "Speed of Thought" Interface

Trading decisions happen in milliseconds. Cachy's UI is designed to reduce "Time-to-Action".

- **Zero-Latency Interaction**: By utilizing Svelte's compile-time reactivity, UI updates (e.g., toggling a chart, filtering a table) happen instantly without Virtual DOM overhead.
- **Context-Aware Inputs**: The "Trade Setup" module automatically listens to the active symbol's price via WebSocket, pre-filling entry prices and calculating Stop Losses based on real-time volatility (ATR).
- **Progressive Web App (PWA)**: The application installs natively on desktop and mobile, offering an "App-like" feel with offline capabilities and removed browser chrome.

### Money First: Risk Management as a First-Class Citizen

Most terminals focus on _execution_ (buying/selling). Cachy focuses on _preservation_.

- **Risk-Centric Input**: Users do not enter "Amount to Buy". They enter "Risk Amount ($)". The system mathematically reverse-engineers the correct position size based on the Stop Loss distance.
- **Visualized Exposure**: Risk/Reward ratios are calculated dynamically. If a trade violates the user's risk profile (e.g., >3% risk), the UI visually warns the user (Red/Danger states).
- **Fee Transparency**: Funding rates and trading fees are not hidden footnotes; they are integrated into the Net PnL calculations to show the _true_ cost of a trade.

### Community First: The Privacy Manifesto

In an era of data breaches, Cachy takes a radical stance: **We don't want your data.**

- **No User Database**: There is no "Sign Up" form. No email collection. No password database to hack.
- **Local Storage**: All settings and trade journals stay in the browser's `localStorage`; exchange API keys and credentials are encrypted at rest with a device key kept in IndexedDB.
- **Transparent Code**: The codebase is open for inspection. Standard usage analytics are enabled by default and can be switched off under Settings → System → Performance ("Usage Statistics").

### The Bot Era: Your Own Bots, Locally

The direction of the bot epic (`docs/backlog/features/FEAT-0805-bot-system-v2-from-conditional-orders-to-strategies.md`), in delivery now — the plan treats all three of these traders as first-class:

- **The alert trader** arms an alert and wants it to announce, never act (shipped).
- **The promoter** starts with the alert, then lets a derived copy act — as a simulated bot on the paper account — once the alert has proven itself (shipped).
- **The strategist** writes the bot directly: entry conditions, size, stop, exits — no detour through an alert (shipped: direct creation and exits, `FEAT-0811`, `FEAT-0809`/`FEAT-0810`).

What a bot is, in one sentence: a rule the trader wrote — data, validated on the way in, never executable code (`docs/adr/0012-a-strategy-is-checkable-data-not-code-and-not-a-model-s-opinion.md`) — armed by a person, evaluated locally on the device, on candle close by default. A bot trades the paper account by default; an opt-in live grid can trade a bound Bitunix account inside the trader's own limits (`docs/adr/0031-a-live-grid-trades-one-account-inside-the-traders-own-limits.md`), and every bot order passes through the same verification gate as a manual click (`docs/adr/0020-automation-envelope-promotion-and-simulate-bots.md`): a mandatory stop, the venue's precision limits, the account's hard risk limits, the kill switch. The protection parity between the manual trade form and bots is tracked in `docs/bot-parity.md`.

One vocabulary note, because it prevents a costly expectation: a waiting bot **behaves** like a resting conditional entry — but it is **not an order**. Where that metaphor ends is documented in exactly one place: `docs/alert-system.md`, section "Bot vs. order".

Cachy makes no performance or profitability claim about any bot, template or strategy. Ownership (a bot owning the position it opens), recurrence (a firing policy with limits) and per-version track records are shipped; the bot epic's remaining stages are planned.

---

## 2. System Architecture

### High-Level Overview

Cachy operates as a **Monolithic Frontend with a Thin Proxy Backend**.

- **Frontend**: A rich Single Page Application (SPA) powered by SvelteKit. It handles 95% of the logic, including data processing, chart rendering, and state management.
- **Backend (Serverless/Node)**: A lightweight API Proxy layer hosted within SvelteKit (`src/routes/api/`). Its primary purpose is to forward pre-signed requests to exchanges (Bitunix/Bitget) — the browser signs via WebCrypto, the proxy verifies the envelope and relays it — and to handle AI-driven diagnostics.

### Technology Stack

| Layer         | Technology              | Justification                                                                                                                                       |
| ------------- | ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Framework** | **SvelteKit**           | Provides SSR/CSR hybrid, file-based routing, and superior performance compared to React/Next.js due to lack of Virtual DOM.                         |
| **Language**  | **TypeScript**          | Strict typing is non-negotiable for financial applications to prevent floating-point errors and `undefined` states.                                 |
| **Styling**   | **TailwindCSS**         | Utility-first CSS allows for rapid UI iteration and consistent theming (Dark/Light/VIP modes).                                                      |
| **State**     | **Svelte 5 Runes**      | Universal reactivity (`$state`, `$derived`) enables fine-grained updates without boilerplate.                                                       |
| **Math**      | **Decimal.js**          | IEEE 754 floating-point arithmetic (standard JS numbers) is unsafe for finance (e.g., `0.1 + 0.2 !== 0.3`). Decimal.js ensures arbitrary precision. |
| **Charts**    | **Chart.js**            | Canvas-based rendering for high-performance visualizations (Equity Curves, Scatter Plots) capable of handling thousands of data points.             |
| **UI/UX**     | **VisualBar component** | `src/components/shared/VisualBar.svelte` — graphical risk/reward visualisation in the calculator, positioned via CSS for real-time updates.          |
| **Indicators**| **Rust / WebAssembly**  | `technicals-wasm/` compiles to WASM for indicator maths; `src/utils/indicators.ts` (~1,500 lines) and `src/utils/technicalsCalculator.ts` hold the TS side. |
| **Compute**   | **WebGPU**              | `src/services/webGpuCalculator.ts` with 16 WGSL compute shaders plus a shared `common.wgsl` in `src/shaders/`, for work too heavy for the main thread.                          |
| **Threading** | **Web Workers**         | `src/workers/technicals.worker.ts` for indicator computation, plus `galaxy.worker.ts` and `tradeFlow.worker.ts` under `src/components/shared/backgrounds/`, keeping heavy work off the UI thread. |
| **Realtime DB**| **SpacetimeDB**        | `server/spacetimedb/` plus generated client bindings in `src/lib/spacetimedb/`. Backs the optional Global Chat only — see chapter 6.                |
| **AI**        | **OpenAI · Gemini · Anthropic · OpenRouter · Ollama** | SDKs/proxies are present; the assistant and market analyst reach AI providers browser-direct by default — the server relay is an opt-in fallback for providers without CORS support (ADR-0019).                        |
| **Charts**    | **lightweight-charts**  | Used alongside Chart.js for price charts; `three` powers the visual background effects.                                                             |
| **Validation**| **Zod**                 | Strict schema validation on inbound exchange WebSocket payloads, so malformed market data is rejected rather than cast.                             |
| **Testing**   | **Vitest · Playwright** | Vitest shares configuration with Vite; Playwright covers end-to-end flows.                                                                          |

### Client-Side State Management (Universal Reactivity)

Cachy leverages **Svelte 5 Runes** for state management, abandoning legacy stores for `.svelte.ts` modules that provide universal reactivity. This ensures that state logic is portable and type-safe.

1. **`account.svelte.ts`**: The "Single Source of Truth" for the user's wallet.
   - _Tracks_: Open Positions, Active Orders, Wallet Balances.
   - _Implementation_: Uses `$state` for mutable data and `$derived` for real-time margin calculations.
2. **`market.svelte.ts`**: High-frequency market data.
   - _Tracks_: Prices, Funding Rates, Order Book Depth.
   - _Optimization_: Uses a dictionary map `Record<string, MarketData>` for O(1) access complexity when updating prices.
3. **`trade.svelte.ts`**: The "Drafting Board".
   - _Tracks_: User inputs for a _potential_ trade (Entry, SL, TP) before execution.
   - _Persistence_: Automatically syncs to `localStorage` so users don't lose work on refresh.
4. **`journal.svelte.ts`**: The Historical Record.
   - _Tracks_: Array of `JournalEntry` objects (closed trades).
   - _Analytics_: Serves as the raw dataset for the `calculator.ts` analytics engine.

### Backend-for-Frontend (BFF) & Proxy Layer

Located in `src/routes/api/`, this layer acts as a security gateway.

**The Problem**: Exchange APIs (Bitunix) require requests to be signed with an `API_SECRET`. If we make these requests from the browser, we must expose the Secret to the user's DevTools.

**The Solution (ADR-0013, completed)**:

1. Client signs the request in the browser with `API_SECRET` via WebCrypto (`src/utils/crypto/exchangeSigning.ts`) — Bitunix double-SHA256, Bitget HMAC-SHA256-Base64.
2. Client sends the pre-signed envelope to `POST /api/sync/orders`: `API_KEY`, timestamp, nonce and signature in custom headers (transported via HTTPS), alongside the payload. The secret itself is the HMAC key and never leaves the device.
3. Server (Node.js context) receives the envelope and rebuilds the exact bytes the client claims to have signed.
4. Server compares the two (`PRESIGNED_DIVERGENCE` on mismatch) and forwards the client's bytes to the exchange API verbatim — it cannot re-sign, because it never sees the secret.
5. Server returns the JSON result to Client.

_Note: raw exchange secrets never leave the device. The server is stateless and does not log or store credentials; a compromised runtime holds at most an API key (plus the Bitget passphrase, which cannot produce a signature without the secret). Per ADR-0013, all REST trade/sync routes migrated to this envelope; the WebSocket private-channel login already signed in the browser._

---

## 3. Core Logic & Mathematics ("The Heart")

The mathematical heart of Cachy is reached through `src/lib/calculator.ts`, which is a thin facade — the implementation lives across the modules under `src/lib/calculators/` (core metrics, statistics, charts, aggregation, and the grid/TP-SL math). Start at the facade, but expect to read the submodules. Together they ensure that every figure on screen is accurate to the penny, regardless of leverage or fee structure.

The worked example below is covered by `src/lib/whitepaper-claims.test.ts`, which runs these exact inputs through the calculator. If the engine and this document ever disagree, that test fails.

### Precision Finance (Decimal.js Integration)

In traditional JavaScript, `0.1 + 0.2` equals `0.30000000000000004`. This "floating point drift" is unacceptable in finance. Cachy uses the `Decimal.js` library to treat numbers as arbitrary-precision objects.

**The Pipeline**:

```typescript
// Every input is converted immediately
const risk = new Decimal(values.accountSize)
  .times(values.riskPercentage)
  .div(100);
// Operations are chained methods
const positionSize = risk.div(entry.minus(sl).abs());
```

### The Risk Engine: A Concrete Example

Most trading interfaces work forwards: _Buy 1 BTC -> What is my risk?_
Cachy works backwards: _I want to risk $100 -> How much BTC should I buy?_

**Scenario**:

- **Account Size**: $10,000
- **Risk per Trade**: 1% ($100)
- **Entry Price**: $50,000
- **Stop Loss**: $49,000 (2% distance)

**Calculation Steps**:

1. **Determine Distance**:
   $$ \Delta = | 50,000 - 49,000 | = 1,000 $$
2. **Calculate Quantity (Size)**:
   $$ Qty = \frac{Risk}{\Delta} = \frac{100}{1,000} = 0.1 \text{ BTC} $$
3. **Validation**:
   If price hits $49,000, loss is $0.1 \times 1,000 = \$100$. **The math holds.**
4. **Leverage Check**:
   Value of position is $0.1 \times 50,000 = \$5,000$.
   If user has 10x leverage, Margin Required = $500.
   _The system validates that $500 < Available Balance._

### Deep Dive Analytics: Trader Psychology

Cachy analyzes the `journalState` to find behavioral patterns.

#### 1. Multi-Timeframe ATR Scanning

_Goal: What is the true market volatility right now?_
Cachy doesn't just calculate one ATR. It executes a **Parallel Scan** of the user's favorite timeframes (e.g., 5m, 15m, 1h, 4h).

- **Architecture**: It uses `Promise.all` to fetch klines for all timeframes simultaneously, calculating the ATR for each.
- **Benefit**: The user sees a "Volatility Matrix" in the Trade Setup, allowing them to choose a Stop Loss based on short-term noise (5m) or trend reversal (4h).

#### 2. Technical Analysis Engine

_Goal: Provide standard indicators without external charting libraries._
The `technicalsService.ts` routes calculation via `calculationStrategy` to our own **Rust/WebAssembly module** (`technicals-wasm/`) or its TypeScript counterpart to compute:

- **Oscillators**: RSI, Stochastic, CCI, Awesome Oscillator, ADX, Momentum.
- **Trend**: SMA, EMA, MACD.
- **Pivot Points**: Calculated manually from the previous day's High/Low/Close.

**Upgrade (January 2026)**: Migrated from `technicalindicators` to our own WASM implementation for exact alignment with industry-standard reference implementations. The WebAssembly-based implementation offers maximum accuracy and uses the same algorithms as professional trading platforms. In the latest iteration, we have further optimized this by transitioning to pure TypeScript implementations where possible to remove WASM dependencies and improve load times on mobile devices.

This data is visualized in the **Technicals Panel**, a dedicated overlay for rapid market assessment.

#### 3. Context-Aware Intelligence (The AI Core)

_Goal: A trading assistant that knows the market, not just the chart._

Cachy integrates a **Context-Aware Chatbot** (the assistant and market analyst support OpenAI, Gemini — including 3.5-flash-lite, the current default — Anthropic, OpenRouter and Ollama; browser-direct by default, with the server relay as an opt-in fallback, ADR-0019) that goes beyond simple text generation. It has read-access to real-time market data layers:

1. **News Context**: Via a privacy-preserving proxy, the AI fetches top headlines from CryptoPanic and NewsAPI to understand current sentiment (Bullish/Bearish).
2. **Fundamental Context**: It accesses CoinMarketCap (CMC) data to understand market cap dominance, volume trends, and project rankings.
3. **Trade History Context**: The AI can analyze the user's recent trades (configurable, default 50) to identify behavioral patterns (e.g., "You are over-trading after losses"). Journal, portfolio and trade-setup context leaves the device only with your explicit, revocable opt-in consent; without it the assistant uses market-wide data and chat input only.

**Privacy Note**: All external data fetching is proxied. The AI provider never sees the user's IP address when fetching news, and API keys for news services are stored locally.

#### 4. Chronobiological Analysis (Timing)

_Goal: Do you trade better before lunch?_
The system iterates through every closed trade and buckets the PnL by Hour of Day (0-23) and Day of Week (0-6).

- **Implementation**:

  ```typescript
  hourlyNetPnl[hour] = hourlyNetPnl[hour].plus(pnl); // simplified illustration
  ```

- **Result**: A heat map showing "Danger Zones" (e.g., Friday Afternoons) where the trader historically loses money.

### The Journal Deep Dive System (10 Specialized Analytics Tabs)

Beyond basic analytics, Cachy provides a complete **Deep Dive Analytics System** with 10 specialized tabs:

**1. Performance** - Rolling Metrics over sliding windows:

- Rolling Win Rate (last 20 trades)
- Rolling Profit Factor
- Rolling SQN (System Quality Number): `SQN = (√N × Ø R) / σ(R)` with quality levels (poor below 1.6, average from 1.6, good from 2.0, excellent from 2.5)

**2. Execution** - Execution quality:

- MFE vs MAE scatter plot (in R-multiples) with efficiency lines
- Six-segment trade classification doughnut

**3. Leakage** - Identifies "Profit Leaks":

- Profit Retention Waterfall (Gross PnL → Fees → Net PnL)
- Strategy Leakage (loss-making tags)
- Time Leakage (Worst Trading Hours)

**4. Time** - Time-based patterns:

- Hourly PnL with Gross Wins/Losses
- Day of Week Analysis
- Duration vs PnL Scatter Plot
- Duration Buckets (0-15min, 15-30min, etc.)

**5. Risk** - Risk Management Validation:

- R-Multiple Distribution Histogram
- Risk vs Realized PnL Correlation

**6. Market** - Performance by Market Conditions (Trending, Ranging, Volatile)

**7. Strategies** - Tag-based Attribution:

- Strategy Evolution over time
- PnL per Tag (requires consistent tagging)
- Strategy Comparison with Win Rate, PF, Expectancy per Tag

**8. Behavior** - Behavioral Finance:

- Win Streak and Loss Streak visualizations
- Overconfidence/Tilt Detection after long series

**9. Forecast** - Monte Carlo Simulation for probabilistic future projections based on historical R-Multiple distribution (minimum 5 trades required).

**10. System Quality** - Statistical system assessment:

- Rolling SQN curve over the trade history
- Current SQN with classification badge

**Implementation**: All calculations are performed in `src/lib/calculators/` (charts.ts, stats.ts) with Decimal.js for financial precision.

### Performance Dashboard (5 Core Analytics Tabs)

The Performance Dashboard provides real-time insights across 5 specialized views:

**1. Performance Tab**:

- Equity Curve (capital progression)
- Drawdown Chart (Max DD from All-Time High)
- Monthly PnL Bar Chart

**2. Quality Tab**:

- Win Rate Chart
- Trading Stats Dashboard:
  - Total Win Rate (highlighted: positive ≥50%, neutral below)
  - Profit Factor (highlighted at ≥1.5; below that neutral)
  - Expectancy ($ per Trade)
  - Avg Win/Loss Ratio
  - Long/Short Win Rate Split

**3. Direction Tab**:

- Long vs Short PnL Comparison
- Direction Evolution (cumulative over time)
- Directional Bias Detection

**4. Discipline Tab**:

- Hourly PnL Heatmap (0-23h)
- Risk Consistency Validation
- Streak Statistics (longest Win/Loss series)

**5. Costs Tab**:

- Gross vs Net PnL Comparison
- Cumulative Fees Line Chart
- Fee Breakdown Donut (Trading vs Funding Fees)

**Technical Details**: Chart.js Canvas Rendering for performance with 1000+ data points, Svelte 5 rune state for real-time updates.

### Advanced Trading Metrics

Cachy implements institutional metrics that go beyond standard Win Rate:

**SQN (System Quality Number)**:

```
SQN = (√Number of Trades × Average R-Multiple) / σ(R-Multiple)
```

Interpretation: Statistical measure of system quality. Excellent from 2.5 (good from 2.0, average from 1.6); below 1.6 needs revision.

**MAE (Maximum Adverse Excursion)**:

```
MAE = Max(Entry - Lowest Price during Trade)
```

Shows how far the trade went against the trader before recovery.

**MFE (Maximum Favorable Excursion)**:

```
MFE = Max(Highest Price - Entry during Trade)
```

Shows unrealized peak profit.

**Efficiency**:

```
Efficiency = (Realized PnL / MFE) × 100%
```

Efficiency = (Realized PnL / MFE) × 100%. As a rule of thumb, above ~80% suggests good exit timing and below ~50% suggests early exits.

**R-Multiple System**:
Normalizes trades relative to initial risk:

```
R = Realized PnL / Initial Risk Amount
```

Enables comparability across different account sizes.

**Implementation**: All metrics are calculated in `calculator.ts` (Stats module), visualized via Chart.js.

### Tag System & Strategy Attribution

Cachy's Tag System enables qualitative analysis:

**Tag Categories**:

- Strategies: `Breakout`, `Reversal`, `Support/Resistance`
- Mistakes: `FOMO`, `Revenge`, `TooEarly`
- Setups: `LongSetup`, `ShortSetup`, `Scalp`

**Features**:

- Multi-Tag Support per Trade
- Tag-based PnL Aggregation
- Strategy Leakage Detection (which tags systematically lose money)
- Tag Evolution Charts (PnL development per tag over time)

**Data Structure**: Tags are stored as String Array in `JournalEntry`, CSV Import/Export preserves tags.

---

## 4. The Trade Lifecycle ("The Nervous System")

To understand how Cachy functions, we trace the lifecycle of a single trade from **Ideation** to **History**.

### Phase 1: Ideation (The Input Layer)

_Component: `TradeSetupInputs.svelte`_

1. **User Input**: User types "BTC".
2. **Unified Analysis Fetch**: The component calls `app.fetchAllAnalysisData()`, which triggers a coordinated data harvest.
3. **Parallel Execution**:
   - **WebSocket**: Connects to `ticker` channel for real-time price.
   - **REST API (Price)**: Fetches the latest price snapshot.
    - **REST API (ATR)**: Fetches recent Kline history for the _primary_ timeframe (limit configured per caller) for RSI/ATR calculation.
   - **Multi-ATR Scan**: Simultaneously fetches klines for _secondary_ timeframes (1h, 4h) in the background.
4. **Auto-Fill**: The system uses the primary ATR to suggest a "safe" Stop Loss price (e.g., $Entry - 1.5 \times ATR$).

### Phase 2: Execution (The Proxy Layer)

_Component: `TradeSetupInputs.svelte` -> `apiService.ts`_

1. **User Action**: Clicks "Long".
2. **Payload Construction**: The App bundles Entry, SL, TP, and Size into a standardized JSON.
3. **Proxy Call**: `POST /api/orders`.
4. **Signing**: The browser signs the request with the user's API Secret via WebCrypto (ADR-0013); the Node.js proxy forwards the pre-signed envelope without ever seeing the secret.
5. **Exchange Confirmation**: Bitunix returns an Order ID.

### Phase 3: Monitoring (The Store Layer)

_Component: `PositionsSidebar.svelte`_

1. **Socket Event**: Bitunix pushes an order update over the private WebSocket channel.
2. **Store Update**: `accountState` (`src/stores/account.svelte.ts`) receives the event. It sees status `FILLED`.
3. **Atomic State Change**:
   - The "Pending Order" is removed from `openOrders`.
   - A new "Position" is created in `positions`.
4. **UI Render**: The Sidebar instantly animates the new position into view.

### Phase 4: Closing & Journaling (The Sync Layer)

_Component: `syncService.ts` (Sync Logic)_

1. **Closure**: User clicks "Close" or SL is hit.
2. **History Fetch**: The app polls `get_history_positions` (for closed trades) and `get_pending_positions` (for status updates).
3. **The "Safe Swap"**:
   - The system detects a Position ID in History that matches an active ID in `accountState`.
   - It "Hydrates" the trade with final data (Realized PnL, Fees, Funding).
   - It moves the object from `accountState` (Active) to `journalState` (History).
   - It persists the new Journal Entry to `localStorage`.

---

## 5. External Integrations & Data Feeds

Cachy aims to be exchange-agnostic but currently optimizes for **Bitunix** (primary) and **Bitget** (secondary).

### Exchange Connectivity

Connectivity is handled via the `src/services/apiService.ts` abstraction layer. This allows the UI to request `fetchTicker24h('BTCUSDT')` without knowing _which_ exchange provides the data.

**Normalization Strategy**:

- Exchanges format data differently (e.g., Bitunix uses `lastPrice`, Bitget uses `price`).
- The Service layer normalizes all responses into a standard `Ticker24h` or `Kline` interface before passing data to the UI.
- _Specific Handling_: Bitunix Futures symbols often end in `.P` or `USDTP`. The normalizer strictly strips these suffixes to maintain clean UI symbols (e.g., `BTCUSDT`).

### Hybrid Data Strategy: REST Polling vs. WebSocket Streams

To balance **Responsiveness** vs. **Rate Limits**, Cachy uses a hybrid approach:

1. **Initial Load (REST)**:
   - Fetches full Order History (Pagination supported).
   - Fetches recent Kline history (for RSI/ATR calculation).
2. **Real-Time (WebSocket)**:
   - **Public Channels**: `ticker`, `trade`, `depth_book5` (plus `price`). Used for charting and price updates.
   - **Private Channels** (Bitunix): `order`, `position`, `wallet` (plus `tp_sl`). Used to update the User Dashboard. Bitget's private socket is not used (ADR-0023).
   - _Heartbeat Logic_: A "Watchdog" timer in `BitunixWebSocketService` kills and restarts the connection if no "Pong" is received within 20 seconds, to keep the stream alive.

### The "Safe Swap" Synchronization Protocol

> "Safe Swap" names a behavior, not an identifier: find the sync logic in `src/services/syncService.ts` and the WebSocket providers.

A critical challenge in syncing local state with remote API state is handling updates without "flickering" or data loss.

**The Logic (`src/services/syncService.ts`)**:

1. **Fetch New Data**: The app retrieves the full list of open positions from the API.
2. **Diffing**: It compares the new list against the `accountState`.
3. **Atomic Swap**:
   - If a position exists in Store but NOT in API -> It was closed. Move to Journal.
   - If a position exists in API but NOT in Store -> It was opened remotely. Add to Store.
   - If in BOTH -> Update PnL/Margin metrics.
   - _Crucial_: This happens in a `try/catch` block. If the API fetch fails, the local state is **preserved** (not wiped), preventing the "Zero Balance" scare common in other apps.

---

## 6. Security & Privacy Model

Cachy operates on a **"Trust No One"** architecture.

### Local-First Data Storage

- **Mechanism**: Data is stored in `localStorage` using the keys `cachy_trade_store` (drafts), `tradeJournal` (history), and `cryptoCalculatorSettings` (config).
- **Benefit**: Even if the Cachy hosting server is compromised or taken offline, the user's data remains safe on their device.
- **Portability**: Users can export their entire database as a JSON file via the "Backup" feature in Settings (journal-only CSV export is also available).

### Backup Encryption

Backups can optionally be encrypted with a password (AES-256-GCM via `CryptoService`, using WebCrypto `SubtleCrypto` with PBKDF2-SHA-512 at 600,000 iterations; legacy `crypto-js` AES-CBC 10,000-iteration blobs remain decrypt-only). Encryption and decryption happen entirely in the browser; a lost password cannot be recovered by design. Note that unencrypted backups exclude API keys and credentials.

### Bilingual Data Portability (CSV Import/Export)

To support the "Community First" principle, Cachy ensures user data is never locked in.

- **Universal Export**: Users can export their Journal to CSV at any time.
- **Intelligent Import**: The `importFromCSV` service includes a bilingual translation layer. It detects German headers (e.g., `Gewinn`, `Datum`) or English headers (e.g., `Profit`, `Date`) and normalizes them into the internal data structure.
- **Media Support**: Screenshot URLs and Tags are preserved during the import/export cycle, ensuring no "soft data" is lost.

### API Key Handling & Proxy Security

Cachy acts as a pass-through entity.

- **Client Side**: API Keys are stored in the browser. They are _never_ sent to Cachy's server for storage.
- **Transit**: Only signature material travels in the HTTP Headers of specific API requests (key, timestamp, nonce, signature) — the secret itself never leaves the device.
- **Server Side**: The Node.js proxy receives the pre-signed envelope, checks it against its own rebuild of the signed bytes and forwards it unchanged to the exchange. The secret never reaches the server, so there is nothing to sign with and nothing to leak — nothing to log, nothing to store.

### Route Authentication: Self-Issued Client Tokens

The proxy routes that can act on exchange credentials or forward AI traffic are not open to anonymous callers. Access control is **self-service and fails closed**:

- `checkClientToken` (`src/lib/server/clientToken.ts`) guards the sensitive routes under `src/routes/api/`. Requests carry the token in the `x-app-access-token` header.
- A client obtains its token from `POST /api/auth/token`, which is **deliberately unguarded** — it is how a client gets its first token — and instead rate-limited per client network (IPv6 keys aggregated to the routed /64), 20 issuances per hour.
- The server stores only the token's SHA-256 hash plus request counters, in memory per process. The raw token is never persisted; tokens expire 24 h after issuance and on server restart, after which clients simply re-mint.
- Abuse protection is layered: 300 requests/minute per token, 600 requests/minute per client network (IPv6 /64) summed over all of that network's tokens. Exceeding either returns `429`.
- An unknown or missing token gets an identical `401` regardless of the cause, so a caller learns nothing about the deployment. There is no deployment-wide secret to configure, forget, or leak — this model replaced the earlier single shared `APP_ACCESS_TOKEN` (see [ADR-0002](https://github.com/mydcc/cachy-app/blob/develop/docs/adr/0002-api-authentication-fails-closed.md) and its BUG-0052 amendment).

### Data Class Boundary: What Stays Local and What Does Not

Cachy is Local-First, but that does not mean "no server". The guarantee is defined precisely, by data class:

**Class A — never leaves the device.** Journal entries, settings, API keys and secrets, presets, private notes and trade drafts live in `localStorage` only. There is no server-side storage for this data — no database exists that could hold it, and therefore no SQL injection or database-leak surface applies to it. API keys leave the browser only as the credential of a user-initiated exchange request passing through the proxy layer (described above).

**Class B — may reside on a server, opt-in.** Currently only Global Chat message content, stored in a SpacetimeDB instance. This feature is **disabled by default**, requires an explicit authentication token (anonymous access is prohibited), covers the message fields (sender, text, timestamp) plus an operational rate-limit table keyed by sender identity (`sender_activity`, holding no message content), and is not required for operation: the calculator, journal and risk management work fully when the server is unreachable.

**Data protection position.** For Class A data, no processing by Cachy takes place. Class B chat messages, by contrast, are personal data processed on a server; they are retained for 90 days via a scheduled sweep and can be self-erased at any time. This distinction is stated deliberately rather than claiming blanket compliance.

**Class C — public market data.** Prices, klines, order books, funding rates and news carry no user identity and may reside anywhere without opt-in, provided no row is joinable to a user identity.

The binding version of this boundary — including the conditions under which future server-side features are permitted — is `docs/adr/0001-local-first-boundary.md`.

---

## 7. Scalability & Future Roadmap

While the current Local-First model is robust for individual traders, the roadmap includes scaling to support teams and institutional requirements.

### The Bot System: From Conditional Orders to Strategies

_Objective: the trader builds his own bot — locally, with a mandatory stop and one execution gate — and Cachy stays what it is: local-first, verifiable, silent about performance._

The shipped state today: an armed alert can be promoted to a simulated bot that trades the paper account through the same order gate as a manual click, direct creation and exits are shipped, and a firing policy with per-bot limits guards repetition. Still in delivery as the bot epic (`docs/backlog/features/FEAT-0805-bot-system-v2-from-conditional-orders-to-strategies.md`):

- **The complete overview**, including bots that have not yet acted.
- **Richer conditions** — nested groups, veto conditions with an audit trail, volatility and session context.
- **Curated, cited strategy templates** and user templates with export and import.

A grid bot runs on the paper account or live on Bitunix inside the trader's own limits (`docs/adr/0031-a-live-grid-trades-one-account-inside-the-traders-own-limits.md`); general live sending is not part of this plan, and any step toward it is a separate decision with its own safeguards (see `docs/MILESTONES.md`, M9). A grid backtest on cached candles exists; a general strategy backtester remains an open idea.

### Phase 2: Background Alerting on Android

_Objective: alerts that fire while the app is closed, without weakening the
Local-First guarantee._

- **Why not just wrap the PWA:** a Service Worker is killed after roughly 30
  seconds idle, so it cannot hold an exchange connection open in the
  background. The PWA-native alternative, Web Push, needs a server to hold the
  alert definition and trigger the push — and which symbols and levels a
  trader watches is their strategy, Class A data under
  `docs/adr/0001-local-first-boundary.md`. A Cachy-operated server evaluating
  it is exactly what `docs/adr/0004-spacetimedb-data-scope.md` forbids, not
  merely defers.
- **Plan**: a narrow native Android companion running only the alert engine —
  a foreground service holding the exchange connection, evaluating alerts
  on-device, firing a local notification on match. The calculator, journal and
  trading UI stay the PWA; wrapping them natively would inherit the PWA's own
  limits and add nothing. Scoped in `docs/backlog/ideas/IDEA-0037-android-alert-companion.md`,
  not yet built.
- **iOS**: background WebSockets are blocked there regardless of approach, so
  this plan does not currently cover iOS background alerting.

### Phase 3: Institutional Features

_Objective: usable by desks and funds without compromising who controls their
data — see `docs/VISION.md`, "Who it is for"._

- **Multi-Account Management**: several named accounts per venue, with the active one always visible (shipped).
- **Read-Only Investor View**: Generating a public "View Only" link for a specific portfolio. This would move journal data from Class A to Class B as defined in `docs/adr/0001-local-first-boundary.md`, which is a breaking change and requires its own ADR before any work starts. It is not currently planned.
- **The distinction that matters:** these are capabilities of a **self-hosted**
  deployment, not a Cachy-operated multi-tenant service. An institution reaches
  them by running the Private edition on its own infrastructure, where it
  remains its own data controller — see
  `docs/adr/0004-spacetimedb-data-scope.md`. Cachy does not plan to operate a
  hosted service that would make it the data controller for a client's trading
  activity.

---

## 8. Developer Guide

### Setup & Installation

```bash
# Clone Repository
git clone https://github.com/mydcc/cachy-app.git

# Install Dependencies
npm install

# Start Development Server (Localhost:5173)
npm run dev
```

`npm run dev` and `npm run build` first invoke `scripts/build_wasm.sh` to compile
the `technicals-wasm` indicator module. A Rust toolchain with the
`wasm32-unknown-unknown` target is therefore optional but recommended; without it
the script skips the build and the pre-compiled binary in `static/wasm/` is used,
so a plain `npm install && npm run dev` works.

### Testing Strategy

Cachy employs a testing suite using **Vitest**, with Playwright for end-to-end
flows.

| Command | Scope |
| --- | --- |
| `npm test` | The full Vitest suite — both the `unit` project and the `components` project (which mounts Svelte components with a DOM) |
| `npx vitest run <path>` | A single test file |
| `npm run check` | `svelte-check` type checking — must stay at zero errors |
| `npm run lint` | ESLint — a required CI check, zero errors |
| `npm run test:e2e` | Playwright end-to-end specs in `tests/e2e` |
| `npm run benchmark:technicals` | Indicator benchmarks |

Tests sit next to the code they cover (`*.test.ts`); tests that mount a Svelte
component are named `*.component.test.ts` and run in the separate `components`
project. The worked example in chapter 3 is itself executable:
`src/lib/whitepaper-claims.test.ts` runs those exact inputs through the
calculator, so this document cannot drift from the engine it describes without
a test failing.

There are also ad-hoc Python verification scripts under `scripts/` (for example `scripts/verify_translations.py`). They are not part of the automated suite.

### Deployment Pipeline

The production build is a Node.js adapter output.

1. **Build**: `npm run build` (compiles SvelteKit to `build/`)
2. **Run**: `npm start`, which runs `node server.js` — a small Express wrapper
   in the repository root that adds compression and security headers on top of
   the adapter output (`build/handler.js`). The build also rewrites
   `build/index.js` to delegate to that wrapper, so starting either entry point
   (`node server.js` or `node build`) gives the same server.
3. **Reverse Proxy**: Nginx is recommended for SSL termination. Ports follow `DEPLOYMENT.md`/`deploy.sh`: **3001** for stable (cachy.app) and **3002** for beta
   (dev.cachy.app); `server.js` defaults `PORT` to 3001.

See `DEPLOYMENT.md` for the full aaPanel walkthrough.

---

**End of Document**
