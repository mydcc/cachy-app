# Cachy - Position Sizing, Risk Management & Your Own Bots

[![Version](https://img.shields.io/github/v/release/mydcc/cachy-app?style=for-the-badge&color=blue)](https://github.com/mydcc/cachy-app/releases)
[![SvelteKit](https://img.shields.io/badge/SvelteKit-f1413d?style=for-the-badge&logo=svelte&logoColor=white)](https://kit.svelte.dev/)
[![Svelte 5](https://img.shields.io/badge/Svelte_5-f1413d?style=for-the-badge&logo=svelte&logoColor=white)](https://svelte.dev/)
[![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-38B2AC?style=for-the-badge&logo=tailwind-css&logoColor=white)](https://tailwindcss.com/)
[![TypeScript](https://img.shields.io/badge/TypeScript-007ACC?style=for-the-badge&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![License](https://img.shields.io/badge/License-AGPL%20v3-blue.svg?style=for-the-badge)](LICENSE)

Cachy is a comprehensive web application for crypto traders: a position-size calculator, a risk engine, a trade journal, live market data from Bitunix and Bitget — and a local rule engine through which the trader builds his own bots, from a plain alert to a simulated entry with a mandatory stop, up to grid bots that run on paper or live within the trader's own limits. The bot system keeps growing on the roadmap ([`docs/ROADMAP.md`](docs/ROADMAP.md), Release 1.7+). It follows a strict **Local-First** architecture (localStorage plus IndexedDB for the journal and the credentials encrypted with the device key), is privacy-focused, and every bot order passes the same verification gate as a manual click.

![Cachy Dashboard](docs/dashboard-preview.png)

---

## 🚀 Features

### 🔢 Smart Trading Calculator

- **Risk Management:** Automatically calculates the optimal position size based on account size, risk (%), and stop loss.
- **Dual Locking System:** Lock either the _Position Size_ (to adjust risk) or the _Risk Amount_ (to adjust position size).
- **ATR Integration:** Automatic fetching of Average True Range (ATR) from Bitget or Bitunix for dynamic stop-loss calculations.
- **Live Prices:** Real-time price fetching for cryptocurrencies.

### 📊 Market Overview & Sidebar

- **Real-time Data:** Integration of Bitunix Websockets for ultra-fast updates.
- **Market Overview:** Real-time 24h statistics (Price, Change %, Volume, High, Low) for the selected symbol.
- **Favorites System:** Save up to 12 favorite symbols for quick access. They are displayed in the sidebar (desktop) or below the main card (mobile), with the top 4 available as quick-select tiles on the calculator.
- **Live Streaming:** Bitunix and Bitget WebSockets push price, order book and ticker updates as they happen — no polling intervals to configure.

### 🎯 Multi-Target Take Profit

- **Partial Exits:** Define up to 4 take-profit targets.
- **Auto-Balancing:** Percentage distribution automatically adjusts to always total 100%.
- **Detailed Metrics:** Calculates profit, R/R (Risk/Reward), and net return per target and in total.

### 🔔 Super-Alerts, Bots & Automation

- **Super-Alert side panel:** price, indicator and candlestick-pattern alerts built on one rule language, evaluated on candle close by a local rule engine (Rust/WASM) — no server ever sees the definition. See [`docs/alert-system.md`](docs/alert-system.md).
- **Alert entry points:** arm from the panel, from a right-click on the chart, from indicator settings, or bind an alert to a persistent chart drawing.
- **Alerts & Bots (control center):** promote an armed alert to a bot without rewriting it; simulated bots trade the paper account through the same order gate as a manual click — mandatory stop, precision limits and the kill switch included ([`docs/bot-parity.md`](docs/bot-parity.md)). The direction is any bot the trader wants, with the complete overview including bots that have not yet acted. Live sending for signal bots stays off by design (the live grid below is the one exception) — see [`docs/adr/0020-automation-envelope-promotion-and-simulate-bots.md`](docs/adr/0020-automation-envelope-promotion-and-simulate-bots.md).
- **Grid bots:** run a grid on the paper account or live on Bitunix within the trader's own limits, with its own leverage, a liquidation preflight, neutral and trailing modes, and an intra-candle price stop.
- **Notifications:** in-app, browser and sound built in; Email, Discord and Telegram are opt-in with your own credentials.

### 📓 Integrated Journal, Notes & Presets

- **Trade Journal:** Save your trades locally, track status (Open, Won, Lost), and notes.
- **Side Panel:** A collapsible side panel for "Private Notes" (local), the AI Assistant, and (opt-in) Global Chat.
- **CSV Import/Export:** Full control over your data – export your journal for Excel or import backups.
- **Presets:** Save frequently used setups (e.g., "Scalping Strategy") for quick access.

### ⚙️ Customization & Tech

- **Multi-API Support:** Choose between **Bitunix** (Default) and **Bitget** as your data source.
- **Websocket Integration:** Real-time data feeds for price, order book, and ticker updates (Bitunix and Bitget).
- **API Integration:** Optional API keys for auto-fetching account balance and private data.
- **Privacy:** Your journal, settings, API keys, presets and notes are stored only in your browser (localStorage, plus IndexedDB for the journal and the credentials encrypted with the device key) and are never sent to a Cachy server. The one optional exception is Global Chat message content — off by default, requires an explicit token, and every core function works without it. See [ADR-0001](docs/adr/0001-local-first-boundary.md).
- **Safe execution:** paper-trading mode on the live code path, hard risk limits and a one-action kill switch at the execution boundary.
- **Multi-account:** several named accounts per venue, with the active one unmistakable on screen.
- **Client-side signing:** exchange requests are signed in the browser (WebCrypto), so API secrets never transit to the server. See [ADR-0013](docs/adr/0013-client-side-exchange-signing.md).
- **Backup & Restore:** Back up all your settings, presets, and journal entries to a JSON file and restore them anytime.
- **Themes:** 28 color themes (Dark, Light, Dracula, Nord, etc.).
- **Multilingual:** German and English support.

### 🧩 Advanced Features

- **Trading Academy:** Interactive learning modules for candlestick patterns and trading strategies.
- **Technicals Panel:** Standalone panel for technical indicators (RSI, MACD, Stoch) for the active symbol.
- **Global Subscription Management:** Centralized WebSocket management for stable and efficient data streams.
- **Reference Counting:** Smart tracking of data requests to prevent connection drops.
- **Debug Mode:** Optional system logs for better diagnostics.
- **Symbol Normalization:** Improved handling of symbol suffixes for stable API mapping.
- **Mobile Optimization:** Enhanced mobile layout with toggleable Sidebar/Market Overview.
- **Window Workspace:** snap, tile and switch windows, with per-window rules and a resizable sidebar.
- **Security:** Trading data and credentials remain local (localStorage, plus IndexedDB for the journal and encrypted credentials). The only server-side data is optional Global Chat message content — see the Privacy note above.
- **Global Chat (optional):** An opt-in chat backed by SpacetimeDB, reachable from the Cloud settings tab. Disabled by default and never carries journal, settings or key data.

---

## 🚀 Quick Start (self-hosting)

Both editions are self-hosted: you run Cachy yourself, and your data never
leaves your browser.

```bash
git clone https://github.com/mydcc/cachy-app.git
cd cachy-app
npm ci
cp .env.example .env   # optional: PORT, ORIGIN and reverse-proxy settings live here
npm run build
node --env-file=.env server.js   # or plain `node server.js` without a .env
```

Then open `http://localhost:3001`. There is no account and no setup secret to
configure — on first use the app mints its own access token automatically.

> 🔐 **How API authentication works.** Guarded API routes only accept
> self-issued, anonymous client tokens (obtained via rate-limited
> `POST /api/auth/token`, minted for you by the app). Authentication fails
> closed: an unknown token gets 401 on all guarded routes, while the app
> itself loads normally. There is no deployment-wide secret that can be
> forgotten or leaked. See [ADR-0002](docs/adr/0002-api-authentication-fails-closed.md).

**[→ Full installation guide](docs/INSTALL.md)** — prerequisites, configuration
and a troubleshooting section for the 401 above.
For a permanent instance behind a reverse proxy, see [`DEPLOYMENT.md`](DEPLOYMENT.md).

---

## 🛠️ Development setup

For working *on* Cachy. To run it, use the Quick Start above.

### Prerequisites

- Node.js **v22.22.2, v24.15.0 or v26+** (see `engines` in `package.json`)
- npm
- _Optional:_ a Rust toolchain with the `wasm32-unknown-unknown` target. `npm run dev` and `npm run build` invoke `scripts/build_wasm.sh` to rebuild the `technicals-wasm` indicator module. Without Rust the script keeps the pre-compiled binary committed in `static/wasm/`, so a plain `npm install && npm run dev` works out of the box.

### Setup

1. **Clone Repository:**

   ```bash
   git clone https://github.com/mydcc/cachy-app.git
   cd cachy-app
   ```

2. **Install Dependencies:**

   ```bash
   npm install
   ```

3. **Configure the environment (optional):**

   ```bash
   cp .env.example .env
   ```

   A `.env` is **not required** for development — `npm run dev` works out of the box. The file exposes optional knobs such as `PORT`, `ORIGIN` and reverse-proxy headers (see `.env.example`). API access is authenticated with self-issued client tokens that the app mints automatically; there is no server secret to configure. See [ADR-0002](docs/adr/0002-api-authentication-fails-closed.md) for the model and its rate limits.

   > ⚠️ **Never put a secret behind a `VITE_`-prefixed variable.** Vite inlines any such variable into the client bundle, so its value is served as plain JavaScript to every visitor. AI keys are entered per user in Settings → AI and stay in that browser.

4. **Start Development Server:**

   ```bash
   npm run dev
   ```

   The app is now running at `http://localhost:5173`.

### Tests

- **Unit Tests (Vitest):**

  ```bash
  npm test
  ```

  A required CI check, and the whole suite must be green.

- **Performance benchmarks:**

  ```bash
  npm run test:perf
  ```

  Excluded from `npm test` and run in a **non-blocking** CI job. They assert
  wall-clock time and heap growth, which on a shared runner is dominated by noise
  — the scaling check compares a ~5ms measurement against a ~24ms one, so a GC
  pause moves the result more than a real regression would. Treat a red run as a
  hint to investigate, not as a gate.

- **Type check:**

  ```bash
  npm run check
  ```

- **Linting:**

  ```bash
  npm run lint
  ```

  > **Lint is a required CI check.** The error count is **0 and must stay 0** — any error fails the build. `@typescript-eslint/no-explicit-any` and `@typescript-eslint/no-unused-vars` are both `"error"`.
  >
  > If a rule fires on something deliberate, do not silence it globally: add an inline `eslint-disable-next-line` with a `--` explanation, as done for the Svelte 5 dependency-registration reads in `tradeCalculator.svelte.ts`.

---

## 📦 Deployment

The app is a SvelteKit application and is deployed as a Node.js server (adapter-node).

**Production Build:**

```bash
npm run build
```

**Start (Node.js):**

```bash
npm start
# or with PM2
pm2 start server.js --name "cachy-app"
```

See `DEPLOYMENT.md` for detailed instructions.

---

## 📚 Documentation

**Start at [`docs/README.md`](docs/README.md)** — it maps every document in `docs/`.

- **Installation:** [`docs/INSTALL.md`](docs/INSTALL.md) — running Cachy yourself, from clone to a working balance, including what to do when every API call answers 401.
- **User Guide:** `src/lib/assets/content/guide.en.md` (also available in-app).
- **Contributing, versioning & changelog:** `AGENTS.md` (rules for all agents) for the non-negotiable coding rules and development process, including commit conventions and the semantic-release versioning policy. [`CHANGELOG.md`](CHANGELOG.md) is curated by hand per stable release; semantic-release generates the GitHub release notes.

---

## 📄 License

This project is published under the [GNU Affero General Public License v3.0 (AGPLv3)](LICENSE).

Copyright (C) 2026 MYDCT
