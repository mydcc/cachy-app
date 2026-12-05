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
import type { NormalizedOrder } from "../../types/exchange";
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
import { liveBookOrderOf, readAllPendingOrders } from "./liveGridVenueReads";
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
  readOrderDetail: (orderId: string) => Promise<NormalizedOrder | null>;
  /** The account's leverage and margin mode for one symbol, read for it alone. */
  readLeverageMarginMode: (symbol: string) => Promise<{ leverage: Decimal; marginMode: string } | null>;
  /** The account-wide position mode as last read, or `undefined`. */
  positionMode: () => string | undefined;
  cancelOrder: (symbol: string, orderId: string) => Promise<unknown>;
  placePositionStop: (stop: {
    symbol: string;
    positionId: string;
    side: "long" | "short";
    price: Decimal;
  }) => Promise<unknown>;
  grids: () => readonly GridDocument[];
  records: () => Readonly<Record<string, GridRuntimeRecord>>;
  rangeStops: (gridId: string) => { stop?: Decimal; upperStop?: Decimal };
  journal: { addEntry: (entry: JournalEntry) => boolean; has: (id: string) => boolean };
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
  });
  const unsubscribe = venue.subscribe();
  const reconciler = createVenueReconciler(
    venue,
    {
      pendingOrders: async () =>
        (await readAllPendingOrders(deps.readPendingPage)).map(liveBookOrderOf),
      // The OMS book serves positions as the OMS holds them now.
      positions: async () => [],
      orderDetail: async (orderId) => {
        const order = await deps.readOrderDetail(orderId);
        return order === null ? null : liveBookOrderOf(order);
      },
    },
    (e) => logger.warn("alerts", "[LiveGrid] The venue's book could not be read; placements wait", e),
  );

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
      reconcile: () => reconciler.ensure(),
    },
  );

  return {
    env,
    reconcile: () => reconciler.ensure(),
    teardown() {
      unsubscribe();
      deps.registerAdmission(null);
      deps.tabLock.release();
    },
  };
}
