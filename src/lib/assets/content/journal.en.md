## The Trading Journal: Your Compass for Consistent Growth

Trading is not gambling – it is a business. And every successful business needs precise accounting and analysis. Your Trading Journal is more than just a list of transactions; it is the key to understanding your behavior, optimizing your strategy, and advancing from amateur to professional.

This guide explains **every single feature** and **every chart** in detail – from basic operation to advanced Deep Dive analyses.

---

### Table of Contents

1. [The Philosophy: Plan & Execute](#philosophy)
2. [Getting Started](#getting-started)
   - [Journal Overview & Navigation](#journal-overview)
   - [Data Management](#data-management)
   - [Filter & Search Functions](#filter-search)
   - [Tags & Notes System](#tags-notes)
   - [Pivot Mode](#pivot-mode)
   - [Bot track record](#bot-track-record)
3. [Performance Dashboard](#performance-dashboard)
   - [Performance Tab](#perf-tab)
   - [Quality Tab](#quality-tab)
   - [Direction Tab](#direction-tab)
   - [Discipline Tab](#discipline-tab)
   - [Costs Tab](#costs-tab)
4. [Deep Dive Analytics](#deep-dive)
   - [Forecast](#dd-forecast)
   - [Performance](#dd-performance)
   - [Leakage](#dd-leakage)
   - [Time](#dd-time)
   - [Execution](#dd-execution)
   - [Risk](#dd-risk)
   - [Market](#dd-market)
   - [Behavior](#dd-behavior)
   - [Strategies](#dd-strategies)
   - [System Quality](#dd-quality)
5. [Formulas & Calculations](#formulas)
6. [Best Practices & Tips](#best-practices)

---

<a id="philosophy"></a>

### The Philosophy: Plan & Execute

Successful trading is based on a repeatable process. The **Calculator** and the **Journal** work hand in hand:

1. **Plan (Calculator):** You define your risk BEFORE the trade. Where is the entry? Where is the Stop-Loss? What % of your capital are you risking?
   - _The Calculator ensures you never enter a trade blindly._

2. **Execute (Broker):** You place the trade based on the calculated values.

3. **Document (Journal):** Once the trade is closed (automatically via API or manually), it lands in the journal.
   - _This is where the real work begins: Analysis._

4. **Optimize:** You use the analytics and charts to identify patterns. Do you often lose on Fridays? Are your Longs more profitable than Shorts? Which strategy works?

---

<a id="getting-started"></a>

## Getting Started

<a id="journal-overview"></a>

### Journal Overview & Navigation

The Journal has four main views:

1. **Overview:** Charts and dashboards — the Performance Dashboard with 5 tabs (Performance, Quality, Direction, Discipline, Costs).
2. **Trades table:** Shows all your trades in a detailed overview with filter and sort functions.
3. **Deep Dive:** 10 specialized analysis tabs (described below).
4. **Bot Track Record:** One card per bot, separate from the trade table (described below).

<a id="data-management"></a>

### Data Management

**Data Sources:**

- **Sync (Bitunix):** Automatically fetches your trading history from the broker. PnL, fees, and funding are imported exactly. Use the "Sync Bitunix" button to fetch new trades (automatic sync is Bitunix-only). Syncing requires Pro; without it the button stays disabled.

- **CSV Import:** Import trades from other sources or backup files. Pay attention to the correct format.

- **CSV Export:** Your data belongs to you! Use the export for journal-only analysis in Excel. For a full backup of settings, journal and presets, use Create Backup in Settings (JSON, optionally encrypted).

- **Encrypted backups:** When exporting from Settings you can optionally set a password that protects your trading history and API keys with AES-256 encryption (AES-GCM). This matters especially if you store backups in the cloud.

- **Screenshots:** Upload chart screenshots for each trade (requires your ImgBB API key in Settings → Connections). A picture is worth 1000 numbers – save your setup and execution visually.

<a id="filter-search"></a>

### Filter & Search Functions

The toolbar above the table offers several filters:

- **Search Field:** Free-text search across notes and tags (e.g., "Breakout")
- **Symbol Filter:** Dropdown of the symbols present in the journal (e.g., "BTC")
- **Status Filter:** Show only Won, Lost, or Open trades
- **Tag Filter:** Narrow the table to one tag when your trades carry tags
- **Date Filter:** From/To for time range selection, plus quick presets (Today, Week, Month, 30 days, YTD, All)
- **Origin & Bot Filter:** All trades, bots only, manual only, and one specific bot (see Bot track record)
- **Live / Paper / All:** Switch between real trades, simulated paper trades, or both
- **Pivot Mode:** Groups the table by symbol
- **Column Settings:** Gear icon: toggle visible columns

<a id="tags-notes"></a>

### Tags & Notes System

**Tags are your most powerful tool for qualitative analysis!**

**How to use:**

- Use tags for **Strategies:** `Breakout`, `SFP`, `Trendline`, `Support/Resistance`, `News`
- Use tags for **Mistakes:** `FOMO`, `Revenge`, `FatFinger`, `TooEarly`, `TooLate`
- Use tags for **Setup Types:** `LongSetup`, `ShortSetup`, `Scalp`, `Swing`

**Why important:**
Later in **Deep Dive → Strategies** you can see exactly which strategy prints money and which burns it. Strategy analysis requires tags!

**Notes:**
Write brief notes for each trade: What was the plan? How did you feel? What went well/badly?

<a id="pivot-mode"></a>

### Pivot Mode

**What is it?**
Groups all trades by symbols and shows aggregated statistics (available to all users).

**What do I see?**

- Symbol (click a row to expand its trades)
- Number of trades
- Total PnL per symbol

**What to use it for?**
Immediately recognize which assets you harmonize with and which coins destroy your account. Focus on profitable symbols!

<a id="bot-track-record"></a>

### Bot track record

In the **Bot Track Record** tab, one card per bot summarizes what the bot's own exits earned: Trades, Win rate, Avg R, Expectancy, Max drawdown, Total PnL, Avg holding and an equity sparkline. Grid bots also show Unrealized PnL and mark-to-market equity. Click a card to open the trade table filtered to that bot; click it again (or "Show all trades") to clear the filter. A version badge appears when a bot has traded with more than one strategy version. A deleted rule keeps its record and is marked "deleted".

Trades closed before attribution existed carry no bot attribution: they are left out of every bot record and counted in a note below the cards.

---

<a id="performance-dashboard"></a>

## Performance Dashboard

The Performance Dashboard offers 5 specialized views. Choose between tabs in the button bar above the charts.

> **Chart legend (applies to all charts below):** Amounts are in account currency ($) unless labeled %. Time-based X-axes show dates, hours (0–23) or trade numbers per chart title. Green = profit, red = loss. Bars show sums or averages per bucket, lines show development over time; point size (where present) encodes position size.

<a id="perf-tab"></a>

### 1. Performance Tab

This tab summarizes account health: equity curve, drawdown, monthly PnL.

#### 📈 Equity Curve (Capital Development)

**What does it show?**
The development of your capital over time. Each trade changes the curve upward (profit) or downward (loss).

**Interpretation:**

- **Ideal curve:** Smooth from bottom left to top right → Consistent growth
- **Sharp zigzags:** Inconsistent risk management or too large position sizes
- **Sideways phases:** Breakeven periods, no progress
- **Strong downward movement:** Drawdown phase, analysis urgently required!

**Action recommendations:**

- With sharp zigzags: Reduce position size
- With sideways movement: Pause and analyze your strategy
- With drawdown: STOP! Go back to demo account or pause

#### 📉 Drawdown Chart

**What does it show?**
How far are you from your previous peak? The drawdown is the "pain indicator", plotted in account currency ($) below the peak of your cumulative PnL (0 = new All-Time High).

**Interpretation:**

- **0:** At an all-time high
- **Small negative values:** Healthy, normal fluctuations
- **Moderate correction:** Monitor, and compare it to your account size
- **Large negative values:** Critical! Review strategy
- **Deeper than ~25% of your capital:** ALARM! Pause immediately and error analysis

**Important to understand:**
A 50% drawdown requires 100% profit to recover! Keep drawdowns small.

**Formula:**

```
Drawdown = Current Cumulative PnL - All-Time-High Cumulative PnL
```

(negative or zero, in account currency)

#### 📊 Monthly PnL (Monthly Profit/Loss)

**What does it show?**
Your consistency over months. Each bar = one month, green = profit, red = loss.

**Interpretation:**

- **Many green bars:** Consistently profitable ✅
- **Mixed green/red:** Inconsistent, need for improvement
- **Red bars larger than green:** Not profitable long-term ❌

**Action recommendations:**

- Goal: At least 60% green months
- Analyze red months precisely: What was different?

---

<a id="quality-tab"></a>

### 2. Quality Tab

This tab shows the **quality of your trades** and important metrics.

#### 🎯 Win Rate Chart

**What does it show?**
The share of your closed trades that ended as wins, losses or break-evens, each split by Long and Short, as a doughnut. A rolling win-rate curve over time is in Deep Dive → Performance.

**Interpretation:**

- **> 50%:** Above breakeven (with 1:1 RR)
- **40-50%:** OK if your RR > 1:2
- **< 40%:** Critical, unless you have very high RR (> 1:3)

**Important:**
You DON'T need a 90% Win Rate! With good Risk/Reward, 30-40% is sufficient.

#### 📋 Trading Stats (Statistics Box)

**What does it show?**
Central metrics of your trading performance in a compact overview.

**Metrics:**

The statistics box above the five tabs shows:

1. **Total P/L**
   - Net result of the trades currently in scope
   - Green if positive, red if negative

2. **Win Rate**
   - Percentage of winning trades
   - Green if ≥ 50%, neutral if < 50%
   - Formula: `(Winning Trades / Total Trades) × 100`

3. **Profit Factor** (PF)
   - Ratio of gross profit to gross loss
   - Green if ≥ 1.5, neutral below
   - **> 1.0** = Profitable
   - **> 1.5** = Solid system
   - **> 2.0** = Excellent system
   - Formula: `Gross Profit / |Gross Loss|`

4. **Total Trades**
   - Number of closed trades in scope

5. **Avg R/R**
   - Average R-multiple across your trades (see Formulas)
   - Green if ≥ 1R, neutral below

6. **Max Drawdown**
   - Deepest peak-to-trough loss of your cumulative PnL, in account currency

Expectancy, Avg W/L and the Long/Short win rate are in the statistics tile of the Direction tab.

**Action recommendations:**

- PF < 1.0: System loses money → Analysis urgent!
- PF 1.0-1.5: System works but needs optimization
- PF > 2.0: Excellent, keep it up!

---

<a id="direction-tab"></a>

### 3. Direction Tab

This tab shows your performance in **Long vs. Short** trades.

#### 📊 Long vs Short Bar Chart

**What does it show?**
Comparison of PnL between Long and Short positions. Bar height = total PnL.

**Interpretation:**

- **Strongly different:** You have a bias (one-sided strength)
- **One strongly negative:** Avoid this direction or work on it

**Action recommendations:**

- Focus on your stronger side
- Or specifically train the weaker side in demo

#### 📈 Long vs Short Evolution

**What does it show?**
Cumulative PnL of Longs vs. Shorts over time, one line per direction.

**Interpretation:**

- Which line rises more strongly? → Your profitable direction
- Divergence of lines = Different performance

#### 📋 Trading Stats (Direction)

Shows additional statistics in a tile:

- Win Rate
- Profit Factor
- Expectancy
- Avg W/L (average win vs. average loss)
- Win rate split by Long and Short

#### 🏆 Top / Bottom Symbols

- **Top 5 Symbols:** The 5 most profitable trading pairs.
- **Bottom 5 Symbols:** The 5 trading pairs with the largest losses.

---

<a id="discipline-tab"></a>

### 4. Discipline Tab

This tab checks your **discipline and consistency**.

#### ⏰ Hourly PnL (Hourly Performance)

**What does it show?**
Your performance broken down by time of day (0-23 hours).

**Interpretation:**

- **Profitable hours:** The best time to trade
- **Loss hours:** DON'T trade at this time!

**Example:**
If you consistently lose money between 12:00-14:00 (lunch break, low volatility), then DON'T trade during this time!

**Action recommendations:**

- Identify your profitable hours
- Avoid systematic loss times
- Adjust your trading plan to your best times

#### 📊 Risk Consistency

**What does it show?**
How consistent is your position size / your risk per trade? Distribution of risk levels — ideally, all trades carry similar risk.

**Interpretation:**

- **Even bars:** Consistent ✅
- **Strong outliers:** Inconsistent, emotional trading ❌

**Action recommendations:**

- Use the Calculator for EVERY trade
- Keep your risk constant (e.g., always 1% or 2%)

#### 🔥 Streak Statistics

**What does it show?**
Two boxes:

1. **Longest Win Streak:** Longest winning streak
2. **Longest Loss Streak:** Longest losing streak

**Interpretation:**

- **Long Win Streak:** Danger of Overconfidence
- **Long Loss Streak:** Danger of Revenge Trading

**Psychological significance:**
After a long winning streak, traders tend to be overconfident → larger positions, worse setups.
After a losing streak, traders tend to tilt → revenge trades, impulsive behavior.

**Action recommendations:**

- Know your statistics!
- After 5+ wins in a row: Be extra cautious
- After 3+ losses in a row: Take a break, don't force it

---

<a id="costs-tab"></a>

### 5. Costs Tab

This tab shows all **costs and fees** of your trading.

#### 💰 Gross vs Net PnL

**What does it show?**
Comparison between:

- **Gross PnL:** Profit BEFORE fees
- **Net PnL:** Profit AFTER fees

Two bars side by side; the difference = fees.

**Interpretation:**

- **Large difference:** High fee burden
- **Small difference:** Efficient trading

**Action recommendations:**

- If fees > 10% of Gross PnL: Reduce trading frequency
- Check broker fees and VIP discounts

#### 📈 Cumulative Fees

**What does it show?**
How much fees you have paid in total over time. The line rises continuously as fees accumulate.

**Interpretation:**

- Shows the "hidden costs" of your trading
- Steeper curve = More trades / Higher fees

**Example:**
If after 100 trades you've paid $500 in fees but only made $400 profit → Fees are eating your profit!

#### 🍰 Fee Breakdown

**What does it show?**
Donut chart with breakdown of fee types, as percentage distribution:

- Trading Fees (opening/closing fees)
- Funding Fees (for overnight positions)

**Interpretation:**

- **High Funding Fees:** You hold positions too long overnight
- **High Trading Fees:** Too much overtrading (too many trades)

**Action recommendations:**

- With high Funding Fees: Close more positions before funding time
- With high Trading Fees: Reduce number of trades, focus on Quality over Quantity

---

<a id="deep-dive"></a>

## Deep Dive Analytics

The Deep Dive analytics are for advanced traders and are available without a Pro plan. This is where you dive deep into your performance. They analyse the population selected by the Live / Paper / All switch; in Paper mode a banner reminds you that the fills are simulated, and in All mode a hint points out that the analysis covers real trades only. Axes, colors and units follow the legend above.

<a id="dd-forecast"></a>

### 1. Forecast - Future Projection

#### 🔮 Monte Carlo Simulation

**What does it show?**
A statistical forecast of how your account could develop in the future, based on your past performance. Three cone lines — 90th percentile (Best), median, 10th percentile (Worst) — plus sample paths.

**Interpretation:**

- **Fan-shaped lines:** The further in the future, the more uncertain
- **Median line:** Most likely development
- **Upper boundary (90th percentile):** Optimistic scenario
- **Lower boundary (10th percentile):** Pessimistic scenario

**Action recommendations:**

- Use this for realistic expectations
- Plan your risk based on worst-case scenarios
- At least 5 trades required for calculation

---

<a id="dd-performance"></a>

### 2. Performance - Metric Evolution

This tab shows how your most important metrics develop over time (rolling/moving).

#### 📊 Rolling Win Rate

**What does it show?**
Your Win Rate over a moving period (e.g., last 20 trades), as a moving average.

**Interpretation:**

- **Rising:** You're getting better! ✅
- **Falling:** Deterioration, analysis needed ❌
- **Stable:** Consistent

**Action recommendations:**

- With falling trend: Back to basics, possibly demo trading
- With rising trend: System works, keep it up

#### 📊 Rolling Profit Factor

**What does it show?**
Your Profit Factor over a moving period.

**Interpretation:**

- **Line above 1.5:** Excellent
- **Line between 1.0 - 1.5:** Solid
- **Line below 1.0:** System loses money

**Rolling metrics need at least 20 trades.**

---

<a id="dd-leakage"></a>

### 3. Leakage - Identify Profit Leaks

This tab shows you where you're losing money ("Leakage" = leaks in your profit).

#### 💧 Profit Retention Waterfall

**What does it show?**
A waterfall chart showing how your Gross PnL is reduced by various factors:

1. Gross PnL (Gross profit)
2. - Trading Fees
3. - Funding Fees
4. = Net PnL (Net profit)

**How to read:**

- Bars show individual "steps" from Gross to Net
- Red bars = deductions
- Green end bar = What remains

**Interpretation:**

- Large "steps" downward = Large profit leaks
- Ideally, fees should be small compared to Gross PnL

#### 🏷️ Strategy Leakage

**What does it show?**
Which strategies (tags) cause the largest losses. Horizontal bars per tag; length = loss in $.

**Interpretation:**

- Tags with large red bars = Problem strategies
- These strategies cost you money!

**Action recommendations:**

- Identify loss strategies
- Either completely avoid or fundamentally rework
- Focus on profitable tags

#### ⏰ Time Leakage (Worst Hours)

**What does it show?**
The hours when you lose the most money.

**How to read:**

- Similar to Hourly PnL, but only the loss hours

**Action recommendations:**

- DON'T trade during these times!
- Recognize patterns (e.g., fatigue, poor market conditions)

---

<a id="dd-time"></a>

### 4. Time - Time Analysis

When are you at your best? This tab analyzes time-related patterns.

#### 📅 Calendar Heat Map

A calendar where each day is color-coded by that day's PnL: green days = profit, red days = loss, color intensity = magnitude, gray/white = no trades. Year pills switch the displayed year; clicking a day filters the journal to that date. Reveals weekly or monthly patterns.

#### 🗓️ Confluence Matrix

A weekday × hour grid: rows are Monday to Sunday, columns 0-23 h. Cell color and intensity encode the PnL of all trades closed in that slot, the number in a cell is the trade count, and hovering shows the exact day, hour, PnL and trade count.

Your performance by hour of day is in the Discipline tab of the Performance Dashboard.

---

<a id="dd-execution"></a>

### 5. Execution - Execution Efficiency

This tab shows how cleanly you enter and exit trades.

#### 🎯 Execution Efficiency (MFE vs MAE)

**What does it show?**
A scatter plot of exit timing. X-Axis: MAE (Max Pain — how far the trade went against you), Y-Axis: MFE (Max Gain — how far it went for you). Top-left is ideal (sniper entry: little pain, large gain).

#### 🍩 6-Segment Distribution

**What does it show?**
Detailed breakdown of wins, losses and breakevens, separated by Long and Short.

---

<a id="dd-risk"></a>

### 6. Risk - Risk Management

#### 📊 R-Multiple Distribution

**What does it show?**
How often do you hit 1R, 2R, 3R, etc.? Bars = frequency per R-multiple.

**What is R-Multiple?**

```
R-Multiple = Realized PnL / Initial Risk
```

**Example:**

- Risk: $100, Profit: $200 → 2R
- Risk: $100, Loss: $100 → -1R

**Interpretation:**

- **Many bars at 2R, 3R:** You let winners run ✅
- **Most bars at -1R:** You cut losers at SL ✅
- **Bars at -2R, -3R:** You let losses escalate ❌

**Pro tip:**
You don't need a 90% Win Rate! If you often win 3R, a Win Rate of 30% is enough to be very profitable.

**Example calculation:**

- 30% Win Rate, 3R average win, 1R average loss:
  - 10 Trades: 3 winners (3 × 3R = 9R), 7 losers (7 × -1R = -7R)
  - **Total: +2R** → Profitable! ✅

#### 💰 Risk vs. Realized PnL

**What does it show?**
Scatter plot: Does your risk correlate with the result? Each point = one trade (initial risk vs. realized PnL).

**Interpretation:**

- **Ideal picture:** Higher risk also means higher profits (points top right)
- **Problem:** High risk often means losses → Reduce position size!

**Action recommendations:**

- If many red points at high risk: Go back to small risk (0.5% - 1%)
- Increase risk only when you're consistently profitable

---

<a id="dd-market"></a>

### 7. Market - Market Conditions

This tab analyzes how you perform across volatility regimes and leverage.

**What does it show?**

- **ATR Volatility:** PnL grouped into Low, Normal and High volatility buckets (ATR at entry).
- **Leverage Distribution:** How often you traded each leverage level.
- **Asset Bubble:** One bubble per symbol; X-axis = win rate, Y-axis = PnL, bubble size = trade count.

**Interpretation:**

- Find out in which volatility regime you perform best
- Check whether high leverage comes with worse results

---

<a id="dd-behavior"></a>

### 8. Behavior - Discipline & Mental Game

#### 🔥 Streak Analysis (Detailed)

**What does it show?**
Extended analysis of your winning and losing streaks, visualized as bars or lines (length = streak length).

**Psychological significance:**

**After long winning streak:**

- Danger: Overconfidence
- Symptoms: Larger positions, accepting worse setups
- Countermeasure: After 5+ wins in a row → Be extra critical with setups

**After long losing streak:**

- Danger: Tilt / Revenge Trading
- Symptoms: Impulsive trades, revenge mentality, breaking rules
- Countermeasure: After 3+ losses → 24h break, demo trading

**Action recommendations:**

- Define a "Max Loss Streak" (e.g., 3) → After 3 losses: Pause!
- Define a "Win Streak Caution" (e.g., 5) → After 5 wins: Extra cautious!

---

<a id="dd-strategies"></a>

### 9. Strategies - Strategy Performance

This tab evaluates your tagged strategies.

#### 📈 Strategy Evolution

**What does it show?**
Cumulative PnL per tag over time, one line per tag (your five most-traded tags). A rising line means the strategy is compounding; a flat or falling line means it is not.

#### 🏷️ Tag-based PnL

**What does it show?**
The performance of each strategy you have marked via tags. Bars per tag, green (profitable) or red (lossy).

**Interpretation:**

- **Long green bars:** This strategy prints money! Trade more of it.
- **Red bars:** This strategy burns money! Either eliminate or fundamentally rework.

**Example:**

- Tag "Breakout": +$500 → Works! ✅
- Tag "Reversal": -$300 → Doesn't work! ❌
- **Action:** Focus on Breakouts, avoid Reversals.

#### 🏆 Most Profitable Strategy

**What does it show?**
The tag with the highest total PnL and its PnL in dollars.

**Why is this extremely valuable?**
Strategy evaluation groups by tags: with tags you see in black and white what works!

**Action recommendations:**

- Drop tags that keep losing
- Focus on your most profitable tags

---

<a id="dd-quality"></a>

### 10. System Quality - Statistical System Assessment

#### 📊 Rolling SQN Curve

**What does it show?**
The System Quality Number plotted over your trade history.

**How to read:**

- **Y-Axis:** SQN value (`SQN = (√Number of Trades × Average R-Multiple) / Standard Deviation of R-Multiple`)
- Poor below 1.6, average from 1.6, good from 2.0, excellent from 2.5.

**Note:** The rolling curve starts at 20 trades (its window). The current SQN tile needs at least 30 trades; with fewer trades it stays hidden.

---

<a id="formulas"></a>

## Formulas & Calculations

The Journal uses precise mathematical formulas for all KPIs.

### 1. Profit Factor (PF)

The ratio of gross profit to gross loss.

$$
\text{Profit Factor} = \frac{\sum \text{Gross Profit}}{\sum |\text{Gross Loss}|}
$$

**Interpretation:**

- **> 1.0:** Profitable
- **> 1.5:** Solid system
- **> 2.0:** Excellent system

---

### 2. Expectancy

Average profit per trade in dollars.

$$
E = (\text{Win Rate} \times \text{Avg Win}) - (\text{Loss Rate} \times \text{Avg Loss})
$$

**Example:**

- Win Rate: 50%, Avg Win: $100
- Loss Rate: 50%, Avg Loss: $50
- Expectancy: (0.5 × 100) - (0.5 × 50) = 50 - 25 = **$25 per trade**

---

### 3. R-Multiple

The result of a trade relative to the initial risk.

$$
R = \frac{\text{Realized PnL}}{\text{Initial Risk Amount}}
$$

**Example:**

- Risk: $100 (distance Entry to SL)
- Profit: $300
- R-Multiple: 300 / 100 = **3R**

This makes trades with different account sizes comparable!

---

### 4. Average R/R (Average R-Multiple)

The mean R-multiple across your trades with a defined risk. The UI labels it "Avg R/R".

$$
\text{Avg R/R} = \frac{1}{N}\sum_{i=1}^{N} R_i \quad\text{with}\quad R_i = \frac{\text{Realized PnL}_i}{\text{Initial Risk}_i}
$$

**Example:**

- Three trades: +3R, -1R, +1R
- Avg R/R: (3 - 1 + 1) / 3 = **1R**

---

### 5. Win Rate

Percentage of winning trades.

$$
\text{Win Rate} = \frac{\text{Number of Winning Trades}}{\text{Total Trades}} \times 100
$$

---

### 6. System Quality Number (SQN)

A statistical measure of trading system quality.

$$
\text{SQN} = \frac{\sqrt{N} \times \overline{R}}{\sigma_R}
$$

Where:

- N = Number of trades
- $\overline{R}$ = Average R-Multiple
- $\sigma_R$ = Standard deviation of R-Multiples

**Interpretation:**

- **< 1.6:** Poor
- **1.6 - 2.0:** Average
- **2.0 - 2.5:** Good
- **2.5 - 3.0:** Excellent
- **3.0 - 5.0:** Holy Grail
- **> 5.0:** Legendary

---

### 7. MAE (Maximum Adverse Excursion)

The largest negative movement during a trade.

$$
\text{MAE} = \text{Entry Price} - \text{Lowest Price (Long)} \text{ or } \text{Highest Price (Short)} - \text{Entry Price}
$$

**Use:** Shows how far the trade went against you before it (hopefully) recovered.

---

### 8. MFE (Maximum Favorable Excursion)

The largest positive movement during a trade.

$$
\text{MFE} = \text{Highest Price (Long)} - \text{Entry Price} \text{ or } \text{Entry Price} - \text{Lowest Price (Short)}
$$

**Use:** Shows how much profit you "left on the table".

---

### 9. Efficiency

How much of the maximum possible profit (MFE) did you realize? Two surfaces use related but different definitions:

- **Deep Dive → Execution** (tooltip): `Efficiency = Realized PnL / MFE × 100`
- **Journal table, Efficiency column** (stored on the trade): `Efficiency = Net PnL / (MFE × Position Size)`

**Example (Execution):**

- MFE: $500 (max. possible profit)
- Realized: $300 (actual profit)
- Efficiency: 300 / 500 = **60%**

**Interpretation:**

- **Above ~80%:** Suggests good exit timing
- **50-80%:** Solid
- **Below ~50%:** Suggests you exit trades too early

---

<a id="best-practices"></a>

## Best Practices & Tips

### Workflow Recommendation

**Daily Routine:**

1. Open the Journal after each trading day
2. Check **Performance → Equity Curve**: Am I on track?
3. Check **Discipline → Hourly PnL**: Did I trade at good times?
4. Add tags and notes to all trades (IMMEDIATELY, not later!)

**Weekly Analysis:**

1. Deep Dive → **Time**: Are there bad hours/days?
2. Deep Dive → **Strategies**: Which tags work?
3. Deep Dive → **Behavior**: How are my streaks?
4. Create Backup in Settings (JSON) to preserve your work

**Monthly Review:**

1. Performance → **Monthly PnL**: Was the month profitable?
2. **Quality Tab**: How has my PF developed?
3. Deep Dive → **Performance**: Analyze rolling metrics
4. Deep Dive → **Leakage**: Where am I losing money?
5. **Adjust strategies** based on the data

---

### Avoid Common Mistakes

❌ **Not using tags**
→ Tag every trade: strategy analysis requires tags!

❌ **Writing notes too late**
→ Write notes IMMEDIATELY after the trade, not days later. You'll forget important details otherwise.

❌ **Too many trades**
→ Quality over Quantity! Many bad trades = high fees + bad Win Rate.

❌ **Ignoring Drawdown**
→ At > 15% Drawdown PAUSE, don't continue!

❌ **Emotional decisions after streaks**
→ After 3 losses or 5 wins: Be extra cautious!

❌ **Not exporting data**
→ Weekly backup via Settings = backup of your work! (CSV export covers the journal only.)

---

### How to Use the Journal Optimally?

✅ **Be honest with yourself**
→ Also note mistakes: "FOMO", "Revenge", "Bad Entry". Only this way you learn!

✅ **Use screenshots**
→ A picture is worth 1000 words. Save your setup visually.

✅ **Combine Calculator + Journal**
→ The Calculator plans, the Journal analyzes. Hand in hand!

✅ **Follow the data, not your gut feeling**
→ If the data says "You lose money on Fridays", then don't trade on Fridays. Even if it "feels good".

✅ **Scale only when data justifies it**
→ Increase risk/position size only with:

- PF > 1.5
- At least 50 trades
- Drawdown < 10%
- Consistency over 3+ months

---

**Success in trading is not a sprint, it's a marathon. Your journal is your training plan.**

Use it daily, learn from every trade, and let the data guide your decisions – not your emotions.

🚀 **Good luck with your trading!**
