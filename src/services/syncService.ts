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
import {
  createLiveGridJournalIndex,
  liveGridHeldSides,
  liveGridMayBook,
  type ClosedVenuePosition,
} from "./alertEngine/liveGrid";
import { gridsOwingFills } from "./alertEngine/liveGridFillHold";
import { riskState } from "../stores/riskLimits.svelte";
import { uiState } from "../stores/ui.svelte";
import { settingsState } from "../stores/settings.svelte";
import { activeAccountFor, keysForActiveAccount } from "../stores/settings/accounts";
import { accountEpoch } from "./accountEpoch.svelte";
import { apiService } from "./apiService";
import type { JournalEntry } from "../stores/types";
import { markOf } from "../lib/journalEntry";
import { UNKNOWN_DIRECTION, directionOfSide, type TradeDirection } from "../lib/tradeDirection";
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
  type SyncOrderSource,
} from "../utils/exchange/venueQueries";
import { ORDERS_PAGE_SIZE, readOrderHistory } from "./syncOrderHistory";
import { entryStopOutcomeOf, type EntryOrder } from "./syncEntryStop";
import {
  currentStopField,
  endedStopOf,
  readRestingStops,
  restingStopOf,
  type TpSlStopRow,
} from "./syncCurrentStop";
import { backfillStops } from "./syncStopBackfill";
import type { Kline } from "./technicalsTypes";
import {
  awaitsResult,
  closeOpenEntry,
  replacedStop,
  riskFigures,
  closedElsewhere,
  entryOf,
  fundingCost,
  holdsFiguresOf,
  isUnreadable,
  storedFunding,
  venueAmount,
  venueResult,
  withoutResult,
  isSyncedEntry,
  namesCloseTime,
  gridBookedResult,
  hasGridRowsBeside,
  isGridRow,
  openFallbackId,
  settledWithoutId,
  openPositionNote,
  priceOf,
  readClosedPositions,
  refreshOpenEntry,
  settledByHand,
  stillAsked,
} from "./syncOpenPositions";

// Raw Bitunix position payload as returned by /api/sync/positions-history and
// /api/sync/positions-pending, before it is normalized into a JournalEntry.
interface RawSyncPosition {
  positionId?: string;
  symbol: string;
  side?: string;
  positionMode?: string;
  ctime?: number;
  mtime?: number;
  avgOpenPrice?: string | number;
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
    // The account whose keys are read, which is what the entries and the sync
    // mark belong to; the stored id may name an account of the other venue.
    const syncAccountId =
      activeAccountFor(settings.accounts, settings.activeAccountId, "bitunix")?.id ?? settings.activeAccountId;
    const syncProvider = settings.apiProvider;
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
       * One signed page of an order list. Bitunix derives the next page's
       * `endTime` from the page it just returned, so only the caller holding
       * that response can sign the next request.
       */
      const readOrderPage = async (source: SyncOrderSource, endTime: number | undefined) => {
        const query = { limit: ORDERS_PAGE_SIZE, ...(endTime === undefined ? {} : { endTime }) };
        const response = await exchangeSignedFetch({
          cachyPath: "/api/sync/orders",
          keys: signingKeys,
          fetchFn: appFetch,
          payload: { source, ...query },
          queryParams: buildSyncOrdersQueryParams(query),
        });
        if (!response.ok) throw new Error("apiErrors.fetchFailed");
        return (await response.json()) as { data?: EntryOrder[]; nextEndTime?: number | null };
      };

      /** One closed position by its id; `undefined` when the venue lists none, throws when it cannot be read. */
      const readClosedPosition = async (
        positionId: string,
        signal: AbortSignal,
      ): Promise<RawSyncPosition | undefined> => {
        const payload = { positionId, limit: 1 };
        const response = await exchangeSignedFetch({
          cachyPath: "/api/sync/positions-history",
          keys: signingKeys,
          fetchFn: appFetch,
          payload,
          queryParams: buildPositionsHistoryQueryParams(payload),
          signal,
          beforeAttempt: () => {
            if (!accountEpoch.isCurrent(session)) throw new Error("The account changed during the sync");
          },
        });
        if (!response.ok) throw new Error("non-OK response");
        const { data } = (await response.json()) as { data?: unknown };
        if (!Array.isArray(data)) throw new Error("answer without a list");
        return (data as RawSyncPosition[]).find((p) => String(p.positionId) === positionId);
      };

      // FEAT-0370 — the endpoints are independent, so dispatch them
      // concurrently and settle them as one batch: total sync time drops
      // from the sum of turnarounds to roughly the slowest single one.
      const ordersPromise = readOrderHistory(readOrderPage);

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
      const unassignedStops = new Set<string>();
      const notedStops = new Set<string>();
      const unsizedPositions = new Set<string>();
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
      // BUG-1047: a failed read is not "no open positions". Nothing may be
      // taken for closed on it.
      const openPositionsRead = Array.isArray(pendingResult?.data);
      if (!openPositionsRead) isPartialSync = true;
      const pendingPositions = (openPositionsRead ? pendingResult?.data : []) as RawSyncPosition[];

      // 3. Orders (non-critical) — the walk ran alongside the batch above.
      const { incomplete: incompleteLists, lists: orderLists } = await ordersPromise;

      // BUG-1045: the stops resting now, asked for only when a position is open.
      const restingStops = pendingPositions.length > 0 ? await readRestingStops(signingKeys, appFetch) : [];
      const restingStopFor = (p: RawSyncPosition) => {
        // Reported only where an entry is written that needed the list.
        if (restingStops === null) isPartialSync = true;
        return currentStopField(
          restingStopOf(restingStops, {
            positionId: String(p.positionId ?? ""),
            symbol: p.symbol,
            size: priceOf(p.qty, p.size),
          }),
        );
      };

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
      // Ensure IndexedDB journal hydration is complete before deduplicating or
      // replacing synced entries (ADR-0036 / H2).
      await journalState.ready;
      const hydration = (journalState as { hydrationState?: string }).hydrationState;
      if (hydration === "loading" || hydration === "unreadable" || hydration === "error") {
        return;
      }

      // FEAT-0879 review #8: a live grid journals its own position fill by
      // fill, fees included. Imported again as one position, its loss would
      // count twice against the day's limit, so the sync leaves it alone. A
      // paper row never counts, so it must not hide a real position.
      const allStoredJournal = journalState.allStoredEntries();
      const gridPositionIds = new Set(
        allStoredJournal
          .filter((j) => j.isPaper !== true)
          .map((j) => j.venuePositionId)
          .filter((id): id is string => typeof id === "string" && id !== ""),
      );

      // Review 2, N3: a grid's first fill can be journalled before the venue
      // names its position, so no entry carries the id yet; the side a
      // running live grid holds is its own all the same.
      let liveHeld = new Set<string>();
      // BUG-1055: a grid can also write a closed position's rows after this
      // sync. Grids that cannot be read may book any of them.
      let gridMayBook: (position: ClosedVenuePosition) => boolean = () => true;
      try {
        const grids = readGrids();
        const states = readGridStates();
        const owing = gridsOwingFills(grids);
        liveHeld = liveGridHeldSides(grids, states, syncAccountId);
        gridMayBook = (position) => liveGridMayBook(grids, states, owing, syncAccountId, position);
      } catch (e) {
        console.warn("[Sync] Live grids could not be read; their positions are left alone", e);
        liveHeld = new Set(["*"]);
      }
      // A position whose side cannot be read may be the grid's on either side.
      const heldByLiveGrid = (symbol: string, side: TradeDirection | undefined): boolean => {
        if (liveHeld.has("*")) return true;
        const sides = side === undefined ? ["long", "short"] : [side];
        return sides.some((s) => liveHeld.has(`${String(symbol).trim().toUpperCase()}:${s}`));
      };

      // Process Pending (Open) Positions
      const refreshes: Array<{ known: JournalEntry; position: RawSyncPosition }> = [];
      const stillOpenIds = new Set<string>();
      const synced = allStoredJournal.filter((j) => isSyncedEntry(j, syncAccountId, syncProvider));
      // BUG-1048: read from the venue, else known from while it was open, never
      // guessed: an entry settled without this id can be a hedge's other position.
      const directionOf = (p: RawSyncPosition): TradeDirection | undefined => {
        const own = (j: JournalEntry) =>
          !p.positionId || awaitsResult(j) || String(j.tradeId) === String(p.positionId);
        return directionOfSide(p.side) ?? directionOfSide(entryOf(synced.filter(own), p)?.tradeType);
      };
      for (const p of pendingPositions) {
        const uniqueId = String(p.positionId || openFallbackId(p));
        stillOpenIds.add(uniqueId);
        if (gridPositionIds.has(uniqueId)) continue;
        const side = directionOf(p);
        const held = heldByLiveGrid(p.symbol, side);
        // The grid's own position needs no figures here. Without a side it may
        // be another one, so leaving it out is reported.
        if (held && side !== undefined) continue;
        if ([p.funding, p.avgOpenPrice, p.entryPrice].some(isUnreadable) || side === undefined) {
          console.warn(`[Sync] Side, entry price or funding of the open ${p.symbol} position could not be read`);
          isPartialSync = true;
        }
        if (held) continue;

        const existingEntry = entryOf(synced, p);
        if (existingEntry) {
          // Written further down, on the entry as it is stored by then, so the
          // trader's own fields (notes, tags, screenshot) are kept.
          refreshes.push({ known: existingEntry, position: p });
          refreshedCount++;
          continue;
        }

        const funding = venueAmount(p.funding);

        const pendingEntry: JournalEntry = {
          id: generateId(),
          tradeId: uniqueId,
          date: new Date(parseTimestamp(p.ctime)).toISOString(),
          symbol: p.symbol,
          tradeType: side ?? UNKNOWN_DIRECTION,
          status: "Open",
          leverage: new Decimal(p.leverage || 0),
          entryPrice: priceOf(p.avgOpenPrice, p.entryPrice),
          exitPrice: new Decimal(0), // Open
          stopLossPrice: new Decimal(0), // Pending
          ...restingStopFor(p),
          totalNetProfit: new Decimal(p.unrealizedPNL || 0), // Unrealized
          totalFees: new Decimal(0), // Fees usually not final for open pos
          notes: openPositionNote(funding?.toFixed(4) ?? "—"),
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
          fundingFee: storedFunding(p),
          resultIsNet: true,
        };
        newEntries.push(pendingEntry);
        addedCount++;
      }

      // --- Process History (Optimized Parallel Batching) ---
      const existingHistoryIds = journalState.allStoredTradeIds();
      // BUG-1054: a grid's row names a position without holding its result for
      // certain. Those are compared below. An entry's own id hides a record, but
      // not a paper row's; a row that names a position without being a grid's
      // hides it again further down.
      // Rows of every account: one exchange account can be set up twice in the
      // app, and the daily loss counts them all.
      const gridRows = allStoredJournal.filter(isGridRow);
      const namedByGrid = new Set(gridRows.flatMap((j) => (j.venuePositionId ? [j.venuePositionId] : [])));
      const ownIds = new Set(
        allStoredJournal.filter((j) => j.isPaper !== true).flatMap((j) => [String(j.tradeId), String(j.id)]),
      );
      for (const id of existingHistoryIds) if (!ownIds.has(id)) existingHistoryIds.delete(id);

      // BUG-1047: entries of positions the venue no longer lists as open wait
      // for their result, so their ids must not hide it. One whose result a
      // live grid booked itself goes.
      const awaiting = synced.filter(awaitsResult);
      const noLongerOpen = openPositionsRead
        ? awaiting.filter(
            (j) => !stillOpenIds.has(String(j.tradeId)) && !refreshes.some(({ known }) => known === j),
          )
        : [];
      const bookedByGrid: JournalEntry[] = [];
      const bookedIds = new Set(
        allStoredJournal
          .filter((j) => !awaitsResult(j) && j.isPaper !== true)
          .map((j) => String(j.tradeId)),
      );
      const unresolved: JournalEntry[] = [];
      const duplicates: JournalEntry[] = [];
      for (const j of noLongerOpen) {
        if (bookedIds.has(String(j.tradeId))) duplicates.push(j);
        else {
          unresolved.push(j);
          existingHistoryIds.delete(String(j.tradeId));
        }
      }
      const take = (open: JournalEntry): void => {
        unresolved.splice(unresolved.indexOf(open), 1);
      };

      // Also exclude positions already tracked as pending to avoid duplicates
      // when the same positionId appears in both pending and history responses
      for (const id of stillOpenIds) existingHistoryIds.add(id);
      for (const id of gridPositionIds) if (!namedByGrid.has(id)) existingHistoryIds.add(id);

      const anyGridRows = createLiveGridJournalIndex(
        allStoredJournal,
        settingsState.activeAccountId ?? undefined,
      );
      // Waiting entries whose position the venue lists as closed, without a result or a close time.
      const closedUnnamed = new Map<JournalEntry, RawSyncPosition>();
      // Closed positions whose result a grid's rows do not hold, or not yet:
      // booked they could count twice, dropped their loss would vanish.
      const besideOtherResult = new Set<RawSyncPosition>();
      const isUnbooked = (p: RawSyncPosition): boolean => {
        const side = directionOf(p);
        // An entry only goes for a result the grid has booked and the venue confirms.
        const result = venueResult(p);
        let held = entryOf(unresolved, p);
        const named = namedByGrid.has(String(p.positionId));
        const lifetime = {
          symbol: p.symbol,
          openedAt: parseTimestamp(p.ctime),
          closedAt: parseTimestamp(p.mtime || p.ctime),
        };
        // Without a side only the id tells: the rows may be the other side's. A
        // record without an id cannot name the grid's position, whose rows may carry one.
        const besideGrid =
          named ||
          (side !== undefined && anyGridRows.matches({ ...lifetime, side })) ||
          (!p.positionId && hasGridRowsBeside(gridRows, { ...p, side }, syncAccountId));
        const inGrid =
          result !== null &&
          (held !== undefined || besideGrid) &&
          gridBookedResult(
            gridRows,
            {
              ...p,
              side,
              realizedPnl: result,
              costs: (venueAmount(p.fee) ?? new Decimal(0)).abs().plus(fundingCost(p).abs()),
            },
            syncAccountId,
          );
        while (inGrid && held !== undefined) {
          take(held);
          bookedByGrid.push(held);
          held = entryOf(unresolved, p);
        }
        const uniqueId = String(p.positionId || `HIST-${p.symbol}-${p.ctime}`);
        if (existingHistoryIds.has(uniqueId)) return false;
        // The entry of a position without an id goes by the id it was written with.
        if (!p.positionId && existingHistoryIds.has(openFallbackId(p))) return false;
        // Closed beside grid rows that do not hold this result, or before a grid
        // wrote them: kept without one. Only the venue's own side rules a grid out.
        if (!inGrid && (besideGrid || gridMayBook({ ...lifetime, side: directionOfSide(p.side) }))) {
          besideOtherResult.add(p);
        }
        // Listed as open, not known to be closed, without a close day, a side or a
        // result: an entry waits for this result, and importing it beside would count it twice.
        const open = entryOf(awaiting, p);
        const settles =
          result !== null && side !== undefined && namesCloseTime(p) && !besideOtherResult.has(p);
        if (open !== undefined && !settles) closedUnnamed.set(open, p);
        if (open !== undefined && (!unresolved.includes(open) || !settles)) return false;
        if (open === undefined && settledWithoutId(synced, p)) return false;
        // Left out only where the grid booked this result or an entry of the
        // position holds it; dropped otherwise, a loss would vanish.
        if (besideGrid && (inGrid || (!p.positionId && entryOf(synced, p) !== undefined))) return false;
        // Track ID to deduplicate within the API response itself
        existingHistoryIds.add(uniqueId);
        return true;
      };
      const filteredHistory: RawSyncPosition[] = historyPositions.filter(isUnbooked);

      // Each closed position with the open entry it settles.
      const settles = new Map<RawSyncPosition, JournalEntry>();
      const settle = (p: RawSyncPosition): void => {
        const open = entryOf(unresolved, p);
        if (open === undefined) return;
        settles.set(p, open);
        take(open);
        for (const other of unresolved.filter((j) => String(j.tradeId) === String(open.tradeId))) {
          take(other);
          duplicates.push(other);
        }
      };
      filteredHistory.forEach(settle);

      // The page holds the latest positions only; the rest are asked for by id.
      const byId = await readClosedPositions(
        // A grid that still has the position open has not booked its result yet.
        unresolved.filter(
          ({ tradeId }) =>
            !allStoredJournal.some((j) => j.status === "Open" && j.venuePositionId === String(tradeId)),
        ),
        readClosedPosition,
        {
          current: () => accountEpoch.isCurrent(session),
          progress: (current, total) =>
            uiState.setSyncProgress({ total, current, step: "Reading closed positions" }),
        },
      );
      if (!accountEpoch.isCurrent(session)) return;
      if (!byId.complete) isPartialSync = true;
      for (const closed of byId.closed.filter(isUnbooked)) {
        filteredHistory.push(closed);
        settle(closed);
      }
      const reportUnreadable = (p: RawSyncPosition): void => {
        const { openFee, entryFee, closeFee, exitFee } = p as unknown as Record<string, unknown>;
        const prices = [p.avgOpenPrice, p.entryPrice, p.closePrice];
        const figures = [p.fee, p.funding, ...prices, openFee ?? entryFee, closeFee ?? exitFee];
        if (!figures.some(isUnreadable) && directionOf(p) !== undefined) return;
        console.warn(`[Sync] Side, price or cost of ${p.symbol} could not be read; its entry stands without it`);
        isPartialSync = true;
      };
      // What the venue does name of the others, its costs and exit price, is kept once.
      for (const [open, closed] of closedUnnamed) {
        if (!unresolved.includes(open)) continue;
        if (holdsFiguresOf(open, closed)) {
          reportUnreadable(closed);
          continue;
        }
        filteredHistory.push(closed);
        settle(closed);
      }

      const totalItems = filteredHistory.length;
      let processedItems = 0;
      uiState.setSyncProgress({
        total: totalItems,
        current: 0,
        step: "Processing History",
      });

      // Batch size for parallel kline requests - INCREASED FOR OPTIMIZATION
      const BATCH_SIZE = 50;
      const settledBy = new Map<JournalEntry, JournalEntry>();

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
          const result = venueResult(p);
          const netPnl = result ?? new Decimal(0);
          const rawPos = p as unknown as Record<string, unknown>;
          const rawEntryFee = rawPos.openFee ?? rawPos.entryFee;
          const rawExitFee = rawPos.closeFee ?? rawPos.exitFee;
          reportUnreadable(p);
          // What the record does not name is not zero: the entry that waited may
          // know it. One from an older version holds its costs differently (BUG-1014).
          const waited = settles.get(p);
          const known = waited?.resultIsNet === true ? waited : undefined;
          const fee = venueAmount(p.fee) ?? new Decimal(known?.totalFees ?? 0);
          const fundingFee =
            storedFunding(p) ?? (known?.fundingFee === undefined ? undefined : new Decimal(known.fundingFee));
          const side = directionOf(p);
          const entryPrice = priceOf(p.entryPrice, p.avgOpenPrice, waited?.entryPrice);
          const closePrice = venueAmount(p.closePrice) ?? new Decimal(waited?.exitPrice ?? 0);
          const qty = new Decimal(p.maxQty || p.qty || p.amount || 0);
          const posTime = parseTimestamp(p.ctime);
          let closeTime = parseTimestamp(p.mtime || p.ctime);
          if (closeTime <= 0) closeTime = Date.now();

          // BUG-1045: only the entry order's stop counts for R; unknown without it.
          const outcome = entryStopOutcomeOf(
            orderLists.trade.orders,
            { positionId: p.positionId, symbol: p.symbol, side, openedAt: posTime, entryPrice },
            orderLists.trade.completeFrom,
          );
          if (outcome.unassigned) unassignedStops.add(p.symbol);
          const stopLoss = outcome.stop ?? new Decimal(0);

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
                if (minLow.isFinite() && maxHigh.gt(0)) {
                  // ATR calculation using the same klines
                  // Note: calculateATR expects Kline[] which matches
                  atrValue = calculator.calculateATR(klines, 14);
                }
                if (minLow.isFinite() && maxHigh.gt(0) && entryPrice !== undefined && side !== undefined) {
                  if (side === "short") {
                    mae = Decimal.max(0, maxHigh.minus(entryPrice));
                    mfe = Decimal.max(0, entryPrice.minus(minLow));
                  } else {
                    mae = Decimal.max(0, entryPrice.minus(minLow));
                    mfe = Decimal.max(0, maxHigh.minus(entryPrice));
                  }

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

          const { riskAmount, totalRR } = riskFigures(stopLoss, entryPrice, qty, netPnl);
          if (stopLoss.gt(0) && !qty.gt(0)) unsizedPositions.add(p.symbol);

          let entryFee = venueAmount(rawEntryFee)?.abs();
          let exitFee = venueAmount(rawExitFee)?.abs();
          if (!entryFee && !exitFee && fee.abs().gt(0)) {
            const entryNotional = (entryPrice ?? new Decimal(0)).times(qty);
            const exitNotional = closePrice.times(qty);
            const totalNotional = entryNotional.plus(exitNotional);
            if (entryNotional.gt(0) && exitNotional.gt(0)) {
              entryFee = fee.abs().times(entryNotional).div(totalNotional);
              exitFee = fee.abs().minus(entryFee);
            } else {
              entryFee = fee.abs().div(2);
              exitFee = fee.abs().minus(entryFee);
            }
          }

          const closedEntry: JournalEntry = {
            id: generateId(),
            tradeId: uniqueId,
            date: new Date(closeTime).toISOString(),
            entryDate:
              posTime > 0 ? new Date(posTime).toISOString() : undefined,
            symbol: p.symbol,
            tradeType: side ?? UNKNOWN_DIRECTION,
            status: netPnl.gt(0) ? "Won" : "Lost",
            leverage: new Decimal(p.leverage || 0),
            entryPrice,
            exitPrice: closePrice,
            stopLossPrice: stopLoss,
            ...currentStopField(
              endedStopOf(orderLists.tpsl.orders as TpSlStopRow[], orderLists.tpsl.completeFrom, {
                positionId: String(p.positionId ?? ""),
                symbol: p.symbol,
                size: priceOf(qty),
                openedAt: posTime,
              }),
            ),
            mae,
            mfe,
            efficiency,
            totalRR,
            totalNetProfit: netPnl,
            riskAmount,
            totalFees: fee.abs(),
            entryFee,
            exitFee,
            entryFeeType: "taker" as const,
            exitFeeType: "taker" as const,
            notes: `Synced Position. Funding: ${fundingFee ? new Decimal(0).minus(fundingFee).toFixed(4) : "—"}`,
            isManual: false,
            positionSize: qty,
            accountSize: new Decimal(0),
            riskPercentage: new Decimal(0),
            fees: new Decimal(0),
            maxPotentialProfit: new Decimal(0),
            targets: [],
            calculatedTpDetails: [],
            tags: [],
            fundingFee,
            resultIsNet: true,
            atrValue,
            timeframe: syncedTimeframe,
            exitDate: new Date(closeTime).toISOString(),
          };
          // BUG-1048: nor is one booked whose side cannot be read; the trader settles it.
          // BUG-1054: nor one without a close time, whose loss would go to the day it opened.
          const waits =
            result === null || side === undefined || besideOtherResult.has(p) || !namesCloseTime(p);
          const entry = waits ? withoutResult(closedEntry, p, waited) : closedEntry;
          if (waited !== undefined) settledBy.set(entry, waited);
          if (waited === undefined || !waits) addedCount++;
          return entry;
        });

        const batchResults = await Promise.all(batchPromises);
        const validResults = batchResults.filter(Boolean);

        // Accumulate valid results and commit once after batches to avoid
        // repeated full-journal replaceAll + WAL oversize on large histories.
        newEntries.push(...validResults);

        // Anti-Rate-Limit delay between batches
        if (i + BATCH_SIZE < filteredHistory.length) {
          await new Promise((r) => setTimeout(r, 600));
        }

        processedItems += batch.length;
      }

      // BUG-1045: stops a list could not give at import are added once it can.
      const backfillable = synced.filter((j) => backfillStops(j, orderLists) !== undefined);

      let journalSetOk = true;
      if (
        backfillable.length > 0 ||
        newEntries.length > 0 ||
        refreshes.length > 0 ||
        unresolved.length > 0 ||
        bookedByGrid.length > 0 ||
        duplicates.length > 0
      ) {
        if (!accountEpoch.isCurrent(session)) return;

        // The reads above took a while: what the trader changed meanwhile counts.
        const storedNow = new Map(journalState.allStoredEntries().map((j) => [String(j.id), j]));
        const stampedNew = newEntries.flatMap((entry) => {
          const before = settledBy.get(entry);
          const open = before && storedNow.get(String(before.id));
          // The result the trader entered in between stands.
          if (before && open && settledByHand(before, open)) return [];
          const settled = open
            ? closeOpenEntry(open, entry, (stop) => get(_)("journal.stopBeforeClose", { values: { stop } }))
            : entry;
          if (open && replacedStop(open, entry)) notedStops.add(entry.symbol);
          return [{ ...settled, accountId: syncAccountId }];
        });
        const marked = unresolved.flatMap((before) => {
          const open = storedNow.get(String(before.id));
          if (open === undefined || settledByHand(before, open)) return [];
          const unresolvedSince = markOf(open.unresolvedSince, Date.parse(open.date));
          if (unresolvedSince === open.unresolvedSince) return [];
          return [{ ...open, status: "Open" as const, exitDate: undefined, accountId: syncAccountId, unresolvedSince }];
        });
        const emptied = duplicates.flatMap((before) => {
          const open = storedNow.get(String(before.id));
          return open === undefined || settledByHand(before, open)
            ? []
            : [{ ...closedElsewhere(open), accountId: syncAccountId }];
        });
        const refreshed = refreshes.flatMap(({ known, position }) => {
          const entry = storedNow.get(String(known.id));
          // Deleted or settled in between: the next sync starts from that.
          if (entry === undefined || settledByHand(known, entry)) return [];
          return [{ ...refreshOpenEntry(entry, position), ...restingStopFor(position), accountId: syncAccountId }];
        });
        const written = new Set(
          [...stampedNew, ...refreshed, ...marked, ...emptied, ...bookedByGrid].map((j) => String(j.id)),
        );
        const backfilled = backfillable.flatMap((before) => {
          const entry = written.has(String(before.id)) ? undefined : storedNow.get(String(before.id));
          // Settled by hand in between: the next sync starts from that.
          const filled = entry && !settledByHand(before, entry) && backfillStops(entry, orderLists);
          return filled ? [{ ...filled, accountId: syncAccountId }] : [];
        });
        refreshedCount += backfilled.length;

        journalSetOk =
          journalState.applySyncDiff({
            upserts: [...stampedNew, ...refreshed, ...marked, ...emptied, ...backfilled],
            deleteIds: bookedByGrid.map((j) => j.id),
            sortByDateDesc: true,
          }) !== false;
      }

      // Flush any pending debounced journal state immediately
      const stored = (await journalState.flush()) !== false && journalSetOk;

      // BUG-0499 — the daily-loss gate treats a journal holding synced trades
      // as unmeasurable until a same-day history sync proves it caught up.
      if (stored && openPositionsRead) {
        riskState.recordHistorySync(syncAccountId ?? undefined);
      }

      // Final feedback - trades already added incrementally
      const foundNew = addedCount > 0 || refreshedCount > 0;
      if (foundNew) trackCustomEvent("Sync", "BitunixHistory", "Success", addedCount);
      else trackCustomEvent("Sync", "BitunixHistory", "NoNewData");

      // As stored now: what the trader settled in between is not missing.
      // One marked just now is named however long ago it closed. It carries its
      // own id where the entry it belonged to was deleted during the sync.
      const writtenIds = new Set(
        newEntries
          .filter((j) => j.unresolvedSince !== undefined)
          .flatMap((j) => {
            const before = settledBy.get(j);
            return before && (before.unresolvedSince === undefined || stillAsked(before)) ? [j, before] : [j];
          })
          .map((j) => String(j.id)),
      );
      const waitingIds = new Set(unresolved.map((j) => String(j.id)));
      const named = [
        ...new Set(
          journalState
            .allStoredEntries()
            .filter(
              (j) =>
                j.unresolvedSince !== undefined &&
                (writtenIds.has(String(j.id)) || (waitingIds.has(String(j.id)) && stillAsked(j))),
            )
            .map((j) => j.symbol),
        ),
      ];
      const stopHint = (
        symbols: Set<string>,
        key: "apiErrors.syncEntryStopUnknown" | "apiErrors.syncSizeUnknown" | "apiErrors.syncStopMovedToNotes" | "apiErrors.syncStopMovedUnsaved",
      ) => (symbols.size > 0 ? [get(_)(key, { values: { symbols: [...symbols].join(", ") } })] : []);
      const stopHints = [
        ...stopHint(unassignedStops, "apiErrors.syncEntryStopUnknown"),
        ...stopHint(unsizedPositions, "apiErrors.syncSizeUnknown"),
        ...stopHint(notedStops, stored ? "apiErrors.syncStopMovedToNotes" : "apiErrors.syncStopMovedUnsaved"),
      ];
      const problems = [
        ...(named.length > 0
          ? [get(_)("apiErrors.syncUnresolved", { values: { symbols: named.join(", ") } })]
          : []),
        ...(isPartialSync ? [get(_)("apiErrors.syncIncomplete")] : []),
        ...(incompleteLists.length > 0
          ? [
              get(_)("apiErrors.syncOrdersIncomplete", {
                values: { lists: incompleteLists.map((list) => get(_)(`apiErrors.syncOrderLists.${list}`)).join(", ") },
              }),
            ]
          : []),
        ...stopHints,
      ];
      // Nothing reached the device, so there is no mark to settle either.
      // The stop hints still hold for what is on screen, and no later sync repeats them.
      if (!stored) uiState.showError([get(_)("journal.saveError"), ...stopHints].join(" "));
      else if (problems.length > 0) uiState.showError(problems.join(" "));
      else if (foundNew) uiState.showFeedback("save", 2000);
      else uiState.showError(get(_)("apiErrors.syncNoNewData"));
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
