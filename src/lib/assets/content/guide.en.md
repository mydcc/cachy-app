# Cachy - User Manual

Welcome to Cachy! This guide is your comprehensive manual for using the application effectively for your trading. It covers everything from basic position calculation to advanced performance analysis, alerts and bots, grid bots, and the risk controls.

**Privacy Note:** Cachy stores your data (settings, journal, API keys) locally in your browser (`localStorage`; the journal in IndexedDB, API keys encrypted with a device key kept in IndexedDB). The app additionally sends anonymous usage statistics (window types, viewport, zoom level, app version — never journal, settings or API keys) to our self-hosted Matomo instance at `s.cachy.app`; opt out anytime under Settings → System → Performance ("Usage Statistics"). Exchange API requests are signed in your browser and sent through the app's own server proxy to avoid CORS issues; your API secret never leaves the device.

---

## 1. Trading Calculator

The core of Cachy is the precision calculator, designed to help you manage risk and size your positions correctly.

### Inputs

The calculator is divided into three main sections:

#### A. General Inputs

- **Long/Short:** Select your trade direction.
- **Leverage:** Input your leverage (e.g., `10` for 10x). This affects the **Required Margin**.
- **Fees %:** Enter your exchange's fee rate (e.g., `0.06`). This is used to calculate Break-Even prices and estimated costs.

#### B. Portfolio Inputs

- **Account Size:** Your total trading capital.
  - _Tip:_ If you connect your API keys, this can be fetched automatically.
- **Risk per Trade (%):** The percentage of your account you are willing to lose if the Stop Loss is hit.
- **Risk Amount ($):** The absolute dollar amount you are willing to lose.

**The Locking Mechanism:**
Cachy allows you to lock specific variables to fit your workflow:

- **Lock Risk Amount ($):** Useful if you want to risk a fixed dollar amount (e.g., $50) regardless of the stop loss distance. The calculator will adjust your position size accordingly.
- **Lock Position Size:** Useful if you want to trade a fixed quantity (e.g., 1 BTC). The calculator will show you how much risk (%) that entails based on your stop loss.

#### C. Trade Setup

- **Symbol:** The trading pair (e.g., `BTCUSDT`).
- **Entry Price:** Your planned entry price.
- **Stop Loss (SL):** The price where your trade becomes invalid.
  - **ATR Mode:** Toggle `Use ATR` to automatically calculate a Stop Loss based on market volatility (Average True Range). You can choose the timeframe (e.g., `15m`, `1h`) and a multiplier (e.g., `1.5` x ATR).

### Formulas

Here is how Cachy calculates the key metrics for you:

**1. Risk Amount**
$$ \text{Risk Amount} = \text{Account Size} \times \frac{\text{Risk \%}}{100} $$

**2. Risk Per Unit**
$$ \text{Risk Per Unit} = |\text{Entry Price} - \text{Stop Loss}| $$

**3. Position Size**
$$ \text{Position Size} = \frac{\text{Risk Amount}}{\text{Risk Per Unit}} $$

**4. Order Volume (Notional Value)**
$$ \text{Order Volume} = \text{Position Size} \times \text{Entry Price} $$

**5. Required Margin**
$$ \text{Required Margin} = \frac{\text{Order Volume}}{\text{Leverage}} $$

**6. Break-Even Price (Long)**
$$ \text{Break Even} = \text{Entry Price} \times \frac{1 + \text{Fee Rate}}{1 - \text{Fee Rate}} $$

(Assumes the same fee on entry and exit; with different maker/taker fees the calculator uses each fee on its own side.)

---

### Visual Risk/Reward Bar (VisualBar)

VisualBar below the input fields — legend:

- **Red area (left):** Risk, from stop loss to entry.
- **Green area (right):** Profit potential, from entry to take profits.
- **White markers:** SL, entry and TP price levels.
- **TP labels:** Risk/Reward ratio per take profit (e.g. "2.5R").

## 2. Market Overview & Sidebar

Cachy provides real-time market awareness tools.

### Market Overview

Located at the top (or accessible via sidebar on mobile), this panel shows real-time data for the selected symbol:

- **Live Price:** Updates in real-time via WebSockets for the selected provider (Bitunix or Bitget).
- **24h Stats:** Change %, High, Low, and Volume.
- **Funding Rate:** Current funding rate (green = positive, red = negative).
- **Countdown:** Time remaining until the next funding payment.

### Technicals Panel

This panel provides deeper technical analysis (Oscillators & Pivots).

**What data is shown there?**
In the "Technicals" Panel you will see two types of indicators:

- **Oscillators (RSI, Stochastic, CCI...):** These measure the "momentum" of the price. They indicate whether a market is "overbought" (too expensive, could fall -> Sell) or "oversold" (too cheap, could rise -> Buy). These values may change live, but not erratically.
- **Pivots (P, R1, S1...):** These are static price levels that serve as Support (S) or Resistance (R).

**How and why are Pivot Points calculated?**
Pivot Points serve as a guide. Traders use them to find targets for profits (Take Profit at R1/R2) or entries. They are calculated purely mathematically from the previous candle (which is why they must be fixed as long as the current candle is running).

**The Basic Formula (Classic):**

- **P (Pivot Point):** The average price of the last period.

  $$ P = \frac{\text{High} + \text{Low} + \text{Close}}{3} $$

- **R1 (First Resistance):**
  $$ R1 = (2 \times P) - \text{Low} $$
- **S1 (First Support):**
  $$ S1 = (2 \times P) - \text{High} $$

### Favorites

Up to **12 favorite symbols** (star icon in the Market Overview); the first 4
appear as quick-select tiles on the calculator page. Selecting one in the
Sidebar (Desktop) or Favorites Bar (mobile) loads it into the calculator.

### Sidebar (Positions)

The sidebar provides a comprehensive view of your active trading environment:

- **Open Positions:** Shows active positions synced from your exchange.
- **Open Orders:** Shows pending limit or stop orders.
- **History:** Shows recent trade history.
- **TP/SL:** Dedicated tab for managing Take-Profit and Stop-Loss orders (Bitunix).

Position and order syncing require Pro mode with API keys configured.

---

## 3. Trade Journal

The Journal is where you track your performance. It supports both manual entry and automatic synchronization.

### Manual vs. Synced

- **Manual:** You click "Add Trade to Journal" after calculating a trade. You manually update the status (Won/Lost) and exit price.
- **Synced (Bitunix, Pro):** If you use Bitunix, have API keys configured and Pro mode enabled, Cachy can automatically import your trade history, including realized PnL and fees.

### Performance Tracking

The Journal analytics are available to all users:

#### Dashboard Charts

- **Equity Curve:** Visualizes the growth of your account balance over time.
- **Drawdown:** Shows the percentage decline from your account's peak.
- **Monthly PnL:** Bar chart of profit/loss aggregated by month.

#### Deep Dive Analytics

The "Deep Dive" section offers ten specialized analytics tabs:

- **Performance:** Trends of your results over time.
- **Execution:** The quality of your entries and exits.
- **Risk:** How your risk amount correlates with realized PnL.
- **Market:** How the market environment shaped your outcomes.
- **Leakage:** Where fees, slippage and avoidable mistakes eat your profit.
- **Time:** Which time of day or day of week is most profitable for you.
- **Strategies:** Tag your trades (e.g., "Breakout", "Reversal") and see which strategies yield the best results.
- **Behavior:** Winning and losing streaks that help you spot tilt or flow states.
- **Forecast:** A Monte Carlo simulation based on your history.
- **System Quality:** How clean and complete your journal record keeping is.

---

## 4. Settings & Configuration

Access settings via the Gear icon.

### Access Token (self-issued)

Cachy protects your own server's API routes with **self-issued access tokens**:
On the first call to a protected API route, the app automatically obtains an
anonymous token from your own server (`POST /api/auth/token`) and stores it in
your browser. There is nothing to configure and no secret to paste.

This is **not** an exchange key and not an account password. The token
identifies your browser to your server so that other visitors cannot ride along
on your API routes. The server stores only a hash of the token — never the
token itself.

- **View/Reset:** Settings → Connections → **Access Token (self-issued)**. The **"Create access token"** button replaces the stored token with a freshly issued one — normally never needed, since the app manages this itself.
- **Server restarts:** Tokens live in the server process's memory. After a restart, the app automatically mints a new one and retries.
- **If something looks broken:** Balance not loading and `401 (Unauthorized)` in the console usually resolves with a page reload; see the troubleshooting section of the installation guide (`docs/INSTALL.md`).

### API Provider

- **Bitunix (Recommended):** Supports full Websocket integration (real-time data), position syncing, and order management.
- **Bitget:** Public market data plus REST account assets, positions and orders (UTA); the private Bitget WebSocket is not used.

### Data Backup

Since Cachy is local-first, your data is your responsibility.

- **Backup:** Go to Settings -> System -> **Create Backup**. This downloads a JSON file with your settings, journal entries, presets, paper-trading book, bots/rules and grids, and risk limits.
  - **Optional:** Choose encryption when asked ("Do you want to encrypt this backup with a password?") and set a strong password.
  - With encryption enabled, all API keys and sensitive data are protected with AES-256 encryption. Note: unencrypted backups exclude API keys and credentials.
- **Restore:** Use **Load Backup** to load a previously saved JSON file.
  - For encrypted backups you have to enter the correct password.
  - **Note:** A wrong password results in a "Wrong password. Restore failed." error.

**Keep your backup password safe!** An encrypted backup cannot be restored without it.

### Customization

- **Themes:** Choose from 28 distinct themes (e.g., 'Midnight', 'Dracula', 'Nord').
- **Hotkeys:** Customize keyboard shortcuts for speed. By default (Safety mode) they are `Alt+S` for Short and `Alt+L` for Long; the Direct modes bind the plain `S` and `L` keys.
- **Debug Mode:** Enable detailed system logs in the browser console for troubleshooting.

### Side Panel

The dockable side panel has three modes: **AI Assistant**, **Quick Notes** and
(opt-in) **Global Chat** — title cycles modes; **Settings → Visuals & Design**
shows/hides the panel.

- **Quick Notes:** Store notes locally in your browser only.
- **AI Assistant:** Interact with the context-aware AI for market analysis.
- **Global Chat:** Opt-in community chat, disabled by default.

### Beyond This Guide

Paper Trading (Settings → Trading & Market) simulates orders without real money.
Price Alerts notify you on price conditions — and an armed alert can be
promoted to a bot that trades the paper account through the same order gate
as a manual click; a grid bot can run on paper or live within your limits. The
flashcard quiz (Tech/Trading categories, started from the calculator page)
includes candlestick questions. News supports up to 5 custom RSS feeds.

---

_Happy Trading!_
