/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as
 * published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

import { apiService } from "../apiService";
import { marketState } from "../../stores/market.svelte";
import { normalizeSymbol } from "../../utils/symbolUtils";
import { tradeState } from "../../stores/trade.svelte";
import { RequestDeduplicator } from "../../utils/requestDeduplicator";
import { logger } from "../logger";
import { storageService } from "../storageService";
import { getOptimalTimeframe, safeTfToMs } from "../../utils/timeUtils";
import { BROKER_CAPABILITIES } from "../../config/brokerCapabilities";
import { Decimal } from "decimal.js";
import { type Kline } from "../technicalsTypes";
import { settingsState } from "../../stores/settings.svelte";
import { type SubscriptionRegistry } from "./subscriptionRegistry";

/**
 * Result of a "load older candles" attempt (BUG-0296):
 * - `loaded`    — the fetch succeeded and appended older candles
 * - `exhausted` — the fetch succeeded but the exchange has nothing older
 * - `busy`      — another load for this symbol/timeframe is already in flight
 * - `error`     — the fetch failed; safe to retry on the next scroll
 */
export type LoadMoreHistoryResult = "loaded" | "exhausted" | "busy" | "error";

/** Candles the venue returns per request, whatever limit is asked for. */
const VENUE_PAGE = 200;

/**
 * HTTP pages one repair may spend, counted the way the venue does: a synthetic
 * timeframe (3m, 6m, ...) costs one page per 200 BASE candles. A longer hole
 * is closed from its newest end, so what is left of it moves back and the next
 * repair carries on from there.
 */
const OPEN_REPAIR_PAGES = 10;
/** A repair of a live series competes with the user's own loads; it stays small. */
const LIVE_REPAIR_PAGES = 3;
/** Live repairs running at once, across every symbol and timeframe. */
const MAX_LIVE_REPAIRS = 1;

/** Minimum pause between two checks of the same live series. */
const HOLE_CHECK_INTERVAL_MS = 10_000;
/** Wait after a repair failed or found nothing to ask for; doubles up to the maximum. */
const BACKOFF_START_MS = 10_000;
const BACKOFF_MAX_MS = 5 * 60_000;
const WARN_INTERVAL_MS = 30_000;
/** Bookkeeping per series and hole stays bounded over a long session. */
const MAX_REMEMBERED = 1000;

/** Two neighbouring candles with missing ones between them. */
interface Hole {
    from: number;
    to: number;
}

export class HistoryFetcher {
    constructor(registry: SubscriptionRegistry) {
        this.registry = registry;
    }
    public registry!: SubscriptionRegistry;
    public pendingRequests = new RequestDeduplicator<void>();
    public requestStartTimes = new Map<string, number>();
    public exhaustedHistory = new Set<string>();
    public historyLocks = new Set<string>();
    public inFlight: number = 0;
    public onHistoryUpdated?: (symbol: string, tf: string) => void;
    /** Holes the venue answered for without a candle inside them. */
    private venueHoles = new Set<string>();
    private lastHoleCheck = new Map<string, number>();
    private repairBackoff = new Map<string, { until: number; delay: number }>();
    private liveRepairs = 0;
    private lastRepairWarn = 0;
    private lastErrorLog: number = 0;
    private readonly errorLogIntervalMs: number = 30000;

    public async ensureShallowHistory(symbol: string, tf: string): Promise<boolean> {
        const provider = settingsState.apiProvider;
        if (provider !== "bitunix") return false;
        const lockKey = `${symbol}:${tf}:shallow`;
        if (this.historyLocks.has(lockKey) || this.exhaustedHistory.has(`${symbol}:${tf}`)) {
          return true;
        }

        this.historyLocks.add(lockKey);
        let shouldRefresh = false;
        try {
          const currentData = marketState.data[symbol]?.klines[tf] || [];
          if (currentData.length >= 250) return true; // Already have enough for basic technicals

           // Fetch small batch
          const limit = 300;
          const klines = await apiService.fetchBitunixKlines(symbol, tf, limit, undefined, Date.now());

          if (klines && klines.length > 0) {
              const filled = this.fillGaps(klines, safeTfToMs(tf));
              marketState.updateSymbolKlines(symbol, tf, filled, "rest");
              shouldRefresh = true;
          }
          return true;
        } catch (e) {
          logger.warn("market", `[History] Shallow fetch failed for ${symbol}:${tf}`, e);
          return false;
        } finally {
          this.historyLocks.delete(lockKey);
          if (shouldRefresh) {
               // FORCE REFRESH TECHNICALS (Now that lock is released)
              this.onHistoryUpdated?.(symbol, tf);
          }
        }
    }

    /**
     * The repair a chart load makes. It leaves the series alone while a live
     * repair of it runs: two repairs of the same holes would send the same
     * requests twice, and the live one reports its candles when it ends.
     */
    private async closeHolesOnOpen(symbol: string, tf: string): Promise<boolean> {
        if (this.isRepairing(symbol, tf)) return false;
        return this.closeHoles(symbol, tf, OPEN_REPAIR_PAGES);
    }

    /** Whether a live series is being repaired right now (BUG-1004). */
    public isRepairing(symbol: string, tf: string): boolean {
        return this.historyLocks.has(`${symbol}:${tf}:repair`);
    }

    /** Ask the venue again about every hole (BUG-1004). */
    public forgetHoles() {
        this.venueHoles.clear();
        this.lastHoleCheck.clear();
        this.repairBackoff.clear();
    }

    private remember<K, V>(map: Map<K, V>, key: K, value: V) {
        map.set(key, value);
        if (map.size > MAX_REMEMBERED) map.delete(map.keys().next().value as K);
    }

    private markVenueHole(symbol: string, tf: string, hole: Hole) {
        this.venueHoles.add(`${symbol}:${tf}:${hole.from}:${hole.to}`);
        if (this.venueHoles.size > MAX_REMEMBERED) {
            this.venueHoles.delete(this.venueHoles.values().next().value as string);
        }
    }

    private backOff(key: string) {
        const delay = Math.min((this.repairBackoff.get(key)?.delay ?? BACKOFF_START_MS / 2) * 2, BACKOFF_MAX_MS);
        this.remember(this.repairBackoff, key, { until: Date.now() + delay, delay });
    }

    /** HTTP pages a request for `candles` candles of `tf` costs. */
    private httpPages(tf: string, candles: number): number {
        return Math.max(1, Math.ceil((candles * this.baseMultiplier(tf)) / VENUE_PAGE));
    }

    /** Base candles the venue is asked for per candle of `tf`. */
    private baseMultiplier(tf: string): number {
        const natives = BROKER_CAPABILITIES["bitunix"]?.nativeTimeframes || ["1m", "5m", "15m", "30m", "1h", "4h", "1d", "1w", "1M"];
        return Math.max(1, getOptimalTimeframe(tf, natives).multiplier);
    }

    /**
     * The newest hole the venue may still have candles for, within the window
     * the chart and its indicators use (BUG-1004).
     */
    private newestHole(symbol: string, tf: string): Hole | null {
        const series = marketState.data[symbol]?.klines[tf] || [];
        const threshold = safeTfToMs(tf) * 1.1; // months differ in length, as in fillGaps
        const window = Math.max(settingsState.chartHistoryLimit || 1000, VENUE_PAGE);
        for (let i = series.length - 1; i >= Math.max(1, series.length - window); i--) {
            const from = series[i - 1].time;
            const to = series[i].time;
            if (to - from > threshold && !this.venueHoles.has(`${symbol}:${tf}:${from}:${to}`)) {
                return { from, to };
            }
        }
        return null;
    }

    /**
     * Load the candles missing inside the stored series, newest hole first, and
     * spend at most `maxPages` HTTP pages doing it. Never throws: a failure
     * starts a wait before the next attempt. Only candles the venue returned
     * are stored; nothing is filled in.
     *
     * BUG-1004: every other path adds candles at one end only. After a pause
     * longer than one request reaches back, the middle stayed missing and the
     * indicators were drawn across it. The caller holds the history lock.
     *
     * @returns whether candles were added
     */
    private async closeHoles(symbol: string, tf: string, maxPages: number): Promise<boolean> {
        const key = `${symbol}:${tf}`;
        if ((this.repairBackoff.get(key)?.until ?? 0) > Date.now()) return false;

        const step = safeTfToMs(tf);
        let added = false;
        let spent = 0;
        let previous: Hole | null = null;
        try {
            for (;;) {
                const hole = this.newestHole(symbol, tf);
                if (!hole) break;
                // The same hole twice means the last answer changed nothing.
                if (previous && previous.from === hole.from && previous.to === hole.to) {
                    this.markVenueHole(symbol, tf, hole);
                    previous = null;
                    continue;
                }
                previous = hole;

                // Ask for what is missing, not for a full page.
                // ...and no more than the rest of the budget pays for, so the
                // first request is bounded too. The newest candles of the hole
                // come first; what is left of it is the next repair's.
                const missingCount = Math.max(1, Math.round((hole.to - hole.from) / step) - 1);
                const affordable = Math.floor(((maxPages - spent) * VENUE_PAGE) / this.baseMultiplier(tf));
                if (affordable < 1) break;
                const wanted = Math.min(VENUE_PAGE, missingCount, affordable);
                spent += this.httpPages(tf, wanted);

                const batch = await apiService.fetchBitunixKlines(symbol, tf, wanted, undefined, hole.to - 1);
                if (!batch || batch.length === 0) {
                    // An empty answer shows nothing about the hole: try again later.
                    this.backOff(key);
                    return added;
                }
                const missing = batch.filter((k) => k.time > hole.from && k.time < hole.to);
                if (missing.length === 0) {
                    // Candles before the hole, none inside it: the venue has
                    // none. The gap stays visible instead of being invented.
                    this.markVenueHole(symbol, tf, hole);
                    continue;
                }

                marketState.updateSymbolKlines(symbol, tf, missing, "rest");
                storageService.saveKlines("bitunix", symbol, tf, missing);
                added = true;
            }
            if (added) this.repairBackoff.delete(key);
        } catch (e) {
            this.backOff(key);
            const now = Date.now();
            if (now - this.lastRepairWarn > WARN_INTERVAL_MS) {
                this.lastRepairWarn = now;
                logger.warn("market", `[History] Could not load missed candles for ${key}, will retry.`, e);
            }
        }
        return added;
    }

    /**
     * Repair a live series. After the machine slept or the socket dropped, the
     * first new candle makes the series look fresh, so staleness polling never
     * notices what was missed in between.
     *
     * One repair runs at a time across all series, so waking from standby does
     * not send every chart's repair to the venue at once. It takes its own lock:
     * `ensureHistory` neither waits for it nor reports "already loading".
     */
    public async repairLiveSeries(symbol: string, tf: string): Promise<void> {
        if (settingsState.apiProvider !== "bitunix") return;
        if (!settingsState.entitlement.capabilities.marketData) return;
        const key = `${symbol}:${tf}`;
        const repairKey = `${key}:repair`;
        if (this.historyLocks.has(key) || this.historyLocks.has(repairKey)) return;
        if (this.liveRepairs >= MAX_LIVE_REPAIRS) return;

        const now = Date.now();
        if (now - (this.lastHoleCheck.get(key) ?? 0) < HOLE_CHECK_INTERVAL_MS) return;
        this.remember(this.lastHoleCheck, key, now);
        if (!this.newestHole(symbol, tf)) return;

        let changed: boolean;
        this.liveRepairs++;
        this.historyLocks.add(repairKey);
        try {
            changed = await this.closeHoles(symbol, tf, LIVE_REPAIR_PAGES);
        } finally {
            this.historyLocks.delete(repairKey);
            this.liveRepairs--;
        }
        if (changed) this.onHistoryUpdated?.(symbol, tf);
    }

    /**
     * Backfill `symbol`:`tf` history into marketState, paginating around the
     * exchange's per-request candle cap (Bitunix hard-caps at 200 regardless
     * of the requested limit).
     *
     * @param targetLimit How many candles to aim for. Defaults to the user's
     *   chart history setting. Callers that need a specific indicator warm-up
     *   depth (e.g. the market analyst needs ~3x the EMA 200 period) pass their
     *   own target so they neither under-fetch nor drag the full chart depth.
     */
    public async ensureHistory(symbol: string, tf: string, targetLimit?: number): Promise<boolean> {
        const provider = settingsState.apiProvider;
        if (provider !== "bitunix") return false;
        const lockKey = `${symbol}:${tf}`;
        if (this.historyLocks.has(lockKey)) {
            return true; // Already loading
        }

        this.historyLocks.add(lockKey);
        try {
            // 1. Try Load from DB
            const stored = await storageService.getKlines(provider, symbol, tf);
            if (stored && stored.length > 0) {
                marketState.updateSymbolKlines(symbol, tf, stored, "rest");
            }

            // 2. Check current store state and exhaustion to avoid redundant backfills
            const currentData = marketState.data[symbol]?.klines[tf] || [];
            const limit = targetLimit ?? (settingsState.chartHistoryLimit || 1000);
            const exhaustKey = `${symbol}:${tf}`;

            // BUG-1004: enough candles is not the same as current ones. A cache
            // that ends before a pause has to be joined to the present first.
            const newest = currentData.at(-1)?.time ?? 0;
            const isCurrent = Date.now() - newest < 2 * safeTfToMs(tf);
            const isDeepEnough = () =>
                (marketState.data[symbol]?.klines[tf]?.length ?? 0) >= limit ||
                this.exhaustedHistory.has(exhaustKey);

            if (isDeepEnough() && isCurrent) {
                const repaired = await this.closeHolesOnOpen(symbol, tf);
                if (repaired) this.onHistoryUpdated?.(symbol, tf);
                return repaired;
            }

            // 3. Execute Fetch Logic
            // INITIAL FETCH: Use 200 to align with Bitunix actual behavior and prevent logic issues
            const initialLimit = 200;
            const klines1 = await apiService.fetchBitunixKlines(symbol, tf, initialLimit, undefined, Date.now());

            if (klines1 && klines1.length > 0) {
                // Apply fillGaps to initial batch
                const filled1 = this.fillGaps(klines1, safeTfToMs(tf));
                marketState.updateSymbolKlines(symbol, tf, filled1, "rest");
                storageService.saveKlines(provider, symbol, tf, filled1); // Async save
                // Before counting depth: candles behind a hole are not usable depth.
                const repaired = await this.closeHolesOnOpen(symbol, tf);

                // Check if we have enough history now
                const currentLen = klines1.length;
                if (import.meta.env.DEV && (tf === '15m' || tf === '30m')) {
                    logger.log("market", `[History] ensureHistory ${symbol}:${tf} fetched ${currentLen} initial candles.`);
                }

                // Parallel Backfill (Hardened for Bitunix 200-candle limit)
                if (isDeepEnough()) {
                    if (repaired) this.onHistoryUpdated?.(symbol, tf);
                } else if (currentLen < limit) {
                    const batchSize = 200;
                    const intervalMs = safeTfToMs(tf);
                    const MAX_PARALLEL = 6; // W-12: Aligned with maxConcurrentPolls (6) to stay within rate-limiter budget

                    // Source of truth: store count
                    let currentTotal = marketState.data[symbol]?.klines[tf]?.length || klines1.length;
                    let lastOldestTime = marketState.data[symbol]?.klines[tf]?.[0]?.time || klines1[0].time;

                    logger.log("market", `[History] Starting parallel backfill for ${symbol}:${tf}. Target: ${limit}. Current: ${currentTotal}.`);

                    while (currentTotal < limit) {
                        const batchesNeeded = Math.ceil((limit - currentTotal) / batchSize);
                        const batchCount = Math.min(MAX_PARALLEL, batchesNeeded);

                        const promises = [];
                        for (let i = 0; i < batchCount; i++) {
                            // Predict end time for each batch based on expected density
                            const batchEndTime = lastOldestTime - 1 - (i * batchSize * intervalMs);
                            promises.push(apiService.fetchBitunixKlines(symbol, tf, batchSize, undefined, batchEndTime));
                        }

                        const results = await Promise.all(promises);
                        const allNewKlines: Kline[] = [];
                        let reachedEnd = false;

                        for (const batch of results) {
                            if (!batch || batch.length === 0) {
                                reachedEnd = true;
                                continue;
                            }
                            allNewKlines.push(...batch);
                        }

                        const totalBeforeMerge = currentTotal;

                        if (allNewKlines.length > 0) {
                            const filled = this.fillGaps(allNewKlines, intervalMs);
                            marketState.updateSymbolKlines(symbol, tf, filled, "rest");

                            // Re-evaluate state after merge
                            const updatedHistory = marketState.data[symbol]?.klines[tf] || [];
                            currentTotal = updatedHistory.length;
                            if (updatedHistory.length > 0) lastOldestTime = updatedHistory[0].time;
                        }

                        if (reachedEnd || allNewKlines.length === 0) {
                            logger.log("market", `[History] Backfill reached end of history for ${symbol}:${tf} at ${currentTotal}/${limit}.`);
                            this.exhaustedHistory.add(exhaustKey);
                            break;
                        }

                        // Termination guard: batches came back non-empty but the stored
                        // history did not grow, so another identical round will not help.
                        // Without this the loop spins forever issuing API requests —
                        // reachable whenever the upstream ignores our endTime and keeps
                        // returning the same window, or every candle is a duplicate the
                        // store discards.
                        if (currentTotal <= totalBeforeMerge) {
                            logger.warn(
                                "market",
                                `[History] Backfill made no progress for ${symbol}:${tf} at ${currentTotal}/${limit} ` +
                                `(${allNewKlines.length} candles returned, none new). Marking history exhausted.`,
                            );
                            this.exhaustedHistory.add(exhaustKey);
                            break;
                        }
                    }

                    // FORCE FINAL CALCULATION
                    this.onHistoryUpdated?.(symbol, tf);
                }
            }
            return true;
        } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            // On rate-limit errors the exchange told us to back off, not that history is
            // exhausted. Remove the exhausted marker so the polling loop retries on the
            // next cycle rather than silently skipping this timeframe forever.
            if (msg.includes("too frequently") || msg.includes("429") || msg.includes("klineError")) {
                this.exhaustedHistory.delete(`${symbol}:${tf}`);
                logger.warn("market", `[History] Rate-limited for ${symbol}:${tf}. Will retry next cycle.`);
            } else {
                logger.error("market", `[History] Unexpected error in ensureHistory for ${symbol}:${tf}`, e);
            }
            return false;
        } finally {
            this.historyLocks.delete(lockKey);
        }
    }

    public fillGaps(klines: Kline[], intervalMs: number): Kline[] {
        if (!klines || klines.length < 2) return klines || [];
        if (klines[0] && !(klines[0].open instanceof Decimal)) {
          // Fallback if somehow not Decimal, though types suggest it is.
          // In strict TS, this check might not be needed if typed correctly, but for runtime safety:
          return klines;
        }

        let hasGaps = false;
        const threshold = intervalMs * 1.1;
        for (let i = 1; i < klines.length; i++) {
          // Simple subtraction check is much cheaper than object allocation
          if (klines[i].time - klines[i-1].time > threshold) {
              hasGaps = true;
              break;
          }
        }

        if (!hasGaps) {
          return klines;
        }

        const result: Kline[] = [];
        let prev = klines[0];
        result.push(prev);
        const MAX_GAP_FILL = 5000;
        for (let i = 1; i < klines.length; i++) {
          const curr = klines[i];

          // Hardening: Basic structural check for current item
          if (!curr || typeof curr.time !== "number") continue;

          const diff = curr.time - prev.time;
          if (diff > threshold) {
               // Calculate missing candles
               // Example: T=0, T=3. Diff=3. Interval=1. 3/1 - 1 = 2 missing (T+1, T+2).
               const gapCount = Math.floor(diff / intervalMs) - 1;

               if (gapCount > 0) {
                   const fillCount = Math.min(gapCount, MAX_GAP_FILL);

                   if (gapCount >= MAX_GAP_FILL) {
                       logger.error("market", `[fillGaps] CRITICAL: Max gap fill limit reached (${MAX_GAP_FILL}) for candle interval ${intervalMs}. Data discontinuity possible.`);
                   }

                   const fillClose = prev.close; // Reuse Decimal reference
                   let nextTime = prev.time + intervalMs;

                   for (let j = 0; j < fillCount; j++) {
                       result.push({
                           time: nextTime,
                           open: fillClose,
                           high: fillClose,
                           low: fillClose,
                           close: fillClose,
                           volume: new Decimal(0)
                       });
                       nextTime += intervalMs;
                   }
               }
          }
          result.push(curr);
          prev = curr;
        }

        return result;
    }

    /**
     * Fetch one batch of candles older than the oldest candle currently in
     * the store. The result distinguishes "nothing older exists" from
     * "the fetch failed": callers must only treat `exhausted` as final,
     * never an `error` (BUG-0296 — a transient network blip used to
     * permanently disable history loading for the whole chart window).
     */
    public async loadMoreHistory(symbol: string, tf: string): Promise<LoadMoreHistoryResult> {
        const lockKey = `more:${symbol}:${tf}`;
        if (this.historyLocks.has(lockKey)) return "busy";
        const globalLock = `${symbol}:${tf}`;
        if (this.historyLocks.has(globalLock)) return "busy";
        this.historyLocks.add(lockKey);
        try {
            const data = marketState.data[symbol];
            if (!data || !data.klines || !data.klines[tf] || data.klines[tf].length === 0) {
                return "exhausted";
            }

            const history = data.klines[tf];
            // Ensure sorted
            const oldestTime = history[0].time;

            logger.debug("market", `[History] loadMoreHistory for ${symbol}:${tf}. Oldest: ${oldestTime}`);

            // Fetch older batch (Bitunix specific)
            // Use -1 to ensure we get data strictly BEFORE the current oldest
            const newKlines = await apiService.fetchBitunixKlines(symbol, tf, 200, undefined, oldestTime - 1);

            if (newKlines && newKlines.length > 0) {
                const filled = this.fillGaps(newKlines, safeTfToMs(tf));
                marketState.updateSymbolKlines(symbol, tf, filled, "rest", false);
                return "loaded";
            }
            return "exhausted";
        } catch (e) {
            logger.warn("market", `[History] Error loading more history for ${symbol}`, e);
            return "error";
        } finally {
            this.historyLocks.delete(lockKey);
        }
    }

    public async pollSymbolChannel(symbol: string, channel: string, provider: "bitunix" | "bitget") {
        if (!settingsState.entitlement.capabilities.marketData) return;
        const lockKey = `${symbol}:${channel}`;
        return this.pendingRequests.execute(lockKey, async () => {
            this.inFlight++;
            try {
                this.requestStartTimes.set(lockKey, Date.now());
                // Determine priority: high for the main trading symbol, normal for the rest
                const isMainSymbol =
                  tradeState.symbol &&
                  normalizeSymbol(tradeState.symbol, "bitunix") === symbol;
                const priority = isMainSymbol ? "high" : "normal";

                // Hardening: Wrap API calls in strict timeout
                const timeoutMs = 10000;
                // Removed redundant withTimeout wrapper which caused memory leaks.
                // apiService handles timeout internally.

                if (channel === "price" || channel === "ticker") {
                    const data = await apiService.fetchTicker24h(
                      symbol,
                      provider,
                      priority,
                      timeoutMs
                    );
                    marketState.updateSymbol(symbol, {
                      lastPrice: data.lastPrice,
                      // BUG-0512: the bridge used to refresh every price field
                      // except the one PnL is priced from. The venue sends a
                      // mark price on this endpoint, so the gap-bridge now
                      // carries it — WS stays primary, REST only fills gaps.
                      markPrice: data.markPrice,
                      highPrice: data.highPrice,
                      lowPrice: data.lowPrice,
                      volume: data.volume,
                      priceChangePercent: data.priceChangePercent,
                      quoteVolume: data.quoteVolume,
                    }, "rest");
                } else if (channel.startsWith("kline_")) {
                    const tf = channel.replace("kline_", "");
                    const klines = await (provider === "bitget"
                      ? apiService.fetchBitgetKlines(symbol, tf, 1000, undefined, undefined, "normal", timeoutMs)
                      : apiService.fetchBitunixKlines(symbol, tf, 1000, undefined, undefined, "normal", timeoutMs));

                    if (klines && klines.length > 0) {
                      const filled = this.fillGaps(klines, safeTfToMs(tf));
                      marketState.updateSymbolKlines(symbol, tf, filled, "rest");
                      storageService.saveKlines(provider, symbol, tf, filled);
                    }
                }
            } catch (e) {
                const now = Date.now();
                if (now - this.lastErrorLog > this.errorLogIntervalMs) {
                    logger.warn("market", `[MarketWatcher] Polling error for ${symbol}/${channel}`, e);
                    this.lastErrorLog = now;
                }
            } finally {
                // Lock is released by RequestDeduplicator, but we still clean up metadata
                this.requestStartTimes.delete(lockKey);

                // Check if this request was already pruned as a zombie
                if (this.registry.prunedRequestIds.has(lockKey)) {
                    this.registry.prunedRequestIds.delete(lockKey);
                    // Do NOT decrement inFlight, as it was already decremented by pruneZombieRequests
                } else {
                    this.inFlight = Math.max(0, this.inFlight - 1);
                }
            }
        });
    }
}
