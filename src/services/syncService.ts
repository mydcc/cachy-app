/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

import { parseTimestamp, generateId } from "../utils/utils";
import { journalState } from "../stores/journal.svelte";
import { readGridStates, readGrids } from "./alertEngine/gridStore";
import { createLiveGridJournalIndex, liveGridHeldSides } from "./alertEngine/liveGrid";
import { riskState } from "../stores/riskLimits.svelte";
import { uiState } from "../stores/ui.svelte";
import { settingsState } from "../stores/settings.svelte";
import { keysForActiveAccount } from "../stores/settings/accounts";
import { accountEpoch } from "./accountEpoch.svelte";
import { apiService } from "./apiService";
import type { JournalEntry } from "../stores/types";
import { Decimal } from "decimal.js";
import { get } from "svelte/store";
import { _ } from "../locales/i18n";
import type { TranslationKey } from "../locales/schema";
import { trackCustomEvent } from "./trackingService";
import { appFetch } from "../lib/appAuth";
import { calculator } from "../lib/calculator";
import { refreshDerivedFeeRates } from "./feeRateService";
import { exchangeSignedFetch } from "../utils/exchange/browserSigning";
import {
  buildPositionsHistoryQueryParams,
  buildSyncOrdersQueryParams,
} from "../utils/exchange/venueQueries";
import type { Kline } from "./technicalsTypes";

/** Page size for the order-history walk; the venue's own ceiling is lower. */
const ORDERS_PAGE_SIZE = 100;
/**
 * A walk bound, not a target: a corrupt cursor could otherwise keep the loop
 * asking for pages forever. 50 pages is five thousand orders, well past what
 * a journal wants in one sync, and a page that stops yielding a cursor ends
 * the walk long before this.
 */
const ORDERS_MAX_PAGES = 50;

// Raw Bitunix position payload as returned by /api/sync/positions-history and
// /api/sync/positions-pending, before it is normalized into a JournalEntry.
interface RawSyncPosition {
  positionId?: string;
  symbol: string;
  side?: string;
  ctime?: number;
  mtime?: number;
  entryPrice?: string | number;
  closePrice?: string | number;
  leverage?: string | number;
  unrealizedPNL?: string | number;
  realizedPNL?: string | number;
  realizedPnl?: string | number;
  pnl?: string | number;
  funding?: string | number;
  fee?: string | number;
  qty?: string | number;
  maxQty?: string | number;
  amount?: string | number;
  size?: string | number;
  stopLossPrice?: string | number;
  sl?: string | number;
}

// Raw Bitunix order payload as returned by /api/sync/orders, restricted to
// the fields used here to derive stop-loss prices for history positions.
interface RawSyncOrder {
  symbol: string;
  type: string;
  stopPrice?: string | number;
  triggerPrice?: string | number;
  createTime?: number;
  updateTime?: number;
}

// --- Helper Functions for Optimization ---

function calculateInterval(posTime: number, closeTime: number): string {
  const durationMin = (closeTime - posTime) / 60000;
  if (durationMin > 1000) {
    if (durationMin <= 5000) return "5m";
    else if (durationMin <= 15000) return "15m";
    else return "1h";
  }
  return "1m";
}

export async function fetchBatchedKlines(trades: RawSyncPosition[]) {
  const prepared = trades.map((p) => {
    const posTime = parseTimestamp(p.ctime);
    let closeTime = parseTimestamp(p.mtime || p.ctime);
    if (closeTime <= 0) closeTime = Date.now();
    const interval = calculateInterval(posTime, closeTime);
    return { ...p, _posTime: posTime, _closeTime: closeTime, _interval: interval };
  });

  const groups = new Map<string, typeof prepared>();
  for (const item of prepared) {
    if (item._posTime <= 0 || item._closeTime <= item._posTime) continue;
    const key = `${item.symbol}:${item._interval}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(item);
  }

  // key -> Array of {start, end, klines}
  const results = new Map<string, Array<{ start: number; end: number; klines: Kline[] }>>();
  const fetchTasks: Array<{symbol: string, interval: string, start: number, end: number, key: string}> = [];

  for (const [key, items] of groups.entries()) {
    const [symbol, interval] = key.split(":");
    items.sort((a, b) => a._posTime - b._posTime);

    const intervalMs =
      interval === "1m"
        ? 60000
        : interval === "5m"
        ? 300000
        : interval === "15m"
        ? 900000
        : 3600000;

    let currentStart = items[0]._posTime;
    let currentEnd = items[0]._closeTime;

    const pushTask = (s: number, e: number) => {
        fetchTasks.push({ symbol, interval, start: s, end: e, key });
    };

    for (let i = 1; i < items.length; i++) {
        const item = items[i];
        const potentialEnd = Math.max(currentEnd, item._closeTime);
        const candlesNeeded = (potentialEnd - currentStart) / intervalMs;

        if (candlesNeeded <= 1000) {
            currentEnd = potentialEnd;
        } else {
            pushTask(currentStart, currentEnd);
            currentStart = item._posTime;
            currentEnd = item._closeTime;
        }
    }
    pushTask(currentStart, currentEnd);
  }

  // Execute all tasks concurrently
  await Promise.all(fetchTasks.map(async (task) => {
      try {
          const klines = await apiService.fetchBitunixKlines(task.symbol, task.interval, 1000, task.start, task.end, "normal", 30000);
          if (!results.has(task.key)) results.set(task.key, []);
          results.get(task.key)!.push({ start: task.start, end: task.end, klines });
      } catch (err) {
          console.warn(`[Sync] Failed to fetch batch klines for ${task.symbol}`, err);
      }
  }));

  return {
    getKlines: (symbol: string, interval: string, start: number, end: number) => {
        const key = `${symbol}:${interval}`;
        const blocks = results.get(key);
        if (!blocks) return [];
        // Find block that covers the range. Since we might have multiple blocks,
        // we look for one that covers the start time and hopefully the end time.
        // Or we just search for klines across all blocks?
        // Simpler: Just filter from all blocks for that key.
        // There shouldn't be too many blocks or overlap issues since we sorted.
        const allKlines = blocks.flatMap(b => b.klines || []);
        // Deduplicate? Bitunix might return overlapping candles if we requested so.
        // But for filtering, just checking time is enough.
        return allKlines.filter((k: Kline) => k.time >= start && k.time <= end);
    }
  };
}

export const syncService = {
  // Private static lock to prevent concurrent sync operations
  _syncLock: false,

  syncBitunixPositions: async () => {
    const settings = settingsState;
    if (!settings.entitlement.isPro) return;
    const bitunixKeys = keysForActiveAccount(settings.accounts, settings.activeAccountId, "bitunix");
    // FEAT-0026. Captured before the first await and re-checked before every
    // journal write: this routine makes three concurrent REST calls with a
    // deliberate pause between kline batches, so a switch lands inside it
    // routinely rather than exceptionally.
    const session = accountEpoch.current();
    const syncAccountId = settings.activeAccountId;
    const syncProvider = settings.apiProvider;

    /**
     * Whether an existing entry belongs to the account being synced.
     *
     * The two filters below drop stale synced open positions before writing
     * fresh ones. They used to drop *every* non-manual open entry, so syncing
     * one account deleted the open trades another account had synced. An
     * entry with no `accountId` predates FEAT-0026; matching it on provider
     * keeps today's behaviour exactly for existing journals, while an entry
     * from a different account is left alone rather than removed.
     */
    const belongsToSyncedAccount = (j: { accountId?: string; provider?: string }) =>
      j.accountId === syncAccountId ||
      (j.accountId === undefined && j.provider === syncProvider);
    if (!bitunixKeys.key || !bitunixKeys.secret) {
      uiState.showError("settings.apiKeysRequired");
      return;
    }

    // Atomic lock check and set - prevents race conditions
    if (syncService._syncLock) {
      console.warn("[Sync] Sync already in progress (locked), skipping...");
      return;
    }
    syncService._syncLock = true;

    uiState.update((s) => ({ ...s, isPriceFetching: true, isSyncing: true }));
    uiState.setSyncProgress({ total: 0, current: 0, step: "Initializing..." });

    try {
      // FEAT-0405 — signing happens here, so the secret never leaves the
      // device; the route only checks that the bytes it forwards are the bytes
      // this envelope covered.
      const signingKeys = {
        apiKey: bitunixKeys.key,
        apiSecret: bitunixKeys.secret,
      };

      /**
       * The order history, one signed page at a time.
       *
       * Bitunix derives the next page's `endTime` from the page it just
       * returned, so only a caller holding that response can sign the next
       * request. That caller is this loop now; `/api/sync/orders` answers one
       * page plus the cursor and keeps no state between calls.
       */
      const fetchOrderPages = async (): Promise<RawSyncOrder[]> => {
        const collected: RawSyncOrder[] = [];
        let endTime: number | undefined;

        for (let page = 0; page < ORDERS_MAX_PAGES; page++) {
          const body = endTime === undefined
            ? { limit: ORDERS_PAGE_SIZE }
            : { limit: ORDERS_PAGE_SIZE, endTime };

          const response = await exchangeSignedFetch({
            cachyPath: "/api/sync/orders",
            keys: signingKeys,
            fetchFn: appFetch,
            payload: body,
            queryParams: buildSyncOrdersQueryParams(body),
          });
          if (!response.ok) throw new Error("apiErrors.fetchFailed");

          const result = (await response.json()) as {
            data?: RawSyncOrder[];
            nextEndTime?: number | null;
          };
          if (Array.isArray(result.data)) collected.push(...result.data);

          // `null` is the venue saying there is nothing older; a missing
          // cursor is a route that predates FEAT-0405, and continuing from a
          // cursor we do not have would just refetch the same page.
          if (result.nextEndTime === null || result.nextEndTime === undefined) {
            break;
          }
          endTime = result.nextEndTime;
        }

        return collected;
      };

      // FEAT-0370 — the endpoints are independent, so dispatch them
      // concurrently and settle them as one batch: total sync time drops
      // from the sum of turnarounds to roughly the slowest single one.
      const ordersPromise = fetchOrderPages().then(
        (data) => ({ ok: true as const, data }),
        (reason: unknown) => ({ ok: false as const, reason }),
      );

      const [historySettled, pendingSettled] = await Promise.allSettled([
        // 1. History Positions — ask for what the venue serves: the shared
        // builder clamps to the 100 ceiling, so sending more would promise a
        // page the venue never sees.
        exchangeSignedFetch({
          cachyPath: "/api/sync/positions-history",
          keys: signingKeys,
          fetchFn: appFetch,
          payload: { limit: 100 },
          queryParams: buildPositionsHistoryQueryParams({ limit: 100 }),
        }),
        // 2. Pending Positions — the signed query is empty, which is a shape
        // the envelope can represent only because `x-api-query` is read
        // present-or-absent rather than truthy.
        exchangeSignedFetch({
          cachyPath: "/api/sync/positions-pending",
          keys: signingKeys,
          fetchFn: appFetch,
          payload: {},
          queryParams: {},
        }),
      ]);

      // History is the critical endpoint: without it there is nothing to import.
      if (historySettled.status === "rejected")
        throw new Error("apiErrors.fetchFailed");
      const historyResponse = historySettled.value;
      if (!historyResponse.ok) throw new Error("apiErrors.fetchFailed");
      const historyResult = await historyResponse.json();
      if (historyResult.error) throw new Error("apiErrors.fetchFailed");
      const historyPositions = historyResult.data;

      let isPartialSync = false;
      // A non-critical endpoint degrades to an empty result instead of
      // aborting the whole sync, so valid history trades are still imported.
      const unwrapOptional = async (
        settled: PromiseSettledResult<Response>,
        label: string,
      ): Promise<{ data?: unknown } | null> => {
        if (settled.status === "rejected") {
          console.warn(`${label} sync failed (non-critical):`, settled.reason);
          isPartialSync = true;
          return null;
        }
        if (!settled.value.ok) {
          console.warn(`${label} sync failed (non-critical):`, "non-OK response");
          isPartialSync = true;
          return null;
        }
        try {
          return (await settled.value.json()) as { data?: unknown };
        } catch (e) {
          console.warn(`${label} sync failed (non-critical):`, e);
          isPartialSync = true;
          return null;
        }
      };

      // 2. Pending Positions (non-critical)
      const pendingResult = await unwrapOptional(
        pendingSettled,
        "Pending positions",
      );
      const pendingPositions: RawSyncPosition[] =
        pendingResult && Array.isArray(pendingResult.data)
          ? (pendingResult.data as RawSyncPosition[])
          : [];

      // 3. Orders (non-critical) — the walk ran alongside the batch above.
      const ordersResult = await ordersPromise;
      if (!ordersResult.ok) {
        console.warn("Order sync failed (non-critical):", ordersResult.reason);
        isPartialSync = true;
      }
      const orders: RawSyncOrder[] = ordersResult.ok ? ordersResult.data : [];

      // FEAT-0253 — learn this account's real maker/taker rates from the fills
      // the broker actually charged it. Awaited so the calculator has the
      // derived rates by the time the sync reports done, but it never throws:
      // an account with no usable fills is not a failed sync, it just leaves
      // the displayed rate labelled "assumed" instead of "from broker".
      await refreshDerivedFeeRates();

      // --- Processing Logic ---

      let newEntries: JournalEntry[] = [];
      let addedCount = 0;
      let refreshedCount = 0;
      const symbolSlMap: Record<string, Array<{ slPrice: Decimal; ctime: number }>> = {};

      // Build SL Map
      orders.forEach((o) => {
        if (
          o.type === "STOP_MARKET" ||
          o.type === "TAKE_PROFIT_MARKET" ||
          o.type === "STOP_LIMIT"
        ) {
          if (!symbolSlMap[o.symbol]) symbolSlMap[o.symbol] = [];
          symbolSlMap[o.symbol].push({
            slPrice: new Decimal(o.stopPrice || o.triggerPrice || 0),
            ctime: parseTimestamp(o.createTime || o.updateTime),
          });
        }
      });

      // Sort SL candidates
      Object.keys(symbolSlMap).forEach((k) => {
        symbolSlMap[k].sort((a, b) => a.ctime - b.ctime);
      });

      // Ensure IndexedDB journal hydration is complete before deduplicating or
      // replacing synced entries (ADR-0036 / H2).
      await journalState.ready;
      const hydration = (journalState as { hydrationState?: string }).hydrationState;
      if (hydration === "loading" || hydration === "unreadable" || hydration === "error") {
        return;
      }

      // FEAT-0879 review #8: a live grid journals its own position fill by
      // fill, fees included. Imported again as one position, its loss would
      // count twice against the day's limit, so the sync leaves it alone.
      const allStoredJournal = journalState.allStoredEntries();
      const gridPositionIds = new Set(
        allStoredJournal
          .map((j) => j.venuePositionId)
          .filter((id): id is string => typeof id === "string" && id !== ""),
      );

      // Review 2, N3: a grid's first fill can be journalled before the venue
      // names its position, so no entry carries the id yet; the side a
      // running live grid holds is its own all the same.
      let liveHeld = new Set<string>();
      try {
        liveHeld = liveGridHeldSides(readGrids(), readGridStates(), settingsState.activeAccountId);
      } catch (e) {
        console.warn("[Sync] Live grids could not be read; their open positions are left alone", e);
        liveHeld = new Set(["*"]);
      }
      const directionOf = (side: string): "long" | "short" => {
        const s = side.toLowerCase();
        return s.includes("sell") || s.includes("short") ? "short" : "long";
      };
      const heldByLiveGrid = (symbol: string, side: string): boolean => {
        if (liveHeld.has("*")) return true;
        const dir = directionOf(side);
        return liveHeld.has(`${String(symbol).trim().toUpperCase()}:${dir}`);
      };

      // Process Pending (Open) Positions
      const pendingEntries: JournalEntry[] = [];
      for (const p of pendingPositions) {
        const uniqueId = String(p.positionId || `OPEN-${p.symbol}-${p.ctime}`);
        if (gridPositionIds.has(uniqueId)) continue;
        if (heldByLiveGrid(p.symbol, p.side || "")) continue;

        const existingEntry = journalState.entries.find(
          (e) => String(e.tradeId) === uniqueId,
        );
        if (existingEntry) {
          // Refresh live fields from the fresh API payload while
          // preserving user-editable fields (notes, tags, screenshot)
          const funding = new Decimal(p.funding || 0);
          const fee = new Decimal(0);
          const refreshed: JournalEntry = {
            ...existingEntry,
            entryPrice: new Decimal(p.entryPrice || 0),
            leverage: new Decimal(p.leverage || 0),
            totalNetProfit: new Decimal(p.unrealizedPNL || 0),
            positionSize: new Decimal(p.qty || p.size || 0),
            totalFees: fee.abs().plus(funding.abs()),
            fundingFee: funding,
          };
          pendingEntries.push(refreshed);
          refreshedCount++;
          continue;
        }

        const funding = new Decimal(p.funding || 0);
        const fee = new Decimal(0); // Fees usually not final for open pos

        const pendingEntry: JournalEntry = {
          id: generateId(),
          tradeId: uniqueId,
          date: new Date(parseTimestamp(p.ctime)).toISOString(),
          symbol: p.symbol,
          tradeType: (p.side || "").toLowerCase().includes("sell")
            ? "short"
            : "long",
          status: "Open",
          leverage: new Decimal(p.leverage || 0),
          entryPrice: new Decimal(p.entryPrice || 0),
          exitPrice: new Decimal(0), // Open
          stopLossPrice: new Decimal(0), // Pending
          totalNetProfit: new Decimal(p.unrealizedPNL || 0), // Unrealized
          totalFees: fee.abs().plus(funding.abs()),
          notes: `Open Position. Funding: ${funding.toFixed(4)}`,
          positionSize: new Decimal(p.qty || p.size || 0),
          isManual: false,
          totalRR: new Decimal(0),
          accountSize: new Decimal(0),
          riskPercentage: new Decimal(0),
          fees: new Decimal(0),
          riskAmount: new Decimal(0),
          maxPotentialProfit: new Decimal(0),
          targets: [],
          calculatedTpDetails: [],
          tags: [],
          fundingFee: funding,
        };
        pendingEntries.push(pendingEntry);
        newEntries.push(pendingEntry);
        addedCount++;
      }

      // --- Process History (Optimized Parallel Batching) ---
      const existingHistoryIds = journalState.allStoredTradeIds();

      // Also exclude positions already tracked as pending to avoid duplicates
      // when the same positionId appears in both pending and history responses
      for (const pe of pendingEntries) {
        if (pe.tradeId) existingHistoryIds.add(String(pe.tradeId));
      }
      for (const id of gridPositionIds) existingHistoryIds.add(id);

      const liveGridJournal = createLiveGridJournalIndex(
        allStoredJournal,
        settingsState.activeAccountId ?? undefined,
      );
      const filteredHistory = historyPositions.filter((p: RawSyncPosition) => {
        const uniqueId = String(p.positionId || `HIST-${p.symbol}-${p.ctime}`);
        if (existingHistoryIds.has(uniqueId)) return false;
        const journalled = liveGridJournal.matches({
          symbol: p.symbol,
          side: directionOf(p.side || ""),
          openedAt: parseTimestamp(p.ctime),
          closedAt: parseTimestamp(p.mtime || p.ctime),
        });
        if (journalled) return false;
        // Track ID to deduplicate within the API response itself
        existingHistoryIds.add(uniqueId);
        return true;
      });

      const totalItems = filteredHistory.length;
      let processedItems = 0;
      uiState.setSyncProgress({
        total: totalItems,
        current: 0,
        step: "Processing History",
      });

      // Batch size for parallel kline requests - INCREASED FOR OPTIMIZATION
      const BATCH_SIZE = 50;

      for (let i = 0; i < filteredHistory.length; i += BATCH_SIZE) {
        const batch = filteredHistory.slice(i, i + BATCH_SIZE);

        // 1. Pre-fetch klines for the entire batch
        uiState.setSyncProgress({
            total: totalItems,
            current: processedItems,
            step: `Fetching Data ${processedItems + 1}-${Math.min(processedItems + BATCH_SIZE, totalItems)}`,
        });

        const klineCache = await fetchBatchedKlines(batch);

        const batchPromises = batch.map(async (p: RawSyncPosition) => {
          const uniqueId = String(
            p.positionId || `HIST-${p.symbol}-${p.ctime}`,
          );
          const realizedPnl = new Decimal(
            p.realizedPNL || p.realizedPnl || p.pnl || 0,
          );
          const funding = new Decimal(p.funding || 0);
          const fee = new Decimal(p.fee || 0);
          const entryPrice = new Decimal(p.entryPrice || 0);
          const closePrice = new Decimal(p.closePrice || 0);
          const qty = new Decimal(p.maxQty || p.qty || p.amount || 0);
          const netPnl = realizedPnl.plus(funding).minus(fee.abs());
          const posTime = parseTimestamp(p.ctime);
          let closeTime = parseTimestamp(p.mtime || p.ctime);
          if (closeTime <= 0) closeTime = Date.now();

          // Find SL
          let stopLoss = new Decimal(p.stopLossPrice || p.sl || 0);
          if (stopLoss.isZero()) {
            const candidates = symbolSlMap[p.symbol];
            if (candidates && posTime > 0) {
              const tolerance = 5000;
              for (let j = candidates.length - 1; j >= 0; j--) {
                if (
                  Math.abs(candidates[j].ctime - posTime) <
                  60000 * 60 * 24 * 60
                ) {
                  // 60 day window
                  if (candidates[j].ctime <= posTime + tolerance) {
                    stopLoss = candidates[j].slPrice;
                    break;
                  }
                }
              }
            }
          }

          // MAE/MFE & ATR
          let mae, mfe, efficiency, atrValue, syncedTimeframe;
          try {
            if (posTime > 0 && closeTime > posTime) {
              const interval = calculateInterval(posTime, closeTime);

              // Use cached klines
              const klines = klineCache.getKlines(p.symbol, interval, posTime, closeTime);

              if (klines?.length > 0) {
                syncedTimeframe = interval;
                let maxHigh = new Decimal(0),
                  minLow = new Decimal(Infinity);
                klines.forEach((k: Kline) => {
                  if (k.high.gt(maxHigh)) maxHigh = k.high;
                  if (k.low.lt(minLow)) minLow = k.low;
                });
                const isShort =
                  (p.side || "").toLowerCase().includes("sell") ||
                  (p.side || "").toLowerCase().includes("short");

                if (minLow.isFinite() && maxHigh.gt(0)) {
                  if (isShort) {
                    mae = Decimal.max(0, maxHigh.minus(entryPrice));
                    mfe = Decimal.max(0, entryPrice.minus(minLow));
                  } else {
                    mae = Decimal.max(0, entryPrice.minus(minLow));
                    mfe = Decimal.max(0, maxHigh.minus(entryPrice));
                  }

                  // ATR calculation using the same klines
                  // Note: calculateATR expects Kline[] which matches
                  atrValue = calculator.calculateATR(klines, 14);

                  if (mfe.gt(0) && qty.gt(0)) {
                    efficiency = netPnl.div(mfe.times(qty));
                  } else if (qty.gt(0)) {
                    efficiency = netPnl.gt(0) ? new Decimal(1) : new Decimal(0);
                  }
                }
              }
            }
          } catch (err) {
            console.warn(`MAE/MFE failed for ${p.symbol}:`, err);
          }

          let riskAmount = new Decimal(0),
            totalRR = new Decimal(0);
          if (stopLoss.gt(0) && entryPrice.gt(0) && qty.gt(0)) {
            riskAmount = entryPrice.minus(stopLoss).abs().times(qty);
            if (riskAmount.gt(0)) totalRR = netPnl.div(riskAmount);
          }

          const rawPos = p as unknown as Record<string, unknown>;
          const rawEntryFee = rawPos.openFee ?? rawPos.entryFee;
          const rawExitFee = rawPos.closeFee ?? rawPos.exitFee;
          let entryFee = rawEntryFee !== undefined ? new Decimal(rawEntryFee as string | number).abs() : undefined;
          let exitFee = rawExitFee !== undefined ? new Decimal(rawExitFee as string | number).abs() : undefined;
          if (!entryFee && !exitFee && fee.abs().gt(0)) {
            const entryNotional = entryPrice.times(qty);
            const exitNotional = closePrice.times(qty);
            const totalNotional = entryNotional.plus(exitNotional);
            if (totalNotional.gt(0)) {
              entryFee = fee.abs().times(entryNotional).div(totalNotional);
              exitFee = fee.abs().minus(entryFee);
            } else {
              entryFee = fee.abs().div(2);
              exitFee = fee.abs().minus(entryFee);
            }
          }

          addedCount++;

          return {
            id: generateId(),
            tradeId: uniqueId,
            date: new Date(closeTime).toISOString(),
            entryDate:
              posTime > 0 ? new Date(posTime).toISOString() : undefined,
            symbol: p.symbol,
            tradeType: (p.side || "").toLowerCase().includes("sell")
              ? "short"
              : "long",
            status: netPnl.gt(0) ? "Won" : "Lost",
            leverage: new Decimal(p.leverage || 0),
            entryPrice,
            exitPrice: closePrice,
            stopLossPrice: stopLoss,
            mae,
            mfe,
            efficiency,
            totalRR,
            totalNetProfit: netPnl,
            riskAmount,
            totalFees: fee.abs().plus(funding.abs()),
            entryFee,
            exitFee,
            entryFeeType: "taker" as const,
            exitFeeType: "taker" as const,
            notes: `Synced Position. Funding: ${funding.toFixed(4)}`,
            isManual: false,
            positionSize: qty,
            accountSize: new Decimal(0),
            riskPercentage: new Decimal(0),
            fees: new Decimal(0),
            maxPotentialProfit: new Decimal(0),
            targets: [],
            calculatedTpDetails: [],
            tags: [],
            fundingFee: funding,
            atrValue,
            timeframe: syncedTimeframe,
            exitDate: new Date(closeTime).toISOString(),
          };
        });

        const batchResults = await Promise.all(batchPromises);
        const validResults = batchResults.filter(Boolean);

        // Add trades to journal immediately (streaming/incremental update)
        if (validResults.length > 0) {
        if (!accountEpoch.isCurrent(session)) return;

          const currentJournalState = journalState.entries;
          const keptJournal = currentJournalState.filter(
            (j) =>
              !(
                belongsToSyncedAccount(j) &&
                j.isManual === false &&
                j.status === "Open"
              ),
          );
          const stamped = validResults.map((entry) => ({
            ...entry,
            accountId: syncAccountId,
          }));
          const updatedJournal = [...keptJournal, ...stamped];
          updatedJournal.sort(
            (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime(),
          );

          journalState.set(updatedJournal);
        }

        newEntries.push(...validResults);

        // Anti-Rate-Limit delay between batches
        if (i + BATCH_SIZE < filteredHistory.length) {
          await new Promise((r) => setTimeout(r, 600));
        }

        processedItems += batch.length;
      }

      // Persist pending (open) positions after all history batches are done.
      // The history batch loop filters out stale synced open positions
      // (isManual === false && status === "Open") before each save, so
      // freshly-fetched pending entries must be re-added here.
      if (pendingEntries.length > 0) {
          if (!accountEpoch.isCurrent(session)) return;

        const pendingIds = new Set(pendingEntries.map(e => e.id));
        const currentJournalState = journalState.entries;
        const keptJournal = currentJournalState.filter(
          (j) =>
            !pendingIds.has(j.id) &&
            !(
              belongsToSyncedAccount(j) &&
              j.isManual === false &&
              j.status === "Open"
            ),
        );
        const stampedPending = pendingEntries.map((entry) => ({
          ...entry,
          accountId: syncAccountId,
        }));
        const updatedJournal = [...keptJournal, ...stampedPending];
        updatedJournal.sort(
          (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime(),
        );

        journalState.set(updatedJournal);
      }

      // Flush any pending debounced journal state immediately to localStorage
      await journalState.flush();

      // BUG-0499 — the daily-loss gate treats a journal holding synced trades
      // as unmeasurable until a same-day history sync proves it caught up.
      // Any successful run proves exactly that, even with no new rows — and
      // deliberately even a partial one: `isPartialSync` can only come from
      // the pending/orders endpoints, which feed open positions and SL
      // enrichment but never realised amounts or close days. History itself
      // is the critical endpoint and throws above when it fails, so reaching
      // here means the realised figures landed complete. Gating the stamp on
      // `!isPartialSync` would refuse traders with a rate-limited pending
      // endpoint despite complete history — a refusal with no safety
      // benefit, i.e. the wrong direction.
      riskState.recordHistorySync();

      // Final feedback - trades already added incrementally
      if (addedCount > 0 || refreshedCount > 0) {
        trackCustomEvent("Sync", "BitunixHistory", "Success", addedCount);
        if (isPartialSync) uiState.showError(get(_)("apiErrors.syncIncomplete"));
        else uiState.showFeedback("save", 2000);
      } else {
        trackCustomEvent("Sync", "BitunixHistory", "NoNewData");
        uiState.showError(
          isPartialSync
            ? get(_)("apiErrors.syncIncomplete")
            : get(_)("apiErrors.syncNoNewData"),
        );
      }
    } catch (e) {
      console.error("Sync error:", e);
      trackCustomEvent("Sync", "BitunixHistory", "Error");
      const message = e instanceof Error ? e.message : String(e);
      // Runtime-checked dynamic key: message.startsWith guarantees this is a
      // valid apiErrors.* key, which the TranslationKey union can't express.
      const errMsg = message.startsWith("apiErrors.")
        ? get(_)(message as TranslationKey)
        : message;
      uiState.showError(get(_)("apiErrors.syncFailed", { values: { error: errMsg } }));
    } finally {
      syncService._syncLock = false; // Release lock
      uiState.update((s) => ({
        ...s,
        isPriceFetching: false,
        isSyncing: false,
      }));
      uiState.setSyncProgress(null);
    }
  },
};
