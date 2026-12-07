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

/**
 * FEAT-0879 — the live grid mounted on the app's stores (ADR-0031).
 *
 * Everything that decides lives in `liveGridWiring.ts` and below; this file
 * only says where each read comes from. The transport and the OMS are handed
 * in by the caller, which loads them lazily the way the rest of the grid
 * runtime's environment does.
 */

import { Decimal } from "decimal.js";
import { CONSTANTS, VENUE_DEFAULT_FEE_RATES } from "../lib/constants";
import { ruleSchema } from "../lib/rules/ruleSchema";
import { BitunixLeverageMarginModeSchema } from "../types/apiSchemas";
import type { NormalizedOrder } from "../types/exchange";
import type { JournalEntry } from "./types";
import { generateId, unwrapApiEnvelope, type ApiEnvelope } from "../utils/utils";
import {
  buildLeverageMarginModeQueryParams,
  buildPendingOrdersQueryParams,
  buildPositionsHistoryQueryParams,
  buildSyncQueryParams,
  buildTpslReadQueryParams,
} from "../utils/exchange/venueQueries";
import { logger } from "../services/logger";
import { toastService } from "../services/toastService.svelte";
import { get } from "svelte/store";
import { _ } from "../locales/i18n";
import { registerLiveGridAdmission, registerLiveGridHold } from "../services/orderGate";
import type { OMSOrder, OMSPosition } from "../services/omsTypes";
import { gridRuntime, type GridRuntimeEnvironment } from "../services/alertEngine/gridRuntime";
import { gridWatchedSymbols, notifyGridPrice } from "../services/alertEngine/gridBookBus";
import { readGridStates, readGrids } from "../services/alertEngine/gridStore";
import { fillMarksStore } from "../services/alertEngine/liveGridFillHold";
import { createLiveGridWiring, type LiveGridWiring } from "../services/alertEngine/liveGridWiring";
import type { StoredOpening } from "../services/alertEngine/liveGridEnvironment";
import { positionStopParams } from "../services/alertEngine/liveGridOps";
import { acquireLiveTabLock, type TabLocks } from "../services/alertEngine/liveGridTabLock";
import { accountState } from "./account.svelte";
import { confirmationPolicyStore } from "./confirmationPolicy.svelte";
import { journalState } from "./journal.svelte";
import { marketState } from "./market.svelte";
import { paperState } from "./paperTrading.svelte";
import { riskState } from "./riskLimits.svelte";
import { activeAccount } from "./settings/activeAccount";
import { settingsState } from "./settings.svelte";
import { tradeState } from "./trade.svelte";
import { accountEpoch } from "../services/accountEpoch.svelte";

/** Percentages, as the venue and the Settings state them, to the fraction the runtime multiplies by. */
const PERCENT = 100;

/**
 * The taker rate as a fraction: the venue's own when it has told one, else
 * the trader's Settings rate, else the venue's documented default. Taker is
 * the dearer leg, so an estimate built on it does not flatter a grid.
 */
export function liveFeeFraction(remotePercent: Decimal | undefined, settingsPercent: unknown): Decimal {
  if (remotePercent !== undefined && remotePercent.isFinite()) return remotePercent.div(PERCENT);
  try {
    const parsed = new Decimal(String(settingsPercent));
    if (parsed.isFinite()) return parsed.div(PERCENT);
  } catch {
    // Unparseable: the documented default below is the answer.
  }
  return new Decimal(VENUE_DEFAULT_FEE_RATES.bitunix.taker).div(PERCENT);
}

/** The leverage and margin mode in a `/api/leverage-margin-mode` answer, or `null` when it states neither. */
export function leverageMarginOf(json: unknown): { leverage: Decimal; marginMode: string } | null {
  if (json === null || typeof json !== "object") return null;
  const { data } = unwrapApiEnvelope<Record<string, unknown>>(json as ApiEnvelope<Record<string, unknown>>);
  const parsed = BitunixLeverageMarginModeSchema.safeParse(data);
  if (!parsed.success) return null;
  return { leverage: new Decimal(parsed.data.leverage), marginMode: parsed.data.marginMode };
}

/** The openings a previous session stored; anything unreadable reads as none. */
export function storedOpeningsOf(raw: string | null): Readonly<Record<string, unknown>> {
  if (raw === null) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/**
 * N7 — the row an opening wrote, closed once its slot has: its result is in
 * the close's row, so it closes at zero and leaves the open positions.
 * `null` when the row is gone or is not an open bot row.
 */
export function closedOpeningRow(entries: readonly JournalEntry[], id: string): JournalEntry | null {
  const row = entries.find((entry) => String(entry.id) === id);
  if (row === undefined || row.status !== "Open" || row.origin !== "bot") return null;
  return { ...row, status: "Closed", resultInCloseRow: true };
}

export function journalHasEntry(entries: readonly { id: number | string }[], id: string): boolean {
  return entries.some((entry) => String(entry.id) === id);
}

type TradeService = typeof import("../services/tradeService").tradeService;

export interface LiveGridMountDeps {
  base: GridRuntimeEnvironment;
  tradeService: TradeService;
  oms: {
    positions: () => readonly OMSPosition[];
    subscribe: (fn: (order: OMSOrder) => void) => () => void;
    updatePosition: (position: OMSPosition) => void;
    removePosition: (symbol: string, side: "long" | "short") => void;
  };
  /** The private stream's gaps (`onPrivateStreamGap`). */
  subscribeGaps: (fn: () => void) => () => void;
}

function storage(): Storage | null {
  return typeof localStorage === "undefined" ? null : localStorage;
}

/** Builds the live grid on the stores; call `teardown` on the result when the runtime goes down. */
export function mountLiveGrid(deps: LiveGridMountDeps): LiveGridWiring {
  const { tradeService } = deps;
  const locks =
    typeof navigator !== "undefined" ? (navigator as { locks?: TabLocks }).locks : undefined;

  const tabLock = acquireLiveTabLock(locks);
  const wiring = createLiveGridWiring({
    base: deps.base,
    limits: () => riskState.liveGridLimits(),
    paperEnabled: () => paperState.enabled,
    activeAccount: () => activeAccount(),
    accountSession: () => accountEpoch.seq,
    requires: (action) => confirmationPolicyStore.requires(action),
    tabLock,
    omsPositions: deps.oms.positions,
    subscribeOrders: deps.oms.subscribe,
    subscribeGaps: deps.subscribeGaps,
    // A book that just became current may show fills or orders a running
    // grid has not acted on yet.
    onBookCurrent: () => {
      void gridRuntime.reconcileAllGrids();
    },
    // R1: a live fill drives the runtime as a paper fill does.
    onOrderActivity: () => gridRuntime.notifyBookChanged(),
    watchedSymbols: () => gridWatchedSymbols(),
    lastPrice: (symbol) => {
      const price = marketState.data[symbol]?.lastPrice;
      return price instanceof Decimal && price.isFinite() && price.gt(0) ? price : null;
    },
    onPrice: (symbol, price) => notifyGridPrice(symbol, price),
    readPendingPage: async (skip) => {
      const response = await tradeService.signedRequest<{ orders?: NormalizedOrder[] }>(
        "/api/orders",
        { type: "pending", skip },
        undefined,
        buildPendingOrdersQueryParams("bitunix", { skip }),
      );
      // An answer without an order list is not an empty book.
      if (!Array.isArray(response?.orders)) throw new Error("pending-orders-unreadable");
      return response.orders;
    },
    // A venue that cannot find the order throws here: the order is never read
    // as gone. The book stays owed and names it for the trader to settle
    // (BUG-0883).
    readOrderDetail: (orderId) => tradeService.getOrderDetail(orderId),
    readPositions: () => tradeService.readVenuePositions(),
    readPositionTpSl: (symbol, positionId) => {
      const params = { symbol, positionId };
      return tradeService.signedRequest<unknown>(
        "/api/tpsl",
        { exchange: "bitunix", action: "pending", params },
        undefined,
        buildTpslReadQueryParams(params),
      );
    },
    readTrades: (filter) => {
      // The venue's page size: a position's history is walked back page by page.
      const payload = { ...filter, limit: 100 };
      return tradeService.signedRequest<unknown>("/api/sync", payload, undefined, buildSyncQueryParams(payload));
    },
    readPositionHistory: (positionId) => {
      const payload = { positionId, limit: 1 };
      return tradeService.signedRequest<unknown>(
        "/api/sync/positions-history",
        payload,
        undefined,
        buildPositionsHistoryQueryParams(payload),
      );
    },
    onExternalExit: (gridId) => {
      void gridRuntime.stopGrid(gridId, "stop_out").then(
        (result) => {
          // Not landing is retried by the environment, which opens nothing meanwhile.
          if (!result.ok) logger.warn("alerts", `[LiveGrid] Stop after the venue's exit refused: ${result.reason}`);
        },
        (e: unknown) => logger.error("alerts", "[LiveGrid] Stop after the venue's exit failed", e),
      );
    },
    onPositionReduced: (gridId) => {
      void gridRuntime.haltGrid(gridId, "position_mismatch").then(
        (result) => {
          if (!result.ok) logger.warn("alerts", `[LiveGrid] Halt after the venue's reduction refused: ${result.reason}`);
        },
        (e: unknown) => logger.error("alerts", "[LiveGrid] Halt after the venue's reduction failed", e),
      );
      toastService.error(get(_)("botsList.grid.refusal.positionMismatch"));
    },
    updateOmsPosition: deps.oms.updatePosition,
    removeOmsPosition: deps.oms.removePosition,
    readLeverageMarginMode: async (symbol) =>
      leverageMarginOf(
        await tradeService.signedRequest<unknown>(
          "/api/leverage-margin-mode",
          { symbol },
          undefined,
          buildLeverageMarginModeQueryParams({ symbol }),
        ),
      ),
    positionMode: () => accountState.positionMode,
    cancelOrder: (symbol, orderId, botId) => tradeService.cancelOrder(symbol, orderId, botId),
    placePositionStop: (stop) => tradeService.placePositionTpSl(positionStopParams(stop)),
    grids: () => readGrids(),
    records: () => readGridStates(),
    rangeStops: (gridId) => gridRuntime.runRangeStops(gridId),
    journal: {
      addEntry: (entry) => journalState.addEntry(entry),
      has: (id) => journalHasEntry(journalState.entries, id),
      persist: () => journalState.persistNow(),
      complete: (id) => {
        const closed = closedOpeningRow(journalState.entries, id);
        if (closed !== null) journalState.updateEntry(closed);
      },
    },
    fillMarks: {
      read: () => {
        const device = storage();
        return device ? fillMarksStore(device).read() : {};
      },
      write: (all) => {
        try {
          const device = storage();
          if (device) fillMarksStore(device).write(all);
        } catch (e) {
          logger.error("alerts", "[LiveGrid] The booked fills could not be stored", e);
        }
      },
    },
    clientCycles: {
      read: () => storedOpeningsOf(storage()?.getItem(CONSTANTS.LOCAL_STORAGE_LIVE_GRID_CLIENT_CYCLES_KEY) ?? null),
      write: (all) => {
        try {
          storage()?.setItem(CONSTANTS.LOCAL_STORAGE_LIVE_GRID_CLIENT_CYCLES_KEY, JSON.stringify(all));
        } catch (e) {
          logger.error("alerts", "[LiveGrid] The order id cycles could not be stored", e);
        }
      },
    },
    openings: {
      read: () => storedOpeningsOf(storage()?.getItem(CONSTANTS.LOCAL_STORAGE_LIVE_GRID_OPENINGS_KEY) ?? null),
      write: (all: Record<string, StoredOpening>) => {
        try {
          storage()?.setItem(CONSTANTS.LOCAL_STORAGE_LIVE_GRID_OPENINGS_KEY, JSON.stringify(all));
        } catch (e) {
          logger.error("alerts", "[LiveGrid] The open slots could not be stored", e);
        }
      },
    },
    accountSize: () => accountState.readUsdtBalance("live")?.total ?? new Decimal(0),
    // Unmeasured is not empty, but it is not money to open with either.
    liveBalance: () => accountState.readUsdtBalance("live")?.available ?? null,
    liveFeeRate: () =>
      liveFeeFraction(
        tradeState.remoteTakerFee,
        (settingsState.feeRates as Partial<Record<string, { taker?: unknown }>>).bitunix?.taker,
      ),
    strategyHash: (grid) => ruleSchema.gridContentHash(grid),
    nextJournalId: () => generateId(),
    registerAdmission: (fn) => registerLiveGridAdmission(fn),
    registerHold: (fn) => registerLiveGridHold(fn),
  });
  // A tab that takes the lock over from a closed one acts on a book nobody
  // read: read the venue before the runtime does anything with it.
  tabLock.whenHeld(() => {
    void wiring.reconcile(true);
  });
  return wiring;
}
