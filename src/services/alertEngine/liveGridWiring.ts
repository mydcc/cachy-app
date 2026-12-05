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
 * FEAT-0879 stage 3b — the live grid assembled from its parts (ADR-0031).
 *
 * Everything the app knows arrives as a function, so this module decides only
 * how the parts fit: which account executes (paper off, this tab holding the
 * live lock), what the venue's book is (the OMS's order transitions over a
 * REST read, every page of it), what the gate admits, and what the runtime
 * reads. Every answer that cannot be had is a refusal, never a default.
 */

import type { Decimal } from "decimal.js";

import { logger } from "../logger";
import type { GridDocument } from "../../lib/rules/types";
import type { NormalizedOrder, NormalizedPosition } from "../../types/exchange";
import type { JournalEntry } from "../../stores/types";
import type { OMSOrder, OMSPosition } from "../omsTypes";
import { normalizeMarginMode } from "../../utils/marginMode";
import type { GridRuntimeEnvironment, LiveGridPorts } from "./gridRuntime";
import type { GridRuntimeRecord } from "./gridStore";
import { createLiveGridAdmission, LIVE_GRID_RUNNING, type LiveVenueSettings } from "./liveGrid";
import { findLiveSlotConflict, otherLiveBudgets } from "./liveGridBook";
import { createLiveGridEnvironment, type StoredOpening } from "./liveGridEnvironment";
import { createOmsVenueBook } from "./liveGridOmsBook";
import type { LiveGridLimits } from "./liveGridReadiness";
import { createVenueReconciler } from "./liveGridReconcile";
import type { LiveTabLock } from "./liveGridTabLock";
import type { LivePositionStop } from "./liveGridOps";
import type { FillMarksStore } from "./liveGridVenue";
import {
  readAllTrades,
  liveBookOrderOf,
  omsPositionOf,
  positionStopPricesOf,
  readAllPendingOrders,
  syncOmsPositions,
} from "./liveGridVenueReads";
import type { OrderIntent } from "../orderGate";

export interface LiveGridWiringDeps {
  /** The paper environment the live one wraps. */
  base: GridRuntimeEnvironment;
  limits: () => LiveGridLimits;
  paperEnabled: () => boolean;
  activeAccount: () => { id: string; exchange: string } | undefined;
  /** Whether the confirmation policy would ask before this action (FEAT-0024). */
  requires: (action: "place-order" | "cancel-order") => boolean;
  tabLock: LiveTabLock;
  omsPositions: () => readonly OMSPosition[];
  /** Subscribes to the OMS's order transitions; returns the unsubscribe. */
  subscribeOrders: (fn: (order: OMSOrder) => void) => () => void;
  /** One page of the account's pending orders, `skip` orders in. */
  readPendingPage: (skip: number) => Promise<readonly NormalizedOrder[]>;
  /**
   * Called whenever the venue's private stream went down or came back:
   * whatever it carried in between was missed. Returns the unsubscribe.
   */
  subscribeGaps: (fn: () => void) => () => void;
  /** Told each time the book became current, so the runtime can act on it. */
  onBookCurrent?: () => void;
  now?: () => number;
  readOrderDetail: (orderId: string) => Promise<NormalizedOrder | null>;
  /** The account's open positions as the venue lists them now; throws when unread. */
  readPositions: () => Promise<readonly NormalizedPosition[]>;
  updateOmsPosition: (position: OMSPosition) => void;
  /** The pending TP/SL rows of one position at the venue, as answered. */
  readPositionTpSl: (symbol: string, positionId: string) => Promise<unknown>;
  /**
   * Review #3/#5 — one page of the account's trades for a position or an
   * order, newest first, older than `endTime` when given (`/api/sync`).
   */
  readTrades: (filter: { positionId?: string; orderId?: string; skip?: number }) => Promise<unknown>;
  /** Review #5 — the venue closed a grid's position on its own: stop the run. */
  onExternalExit: (gridId: string) => void;
  /** Review 2, N2 — each order's booked fill, kept on the device across reloads. */
  fillMarks: FillMarksStore;
  removeOmsPosition: (symbol: string, side: "long" | "short") => void;
  /** The account's leverage and margin mode for one symbol, read for it alone. */
  readLeverageMarginMode: (symbol: string) => Promise<{ leverage: Decimal; marginMode: string } | null>;
  /** The account-wide position mode as last read, or `undefined`. */
  positionMode: () => string | undefined;
  cancelOrder: (symbol: string, orderId: string) => Promise<unknown>;
  placePositionStop: (stop: LivePositionStop) => Promise<unknown>;
  grids: () => readonly GridDocument[];
  records: () => Readonly<Record<string, GridRuntimeRecord>>;
  rangeStops: (gridId: string) => { stop?: Decimal; upperStop?: Decimal };
  journal: {
    addEntry: (entry: JournalEntry) => boolean;
    has: (id: string) => boolean;
    /** N7 — closes an opening's row once its slot has closed. */
    complete?: (id: string) => void;
  };
  openings: {
    read: () => Readonly<Record<string, unknown>>;
    write: (all: Record<string, StoredOpening>) => void;
  };
  accountSize: () => Decimal;
  liveBalance: () => Decimal | null;
  liveFeeRate: () => Decimal;
  strategyHash: (grid: GridDocument) => string;
  nextJournalId: () => string | number;
  registerAdmission: (fn: ((intent: OrderIntent) => boolean) | null) => void;
}

/** How long a failed read of the venue's book waits before the next try. */
export const RECONCILE_RETRY_MS = 5_000;
/** Reads in a row while gaps keep falling into them, before backing off. */
const RECONCILE_PASSES = 3;

export interface LiveGridWiring {
  env: GridRuntimeEnvironment;
  /** Reads the venue into the book now; `true` once it is current. */
  reconcile: () => Promise<boolean>;
  /** Detaches the order listener and the admission, and lets go of the tab. */
  teardown: () => void;
}

function positionModeOf(raw: string | undefined): LiveVenueSettings["positionMode"] | null {
  const text = (raw ?? "").toUpperCase().replace("-", "_");
  if (text === "HEDGE") return "HEDGE";
  if (text === "ONE_WAY" || text === "ONEWAY") return "ONE_WAY";
  return null;
}

export function createLiveGridWiring(deps: LiveGridWiringDeps): LiveGridWiring {
  const grids = (): readonly GridDocument[] => {
    try {
      return deps.grids();
    } catch (e) {
      logger.error("alerts", "[LiveGrid] The grids could not be read", e);
      return [];
    }
  };
  const records = (): Readonly<Record<string, GridRuntimeRecord>> => {
    try {
      return deps.records();
    } catch (e) {
      logger.error("alerts", "[LiveGrid] The grid records could not be read", e);
      return {};
    }
  };

  const executingAccount = () => {
    // While paper executes no exchange account does, and in a second tab the
    // first one trades: either way a live grid here must not act.
    if (deps.paperEnabled() || !deps.tabLock.held()) return null;
    const account = deps.activeAccount();
    return account === undefined ? null : { id: account.id, venue: account.exchange };
  };

  const venue = createOmsVenueBook({
    positions: () => deps.omsPositions(),
    observeOrder: deps.subscribeOrders,
    marks: deps.fillMarks,
  });
  const unsubscribe = venue.subscribe();
  const now = deps.now ?? Date.now;
  const reconciler = createVenueReconciler(
    venue,
    {
      pendingOrders: async () =>
        (await readAllPendingOrders(deps.readPendingPage)).map(liveBookOrderOf),
      // Review #7: the venue's own list, not whatever the private stream has
      // pushed so far — a manual position it has not mentioned yet must still
      // block a start. The OMS is brought to it, and the book reads the OMS.
      positions: async () => {
        const at = now();
        const reading = executingAccount()?.id;
        const read = await deps.readPositions();
        // N12: paper switched on, or another account took over, while the read
        // ran — its answer may be the paper feed or someone else's book, and
        // syncing it would remove this account's live positions from the OMS.
        if (reading === undefined || executingAccount()?.id !== reading) {
          throw new Error("executing-account-changed");
        }
        const fresh = read.map((p) => omsPositionOf(p, at));
        syncOmsPositions(fresh, deps.omsPositions(), {
          update: deps.updateOmsPosition,
          remove: deps.removeOmsPosition,
        });
        return [];
      },
      orderTrades: (orderId, side) =>
        readAllTrades((skip) => deps.readTrades({ orderId, ...(skip > 0 ? { skip } : {}) }), { orderSide: side }),
      orderDetail: async (orderId) => {
        const order = await deps.readOrderDetail(orderId);
        return order === null ? null : liveBookOrderOf(order);
      },
    },
    (e) => logger.warn("alerts", "[LiveGrid] The venue's book could not be read; placements wait", e),
  );

  // Review #1: the book is read on its own — at mount, after every gap and
  // whenever it is owed — but only while an account executes here, and not
  // again within the back-off after a failed read.
  let failedAt: number | null = null;
  let inFlight: Promise<boolean> | null = null;
  // Set by a gap; a read that lands owed because of one reads again at once.
  let gapSeen = false;
  const readBook = async (): Promise<boolean> => {
    for (let pass = 0; pass < RECONCILE_PASSES; pass++) {
      gapSeen = false;
      const ok = await reconciler.ensure();
      if (!ok) break;
      if (!venue.needsReconcile()) {
        failedAt = null;
        try {
          deps.onBookCurrent?.();
        } catch (e) {
          logger.error("alerts", "[LiveGrid] Acting on the current book failed", e);
        }
        return true;
      }
      // Owed for another reason — a grid's own order it could not book —
      // waits like a failed read, so it is not read again on every pass.
      if (!gapSeen) break;
    }
    failedAt = now();
    return false;
  };
  const reconcile = (): Promise<boolean> => {
    if (executingAccount() === null) return Promise.resolve(false);
    if (!venue.needsReconcile()) return Promise.resolve(true);
    if (inFlight !== null) return inFlight;
    if (failedAt !== null && now() - failedAt < RECONCILE_RETRY_MS) return Promise.resolve(false);
    inFlight = readBook().finally(() => {
      inFlight = null;
    });
    return inFlight;
  };
  const unsubscribeGaps = deps.subscribeGaps(() => {
    venue.markGap();
    gapSeen = true;
    void reconcile();
  });

  const ports: LiveGridPorts = {
    limits: () => deps.limits(),
    executingAccount,
    confirmations: () => ({
      "place-order": deps.requires("place-order"),
      "cancel-order": deps.requires("cancel-order"),
    }),
    async venueSettings(symbol, accountId) {
      // M8: the settings of the account asked about, which is the one that
      // executes; another account's answer would be read off the wrong one.
      if (executingAccount()?.id !== accountId) return null;
      const positionMode = positionModeOf(deps.positionMode());
      if (positionMode === null) return null;
      try {
        const read = await deps.readLeverageMarginMode(symbol);
        if (read === null) return null;
        const margin = normalizeMarginMode(read.marginMode);
        if (margin === "") return null;
        return {
          leverage: read.leverage,
          marginMode: margin === "isolation" ? "ISOLATION" : "CROSS",
          positionMode,
        };
      } catch (e) {
        logger.warn("alerts", `[LiveGrid] Venue settings of ${symbol} could not be read`, e);
        return null;
      }
    },
    slotConflict(grid, { includePositions }) {
      if (venue.bookUnreadable()) throw new Error("book-unreadable");
      const executing = executingAccount();
      const all = records();
      const others = grids()
        .filter((other) => {
          if (other.consequence_level !== "send") return false;
          const record = all[other.id];
          return (
            record !== undefined &&
            LIVE_GRID_RUNNING.has(record.status) &&
            record.liveAccountId === executing?.id
          );
        })
        .map((other) => ({ id: other.id, symbol: other.symbol, side: other.side, running: true }));
      return findLiveSlotConflict({
        grid,
        orders: venue.orders(),
        positions: includePositions ? venue.positions() : [],
        otherLiveGrids: others,
      });
    },
  };

  deps.registerAdmission(
    createLiveGridAdmission({
      grid: (id) => grids().find((g) => g.id === id),
      record: (id) => records()[id],
      limits: () => deps.limits(),
      otherLiveBudgets: (id) => {
        try {
          return otherLiveBudgets(deps.grids(), deps.records(), id);
        } catch {
          // Unread is not zero (M7).
          return null;
        }
      },
      executingAccount,
    }),
  );

  const env = createLiveGridEnvironment(
    { ...deps.base, live: ports },
    {
      isLiveActive: () => executingAccount() !== null,
      venue,
      grids,
      records,
      cancelOrders: async (targets) => {
        // One by one, by order id: a live grid never sends `cancel-all`
        // (ADR-0031 decision 9).
        const failed: string[] = [];
        for (const target of targets) {
          try {
            await deps.cancelOrder(target.symbol, target.orderId);
          } catch (e) {
            logger.warn("alerts", `[LiveGrid] Cancel of ${target.orderId} was refused`, e);
            failed.push(target.orderId);
          }
        }
        return { failed };
      },
      placePositionStop: async (stop) => {
        await deps.placePositionStop(stop);
      },
      journal: deps.journal,
      openings: deps.openings,
      accountSize: () => deps.accountSize(),
      liveBalance: () => deps.liveBalance(),
      liveFeeRate: () => deps.liveFeeRate(),
      accountId: () => executingAccount()?.id ?? "",
      strategyHash: (grid) => deps.strategyHash(grid),
      nextJournalId: () => deps.nextJournalId(),
      rangeStops: (gridId) => deps.rangeStops(gridId),
      reconcile,
      readPositionTrades: (positionId, side) =>
        readAllTrades((skip) => deps.readTrades({ positionId, ...(skip > 0 ? { skip } : {}) }), {
          positionSide: side,
        }),
      onExternalExit: (gridId) => deps.onExternalExit(gridId),
      readPositionStops: async (symbol, positionId) =>
        positionStopPricesOf(await deps.readPositionTpSl(symbol, positionId)),
    },
  );
  void reconcile();

  return {
    env,
    reconcile,
    teardown() {
      unsubscribe();
      unsubscribeGaps();
      deps.registerAdmission(null);
      deps.tabLock.release();
    },
  };
}
