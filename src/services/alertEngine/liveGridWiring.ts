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
import type { OMSOrder, OMSPosition, OMSPositionPushOutcome } from "../omsTypes";
import { normalizeMarginMode } from "../../utils/marginMode";
import type { GridRuntimeEnvironment, LiveGridPorts } from "./gridRuntime";
import { patchGridState, type GridRuntimeRecord } from "./gridStore";
import {
  createLiveGridAdmission,
  createLiveGridHold,
  LIVE_GRID_RUNNING,
  LIVE_GRID_VENUE,
  positionModeOf,
  venueSettingsRefusal,
  type LiveVenueSettings,
} from "./liveGrid";
import { findLiveSlotConflict, otherLiveBudgets } from "./liveGridBook";
import { createLiveGridEnvironment, type StoredOpening } from "./liveGridEnvironment";
import { createOmsVenueBook, mapOmsOrder } from "./liveGridOmsBook";
import type { LiveGridLimits } from "./liveGridReadiness";
import {
  publishUnsettledGridOrders,
  setGridJournalPort,
  setGridOrderSettler,
  type UnsettledGridOrder,
} from "./gridBookBus";
import { createVenueReconciler } from "./liveGridReconcile";
import type { LiveTabLock } from "./liveGridTabLock";
import type { LivePositionStop } from "./liveGridOps";
import {
  openPositionSize,
  pendingTpSlRows,
  readPositionStopPlan,
  type PositionStopPlan,
} from "../trade/positionStopPlan";
import { needsPositionSize } from "../trade/tpSlRestingPlan";
import type { HeldPositionStop } from "../trade/tpSlService";
import type { ClientCycleStore } from "./liveGridClientIds";
import { gridClientIdOf, type FillMarksStore } from "./liveGridVenue";
import {
  readAllTrades,
  closedPositionFundingOf,
  liveBookOrderOf,
  omsPositionOf,
  readAllPendingOrders,
  syncOmsPositions,
} from "./liveGridVenueReads";
import type { OrderIntent } from "../orderGate";
import { settlePositionMode, type PositionModeReading } from "../trade/openTradeSide";

export interface LiveGridWiringDeps {
  /** The paper environment the live one wraps. */
  base: GridRuntimeEnvironment;
  limits: () => LiveGridLimits;
  paperEnabled: () => boolean;
  activeAccount: () => { id: string; exchange: string } | undefined;
  /** The account session's counter; it rotates on every switch. */
  accountSession: () => number;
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
  /** BUG-1037 — told after each push of the position channel; returns the unsubscribe. */
  subscribePositionPushes: (fn: (outcome: OMSPositionPushOutcome) => void) => () => void;
  /** Told each time the book became current, so the runtime can act on it. */
  onBookCurrent?: () => void;
  /** Told when a grid order filled or left the book, so the runtime acts on it. */
  onOrderActivity?: () => void;
  /** The symbols a grid waits on a price for, their live price, and where it goes. */
  watchedSymbols?: () => readonly string[];
  lastPrice?: (symbol: string) => Decimal | null;
  onPrice?: (symbol: string, price: Decimal) => void;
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
  /** FEAT-0904 — the position history's rows for one position. */
  readPositionHistory: (positionId: string) => Promise<unknown>;
  /** Review #5 — the venue closed a grid's position on its own: stop the run. */
  onExternalExit: (gridId: string) => void;
  /** BUG-0900 — the venue reduced a grid's position with no fill of its own. */
  onPositionReduced: (gridId: string) => void;
  /** Review 2, N2 — each order's booked fill, kept on the device across reloads. */
  fillMarks: FillMarksStore;
  clientCycles?: ClientCycleStore;
  removeOmsPosition: (symbol: string, side: "long" | "short") => void;
  /** The account's leverage and margin mode for one symbol, read for it alone. */
  readLeverageMarginMode: (symbol: string) => Promise<{ leverage: Decimal; marginMode: string } | null>;
  /** The account-wide position mode as last read, with when; no time when the
   * read belongs to an earlier account session. */
  positionMode: () => PositionModeReading;
  /** Reads the position mode from the venue again. */
  refreshPositionMode: () => Promise<void>;
  cancelOrder: (symbol: string, orderId: string, botId: string) => Promise<unknown>;
  placePositionStop: (stop: LivePositionStop) => Promise<HeldPositionStop>;
  grids: () => readonly GridDocument[];
  records: () => Readonly<Record<string, GridRuntimeRecord>>;
  rangeStops: (gridId: string) => { stop?: Decimal; upperStop?: Decimal };
  journal: {
    addEntry: (entry: JournalEntry) => boolean;
    has: (id: string) => boolean;
    /** Writes the journal now; false when it did not reach the device. */
    persist: () => boolean;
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
  /** Refuses manual adds to a side a running live grid holds. */
  registerHold: (fn: ((intent: OrderIntent) => boolean) | null) => void;
}

/** How long a failed read of the venue's book waits before the next try. */
export const RECONCILE_RETRY_MS = 5_000;
/** The wait before reading again when the venue's read lagged behind its own push. */
export const POSITION_LAG_RETRY_MS = 1_000;
/** The longest wait after refusals in a row; each one doubles it. */
export const RECONCILE_RETRY_MAX_MS = 60_000;
/** How long one read of a symbol's settings dates openings, well inside the gate's limit. */
export const ACCOUNT_STATE_REUSE_MS = 30_000;
/** After a position mode that could not be read, openings wait this long before
 * reading it again: every level of a pass would otherwise wait for the deadline,
 * and the closes and a stop behind them with it (BUG-1057). */
export const POSITION_MODE_RETRY_MS = 5_000;
/**
 * How often the live grid looks again on its own: a held-back level's price,
 * a position named after its fill, a read that is owed.
 */
export const LIVE_GRID_BEAT_MS = 1_000;
/** Reads in a row while gaps keep falling into them, before backing off. */
const RECONCILE_PASSES = 3;
/** A gap is read after this quiet moment, so a burst of orders is one read. */
const RECONCILE_COALESCE_MS = 250;

export interface LiveGridWiring {
  env: GridRuntimeEnvironment;
  /** Reads the venue into the book now; `true` once it is current. */
  reconcile: (urgent?: boolean) => Promise<boolean>;
  /** Detaches the order listener and the admission, and lets go of the tab. */
  teardown: () => void;
}

/** The stops that rest on one position, with its size where a row needs it (BUG-1040). */
export async function readVenueStops(
  deps: Pick<LiveGridWiringDeps, "readPositionTpSl" | "readPositions">,
  symbol: string,
  positionId: string,
): Promise<PositionStopPlan> {
  const rows = pendingTpSlRows(await deps.readPositionTpSl(symbol, positionId));
  const size = needsPositionSize(rows, positionId)
    ? openPositionSize(await deps.readPositions(), positionId)
    : undefined;
  return readPositionStopPlan(rows, positionId, size);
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

  /** The account whose book this wiring reads: only the venue a live grid trades. */
  const bookAccount = () => {
    const account = executingAccount();
    return account?.venue === LIVE_GRID_VENUE ? account : null;
  };
  const runningLiveGrid = (): boolean => {
    const all = records();
    return grids().some((grid) => {
      const status = all[grid.id]?.status;
      return grid.consequence_level === "send" && status !== undefined && LIVE_GRID_RUNNING.has(status);
    });
  };
  /** A trader without live grids owes the venue no reads. */
  const liveWanted = (): boolean => deps.limits().enabled || runningLiveGrid();

  const watchedSymbols = deps.watchedSymbols;
  /** Whether a symbol concerns a live grid here; one a push did not name may. */
  const watched = (symbol: string): boolean =>
    watchedSymbols === undefined || symbol === "" || watchedSymbols().includes(symbol);
  // BUG-1037: a push left a position's id, size or entry price open, so it may
  // still lack its stop. Until a read answers it, no long back-off applies.
  let positionOwed = false;
  // The last position read lagged behind a push.
  let positionLagged = false;
  const venue = createOmsVenueBook({
    positions: () => deps.omsPositions(),
    observeOrder: deps.subscribeOrders,
    // An order on a symbol no live grid trades cannot change its book. A
    // caller that names no watched symbols gets every gap marked, as before.
    ...(watchedSymbols === undefined
      ? {}
      : { isWatchedSymbol: (symbol: string) => watchedSymbols().includes(symbol) }),
    marks: deps.fillMarks,
    accountId: () => bookAccount()?.id,
    accountSession: () => deps.accountSession(),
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
        const reading = bookAccount()?.id;
        const read = await deps.readPositions();
        // N12: paper switched on, or another account took over, while the read
        // ran — its answer may be the paper feed or someone else's book, and
        // syncing it would remove this account's live positions from the OMS.
        if (reading === undefined || bookAccount()?.id !== reading) {
          throw new Error("executing-account-changed");
        }
        const fresh = read.map((p) => omsPositionOf(p, at));
        const lagging = syncOmsPositions(
          fresh,
          deps.omsPositions(),
          { update: deps.updateOmsPosition, remove: deps.removeOmsPosition },
          at,
        );
        if (lagging.some(watched)) {
          positionLagged = true;
          venue.markGap();
        }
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
  // ADR-0031 decision 8: refused or rate-limited requests in a row.
  let refusals = 0;
  const retryDelay = (): number => {
    if (positionLagged) return POSITION_LAG_RETRY_MS;
    if (positionOwed || refusals <= 1) return RECONCILE_RETRY_MS;
    return Math.min(RECONCILE_RETRY_MS * 2 ** (refusals - 1), RECONCILE_RETRY_MAX_MS);
  };
  // BUG-0884: a failed read and a run of refusals count for the account
  // session they happened in; the next one starts without a back-off.
  let backoffSession = deps.accountSession();
  const enterSession = (): void => {
    const session = deps.accountSession();
    if (session === backoffSession) return;
    backoffSession = session;
    failedAt = null;
    refusals = 0;
    positionOwed = false;
    positionLagged = false;
  };
  const refused = (): void => {
    enterSession();
    refusals++;
    venue.markRefused();
    failedAt = now();
  };
  /**
   * BUG-0883 — only orders of grids bound to the account that executes: the
   * cache outlives a switch, and another account's keys prove nothing here.
   */
  const unsettledHere = (): UnsettledGridOrder[] => {
    const account = bookAccount()?.id;
    if (account === undefined) return [];
    const all = records();
    return reconciler.unsettled().flatMap((order) => {
      const owner = order.clientId === undefined ? null : gridClientIdOf(order.clientId);
      if (owner === null) return [];
      // The list is the executing account's cache; a grid without a binding
      // would otherwise keep the book owed with no way out.
      const bound = all[owner.gridId]?.liveAccountId;
      if (bound !== undefined && bound !== account) return [];
      return [{ orderId: order.orderId, gridId: owner.gridId, symbol: order.symbol, leg: owner.leg, qty: order.qty }];
    });
  };
  const publishUnsettled = (): void => publishUnsettledGridOrders(unsettledHere());
  const readBook = async (): Promise<boolean> => {
    const session = deps.accountSession();
    for (let pass = 0; pass < RECONCILE_PASSES; pass++) {
      gapSeen = false;
      // Cleared here: a read that fails before the positions waits its full back-off.
      positionLagged = false;
      const ok = await reconciler.ensure();
      publishUnsettled();
      if (!ok) break;
      if (!venue.needsReconcile()) {
        failedAt = null;
        positionOwed = false;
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
    enterSession();
    // A read the switch dropped is no failure of the session that follows.
    if (session === backoffSession) failedAt = now();
    return false;
  };
  const reconcile = (urgent = false): Promise<boolean> => {
    if (bookAccount() === null || !liveWanted()) return Promise.resolve(false);
    if (!venue.needsReconcile()) return Promise.resolve(true);
    if (inFlight !== null) return inFlight;
    enterSession();
    if (!urgent && failedAt !== null && now() - failedAt < retryDelay()) return Promise.resolve(false);
    inFlight = readBook().finally(() => {
      inFlight = null;
    });
    return inFlight;
  };
  const settleOrder = async (orderId: string): Promise<boolean> => {
    // A read that already runs began without the trader's word.
    while (inFlight !== null) await inFlight;
    const listed = () => unsettledHere().some((order) => order.orderId === orderId);
    if (!listed()) return false;
    const account = bookAccount()?.id;
    const epoch = venue.accountEpoch();
    reconciler.confirmGone(orderId);
    await reconcile(true);
    // Another account lists nothing of this one's: gone from its list is not settled.
    return bookAccount()?.id === account && venue.accountEpoch() === epoch && !listed();
  };
  setGridOrderSettler(settleOrder);
  let coalesced: ReturnType<typeof setTimeout> | null = null;
  /** Reads once the burst is over; the book stays owed until then. */
  const reconcileSoon = (): void => {
    if (coalesced !== null) return;
    coalesced = setTimeout(() => {
      coalesced = null;
      void reconcile();
    }, RECONCILE_COALESCE_MS);
  };
  // R1: the book has booked the transition before this listener hears it.
  const unsubscribeActivity = deps.subscribeOrders((order) => {
    if (venue.needsReconcile()) {
      gapSeen = true;
      reconcileSoon();
      return;
    }
    const mapped = mapOmsOrder(order);
    // A resting order's echo, the grid's own placements included, is no news.
    if (mapped === null || mapped.status === "NEW") return;
    deps.onOrderActivity?.();
  });
  const unsubscribeGaps = deps.subscribeGaps(() => {
    venue.markGap();
    gapSeen = true;
    reconcileSoon();
  });

  /** BUG-1037 — a stop waits for what this read answers: asked again within seconds. */
  const readPositionsSoon = (): void => {
    positionOwed = true;
    venue.markGap();
    gapSeen = true;
    reconcileSoon();
  };
  const unsubscribePositions = deps.subscribePositionPushes((push) => {
    // A change during a read may be missing from its answer.
    if (!push.needsRead && !(push.changed && inFlight !== null)) return;
    if (watched(push.symbol)) readPositionsSoon();
  });

  const ports: LiveGridPorts = {
    limits: () => deps.limits(),
    executingAccount,
    accountTradedElsewhere: () =>
      deps.paperEnabled() || deps.tabLock.held() ? undefined : deps.activeAccount()?.id,
    confirmations: () => ({
      "place-order": deps.requires("place-order"),
      "cancel-order": deps.requires("cancel-order"),
    }),
    async venueSettings(symbol, accountId) {
      // M8: the settings of the account asked about, which is the one that
      // executes; another account's answer would be read off the wrong one.
      if (executingAccount()?.id !== accountId) return null;
      const settled = await settlePositionMode(deps.positionMode, refreshPositionMode);
      const positionMode = positionModeOf(settled?.mode);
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
    bookOwed() {
      if (venue.needsReconcile()) void reconcile();
      return venue.bookUnreadable() || venue.needsReconcile();
    },
    slotConflict(grid, { includePositions }) {
      if (venue.needsReconcile()) void reconcile();
      // An owed book may miss an order placed since: unseen is not free.
      if (venue.bookUnreadable() || venue.needsReconcile()) throw new Error("book-unreadable");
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
        // On a resume the grid's own position stays out of the check; one on
        // a side it holds nothing of was opened by someone else (R14).
        positions: includePositions
          ? venue.positions()
          : venue.positions().filter((p) => !env.holdsSide(grid.id, p.side)),
        otherLiveGrids: others,
      });
    },
  };

  // Read past `grids()`/`records()`, which swallow a failed read, and past the
  // tab lock: a second tab places manual orders beside the grid too.
  deps.registerHold(
    createLiveGridHold({
      grids: () => deps.grids(),
      records: () => deps.records(),
      activeAccountId: () => deps.activeAccount()?.id,
    }),
  );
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

  // One read at a time, whoever asks.
  let modeRead: Promise<void> | null = null;
  const refreshPositionMode = (): Promise<void> =>
    (modeRead ??= deps.refreshPositionMode().finally(() => {
      modeRead = null;
    }));
  let modeFailed: { at: number; session: number } | null = null;

  const settingsReads = new Map<string, { at: number; settings: LiveVenueSettings }>();
  /**
   * The gate refuses an opening whose account state is older than a minute,
   * and nothing else reads a grid's symbol while it runs.
   */
  const openingAccountState = async (grid: GridDocument): Promise<number> => {
    const account = bookAccount();
    if (account === null) throw new Error("account_unavailable");
    const key = `${account.id}:${grid.symbol}`;
    // BUG-1057: the mode is checked for every opening, also while leverage
    // and margin mode are reused, and the stamp is never newer than it.
    const session = deps.accountSession();
    const since = modeFailed === null || modeFailed.session !== session ? null : now() - modeFailed.at;
    const failedRecently = since !== null && since >= 0 && since < POSITION_MODE_RETRY_MS;
    // A mode the balance poll has brought up to date passes either way.
    const settled = await settlePositionMode(
      deps.positionMode,
      failedRecently ? async () => undefined : refreshPositionMode,
    );
    const positionMode = positionModeOf(settled?.mode);
    if (settled === undefined || positionMode === null) {
      if (!failedRecently) modeFailed = { at: now(), session };
      throw new Error("live-venue-settings-unknown");
    }
    let read = settingsReads.get(key);
    const age = read === undefined ? undefined : now() - read.at;
    if (read === undefined || age === undefined || age < 0 || age >= ACCOUNT_STATE_REUSE_MS) {
      const at = now();
      const settings = await ports.venueSettings(grid.symbol, account.id);
      if (settings === null) throw new Error("live-venue-settings-unknown");
      read = { at, settings };
      settingsReads.set(key, read);
    }
    const mismatch = venueSettingsRefusal(grid, { ...read.settings, positionMode });
    if (mismatch !== null) {
      settingsReads.delete(key);
      throw new Error(mismatch);
    }
    // Switched while it was read: these are not that account's settings.
    if (bookAccount()?.id !== account.id) throw new Error("account_unavailable");
    return Math.min(read.at, settled.at);
  };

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
        const account = executingAccount()?.id;
        for (const target of targets) {
          // Another account's keys must never sign what is left of this one's.
          if (executingAccount()?.id !== account) {
            failed.push(target.orderId);
            continue;
          }
          try {
            await deps.cancelOrder(target.symbol, target.orderId, target.botId);
          } catch (e) {
            logger.warn("alerts", `[LiveGrid] Cancel of ${target.orderId} was refused`, e);
            failed.push(target.orderId);
            refused();
          }
        }
        return { failed };
      },
      placePositionStop: (stop) => deps.placePositionStop(stop),
      journal: deps.journal,
      openings: deps.openings,
      clientCycles: deps.clientCycles,
      accountSize: () => deps.accountSize(),
      liveBalance: () => deps.liveBalance(),
      liveFeeRate: () => deps.liveFeeRate(),
      accountId: () => executingAccount()?.id ?? "",
      strategyHash: (grid) => deps.strategyHash(grid),
      nextJournalId: () => deps.nextJournalId(),
      rangeStops: (gridId) => deps.rangeStops(gridId),
      reconcile,
      readPositionsSoon,
      openingAccountState,
      onPlacementFailed: refused,
      onPlacementAccepted: () => {
        refusals = 0;
      },
      readPositionTrades: (positionId, side) =>
        readAllTrades((skip) => deps.readTrades({ positionId, ...(skip > 0 ? { skip } : {}) }), {
          positionSide: side,
        }),
      onExternalExit: (gridId) => deps.onExternalExit(gridId),
      onPositionReduced: (gridId) => deps.onPositionReduced(gridId),
      writeFunding: (gridId, funding) => void patchGridState(gridId, { funding }),
      readClosedFunding: async (positionId, expected) =>
        closedPositionFundingOf(await deps.readPositionHistory(positionId), positionId, expected),
      readPositionStops: (symbol, positionId) => readVenueStops(deps, symbol, positionId),
    },
  );
  // BUG-0887: what a grid still owes the journal, and the way to book it once
  // its account is gone.
  setGridJournalPort({
    queued: (gridId) => venue.unsettledFills(gridId),
    settle: (fill) => venue.settleFill(fill),
    // The journal is written whole and not synced between tabs: only the tab
    // that trades writes it. Without locks none ever would, and the fill could
    // never be booked.
    journalOrphaned: (gridId, accountId) => {
      if (deps.tabLock.held() || deps.tabLock.unsupported) env.journalOrphanedFills(gridId, accountId);
    },
  });
  void reconcile();

  /**
   * Whether `env.fills()` would take a waiting fill. One of a deleted grid or
   * of another account stays on the device and must not keep the beat busy.
   */
  const drainableFill = (): boolean => {
    const account = bookAccount()?.id;
    const all = records();
    return grids().some((grid) => {
      if (grid.consequence_level !== "send") return false;
      const bound = all[grid.id]?.liveAccountId;
      if (bound === undefined) return venue.hasQueuedFills(grid.id, account);
      return bound === account && venue.hasQueuedFills(grid.id);
    });
  };

  const beat = (): void => {
    publishUnsettled();
    if (bookAccount() === null) return;
    try {
      env.forgetDroppedFunding();
      // The tab lock is granted after the mount's read, and live grids can be
      // switched on later: an owed book is read before anyone asks to start.
      if (venue.needsReconcile()) void reconcile();
      env.settleEndedFunding();
      const running = runningLiveGrid();
      // BUG-0885: a fill waiting on the device counts toward the day's loss
      // even when no grid runs any more.
      if (!running && !drainableFill()) return;
      // Reads an owed book, books what the channel brought, watches the
      // positions and places a stop still missing.
      env.fills();
      if (!running) return;
      for (const symbol of deps.watchedSymbols?.() ?? []) {
        const price = deps.lastPrice?.(symbol);
        if (price !== undefined && price !== null) deps.onPrice?.(symbol, price);
      }
    } catch (e) {
      logger.error("alerts", "[LiveGrid] The beat failed", e);
    }
  };
  const beatTimer = setInterval(beat, LIVE_GRID_BEAT_MS);

  return {
    env,
    reconcile,
    teardown() {
      clearInterval(beatTimer);
      if (coalesced !== null) clearTimeout(coalesced);
      unsubscribe();
      unsubscribeActivity();
      unsubscribeGaps();
      unsubscribePositions();
      setGridOrderSettler(null);
      setGridJournalPort(null);
      publishUnsettledGridOrders([]);
      deps.registerAdmission(null);
      deps.registerHold(null);
      deps.tabLock.release();
    },
  };
}
