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
 * FEAT-0879 stage 3 — the environment a live grid runs on (ADR-0031
 * decisions 4, 5, 8, 9, 10 and 12).
 *
 * While an exchange account executes, the book is the venue's: positions and
 * orders are read from it, fills come off the order channel by `clientId`, a
 * cancel names this grid's own orders one by one, the position stop goes out
 * after the first fill of a direction, and every fill is journalled at once.
 * While the paper book executes, the paper environment is returned untouched.
 */

import {
  endGridFunding,
  needsFinalFunding,
  needsFundingCheck,
  sampleGridFunding,
  type GridFundingMap,
} from "../../lib/calculators/gridRunFunding";
import { Decimal } from "decimal.js";
import { logger } from "../logger";

import type { GridDocument } from "../../lib/rules/types";
import type { JournalEntry } from "../../stores/types";
import type { PaperFill, PaperOrder, PaperPosition } from "../../stores/paperTrading.svelte";
import type { GridRuntimeEnvironment, StopNotice } from "./gridRuntime";
import type { PlaceGridOrderParams } from "../trade/gridOrder";
import { atLeastAsTight, judgeStop, type PositionStopPlan, type StopVerdict } from "../trade/positionStopPlan";
import { TPSL_MODIFY_REFUSALS, TpSlModifyRefusedError } from "../trade/tpSlRestingPlan";
import type { HeldPositionStop } from "../trade/tpSlService";
import { mismatch, OrderRefusedError } from "../orderGate";
import type { VenueOrderMessage } from "./liveVenueBook";
import type { GridRuntimeRecord } from "./gridStore";
import {
  liveOrderOwner,
  ownedRestingOrders,
  type LiveBookOrder,
  type LiveBookPosition,
  isResting,
} from "./liveGridBook";
import {
  ensureVenueStops,
  liveGridJournalEntry,
  withdrawOwnedOrders,
  type LivePositionStop,
} from "./liveGridOps";
import { LIVE_GRID_RUNNING } from "./liveGrid";
import { tradesSummary, type VenueTrade } from "./liveGridVenueReads";
import type { LiveCancelFn } from "./liveGridOps";
import { createClientIdCycles, isDuplicateClientId, type ClientCycleStore } from "./liveGridClientIds";
import {
  createPlacementThrottle,
  gridClientIdOf,
  gridExitSide,
  gridExitSlot,
  liveGridVenueStops,
  missingVenueStops,
  type LiveSlotFill,
  liveFillId,
  type ReboundFill,
} from "./liveGridVenue";

/** The venue's own book, as the runtime reads it. */
export interface LiveVenueBook {
  orders: () => readonly LiveBookOrder[];
  positions: () => readonly LiveBookPosition[];
  bookUnreadable: () => boolean;
  /** A gap, a refusal or an order nobody owns: read the venue before placing. */
  needsReconcile: () => boolean;
  /** BUG-0889 — an order of the grid cannot be booked until its mark is discarded. */
  fillsUnreadable: (gridId: string) => boolean;
  /**
   * The grid's fills since the last read; a read consumes them. With an
   * account, only the fills observed under it.
   */
  drainFills: (gridId: string, account?: string) => LiveSlotFill[];
  /** The grid's fills not yet settled, drained or not. */
  unsettledFills: (gridId: string) => LiveSlotFill[];
  /** The grid's unsettled fills a new binding must journal under another account. */
  takeReboundFills: (gridId: string, previous: string | undefined, bound: string) => ReboundFill[];
  /** A drained fill is journalled on the device. */
  settleFill: (fill: LiveSlotFill) => void;
  /** The runtime has a drained fill the journal could not store. */
  markFillDelivered: (fill: LiveSlotFill) => void;
  /** The book missed something: read the venue before placing again. */
  markGap: () => void;
  /** An order the venue just accepted, listed before the channel echoes it. */
  notePlaced: (message: VenueOrderMessage) => void;
}

export interface LiveEnvironmentDeps {
  /** Whether an exchange account executes now (paper off and one bound). */
  isLiveActive: () => boolean;
  venue: LiveVenueBook;
  grids: () => readonly GridDocument[];
  records: () => Readonly<Record<string, GridRuntimeRecord>>;
  cancelOrders: LiveCancelFn;
  /**
   * The venue's own stop on one position (decision 5), addressed by its id. It
   * leaves a stop alone that protects at least as well, and says what it did.
   */
  placePositionStop: (stop: LivePositionStop) => Promise<HeldPositionStop>;
  journal: {
    addEntry: (entry: JournalEntry) => boolean;
    /** Whether an entry with this id is already recorded. */
    has: (id: string) => boolean;
    /** Writes the journal now; false when it did not reach the device. */
    persist: () => boolean;
    /**
     * N7 — closes an opening's row once its slot has closed: the result lives
     * in the close's row, and an `Open` row left behind reads as a position.
     */
    complete?: (id: string) => void;
  };
  accountSize: () => Decimal;
  /**
   * The executing account's available balance as the venue measured it;
   * `null` while unmeasured. A start sized against the paper balance would
   * reserve money the account may not have.
   */
  liveBalance: () => Decimal | null;
  /** The executing account's taker rate, the one a grid's exposure is reserved at. */
  liveFeeRate: () => Decimal;
  accountId: () => string;
  /** FEAT-0806 — the strategy hash the run fills under. */
  strategyHash: (grid: GridDocument) => string;
  nextJournalId: () => string | number;
  /**
   * The run's resolved range stops (a relative range, a trailed ladder): the
   * grid document alone does not carry them, and the venue stop must.
   */
  rangeStops?: (gridId: string) => { stop?: Decimal; upperStop?: Decimal };
  /**
   * M2 — where a slot's opening fill is kept on this device, so its close
   * after a reload still books against it. Absent: kept in memory only.
   */
  openings?: {
    read: () => Readonly<Record<string, unknown>>;
    write: (all: Record<string, StoredOpening>) => void;
  };
  /**
   * Reads the venue into the book (`liveGridReconcile.ts`); shared, never
   * doubled. `urgent` reads now, whatever back-off is running.
   */
  reconcile?: (urgent?: boolean) => Promise<boolean>;
  /** BUG-1037 — a stop waits for the venue's positions: reads them within seconds. */
  readPositionsSoon?: () => void;
  /** The TP/SL plan of one position, read at the venue now; throws when unread (review #6). */
  readPositionStops?: (symbol: string, positionId: string) => Promise<PositionStopPlan>;
  /**
   * Review #5 — every trade of one venue position, read now; throws when
   * unread. Absent, a position the venue closed on its own is not booked.
   */
  readPositionTrades?: (positionId: string, side: "long" | "short") => Promise<readonly VenueTrade[]>;
  /** Review #5 — the venue closed a grid's position itself (its stop): stop the run. */
  onExternalExit?: (gridId: string) => void;
  /**
   * BUG-0900 — the venue made a position smaller with no fill of the grid's own
   * behind it (ADL, a tiered liquidation reduction): halt the run, flatten nothing.
   */
  onPositionReduced?: (gridId: string) => void;
  /** FEAT-0904 — stores the run's funding on its record; absent, none is tracked. */
  writeFunding?: (gridId: string, funding: GridFundingMap) => void;
  /** FEAT-0904 — a closed position's funding from the history; `undefined` when not listed. */
  readClosedFunding?: (
    positionId: string,
    expected: { side: "long" | "short"; since?: number; until?: number },
  ) => Promise<string | undefined>;
  /**
   * ADR-0031 decision 8 — a placement the venue refused, rate-limited or left
   * unanswered: the book is read before the next one.
   */
  onPlacementFailed?: () => void;
  /** The venue accepted a placement. */
  onPlacementAccepted?: () => void;
  /** Each grid id's cycle, kept on the device across reloads. */
  clientCycles?: ClientCycleStore;
  /**
   * When the grid's symbol settings were last read and found to fit it, for an
   * opening's age check; throws the refusal when they are unknown or differ.
   */
  openingAccountState?: (grid: GridDocument) => Promise<number>;
  /** Keeps placements below the venue's rate limit; one per interval by default. */
  throttle?: { place: <T>(run: () => Promise<T>) => Promise<T> };
}

/** As many fills as the paper book keeps; the run's open slots are durable beyond it. */
const LIVE_FILL_HISTORY = 500;

/** A slot's opening fill as it is kept on the device: strings, not Decimals. */
export interface StoredOpening {
  direction: "long" | "short";
  price: string;
  qty: string;
  at: number;
  /** What the opening fills cost, so the close carries it (review #9). */
  fee?: string;
  /** A close has filled since: the slot's next opening starts afresh. */
  closed?: boolean;
  /**
   * The venue position the slot's direction held when last stored: a reload
   * finds the position the venue closed while the app was not running.
   */
  positionId?: string;
  /** N7 — the journal rows this opening wrote, closed with the slot. */
  journalIds?: string[];
  /** BUG-0888 — the account whose fills opened the slot; unnamed on older entries. */
  account?: string;
}

/** The stored openings that read back whole; anything else is left out. */
type OpeningRecord = { price: Decimal; qty: Decimal; at: number; fee?: Decimal; journalIds?: string[] };

/** Where an opening set aside for another account is stored: `<slot>@<account>`. */
const PARKED_MARK = "@";

/** One slot's opening state, as it is set aside while another account trades. */
interface SlotState {
  direction: "long" | "short";
  fill: OpeningRecord;
  closed: boolean;
  rows?: string[];
  positionId?: string;
}

function storedOpening(state: SlotState, account: string | undefined): StoredOpening {
  const { direction, fill, closed, rows, positionId } = state;
  return {
    direction,
    price: fill.price.toString(),
    qty: fill.qty.toString(),
    at: fill.at,
    ...(fill.fee !== undefined ? { fee: fill.fee.toString() } : {}),
    ...(closed ? { closed: true } : {}),
    ...(rows !== undefined ? { journalIds: rows } : {}),
    ...(positionId !== undefined ? { positionId } : {}),
    ...(account !== undefined ? { account } : {}),
  };
}

/** The grid a slot key (`<gridId>:<slotIndex>`) belongs to. */
const gridOfSlot = (slot: string): string => slot.slice(0, slot.lastIndexOf(":"));

function readOpenings(raw: Readonly<Record<string, unknown>>): Map<
  string,
  OpeningRecord & { direction: "long" | "short"; closed: boolean; positionId?: string; account?: string }
> {
  const out = new Map<
    string,
    OpeningRecord & { direction: "long" | "short"; closed: boolean; positionId?: string; account?: string }
  >();
  for (const [slot, value] of Object.entries(raw)) {
    if (typeof value !== "object" || value === null) continue;
    const v = value as Partial<StoredOpening>;
    if (v.direction !== "long" && v.direction !== "short") continue;
    if (typeof v.price !== "string" || typeof v.qty !== "string") continue;
    if (typeof v.at !== "number" || !Number.isFinite(v.at)) continue;
    try {
      const price = new Decimal(v.price);
      const qty = new Decimal(v.qty);
      if (!price.isFinite() || !price.gt(0) || !qty.isFinite() || !qty.gt(0)) continue;
      let fee: Decimal | undefined;
      if (typeof v.fee === "string") {
        const parsed = new Decimal(v.fee);
        if (parsed.isFinite() && !parsed.isNegative()) fee = parsed;
      }
      out.set(slot, {
        direction: v.direction,
        price,
        qty,
        at: v.at,
        ...(fee !== undefined ? { fee } : {}),
        closed: v.closed === true,
        ...(typeof v.account === "string" && v.account !== "" ? { account: v.account } : {}),
        ...(typeof v.positionId === "string" && v.positionId !== "" ? { positionId: v.positionId } : {}),
        ...(Array.isArray(v.journalIds)
          ? { journalIds: v.journalIds.filter((id): id is string => typeof id === "string") }
          : {}),
      });
    } catch {
      continue;
    }
  }
  return out;
}

/** The venue's order id in a placement answer, or `null` when it names none. */
function placedOrderId(answer: unknown): string | null {
  const id = (answer as { result?: { orderId?: unknown } } | null | undefined)?.result?.orderId;
  return typeof id === "string" && id !== "" ? id : null;
}

/** The resting order a placement asked for, as the book lists it. */
function placedMessage(params: PlaceGridOrderParams, orderId: string, at: number): VenueOrderMessage {
  return {
    orderId,
    clientId: params.clientId,
    symbol: params.symbol,
    side: params.gridSide === "long" ? "BUY" : "SELL",
    tradeSide: params.leg === "open" ? "OPEN" : "CLOSE",
    // Local mirror in the position convention: the wire side and reduceOnly
    // depend on venue and position mode (BUG-1001 — one-way closes go out
    // inverted with reduceOnly=true). liveGridBook.isClosing classifies via
    // tradeSide === "CLOSE", so the mirror does not need to repeat either.
    reduceOnly: false,
    qty: params.qty.toString(),
    price: params.price.toString(),
    status: "NEW",
    filledQty: "0",
    at,
  };
}

/** A venue price read as money, or `null` when it states none. */
function positiveDecimal(raw: string | undefined): Decimal | null {
  if (raw === undefined || raw === "") return null;
  try {
    const value = new Decimal(raw);
    return value.isFinite() && value.gt(0) ? value : null;
  } catch {
    return null;
  }
}

/** H4 — a placement refused while the venue's book is owed a read. */
export const RECONCILE_PENDING = "reconcile-pending";
/** BUG-0889 — the refusal for a grid with an order whose fill mark cannot be read. */
export const FILLS_UNREADABLE = "fills-unreadable";

/** How often a placed venue stop is checked at the venue (review #6). */
export const STOP_VERIFY_MS = 30_000;
/** BUG-1037 — how often a position that keeps a stop from being placed is read again. */
export const POSITION_ASK_MS = 5_000;
/** FEAT-1052 — how long a position may lack its stop before the trader is told. */
export const STOPLESS_WARN_MS = 10_000;
/** FEAT-1052 — how long each venue read before a clicked close may take. */
export const CLOSE_CHECK_TIMEOUT_MS = 10_000;
/** How long a check of a resting stop waits; unanswered, it is made again. */
const STOP_READ_TIMEOUT_MS = 10_000;
/** Refusals of one stop after which the next tries wait: until then the position comes first. */
const STOP_QUICK_RETRIES = 5;
/** How long the position channel may trail a fill before the venue is asked. */
export const POSITION_PUSH_GRACE_MS = 2_000;
/**
 * BUG-1037 — how old a fill handed over again after a restart may be and still
 * count towards what a side holds. By then the venue lists what is left of it;
 * counting an older one could hold a side that is long closed.
 */
const REPLAYED_FILL_COUNTS_MS = 5 * 60_000;

/** The stop the venue holds on one side, as last sent or read. */
interface HeldStop {
  positionId: string;
  price: Decimal;
  /** It follows the grid; a closer one set by the trader stays where it is (BUG-1039). */
  own: boolean;
  checkedAt: number;
}

/** BUG-1039 — what is known of the stop on one position while the session lasts. */
interface StopMemory {
  positionId: string;
  /** The price the grid itself last sent. */
  sent?: Decimal;
  /** A stop has rested on this position. */
  hadStop: boolean;
  /** Why nothing new opens beside it; absent while it protects as it should. */
  state?: "kept-last" | "unjudged" | "passed" | "unread";
  /** When the mark price was first seen beyond the stop. */
  passedAt?: number;
  /** Not judged again before. */
  retryAt?: number;
  /** Refusals in a row. */
  refusals?: number;
  /** What the grid last did to the stop, for the trader. */
  changed?: { from: Decimal | null; to: Decimal };
  takeProfitMayBeLost?: boolean;
}

const HELD_BACK_BY: Readonly<Record<StopVerdict, StopMemory["state"]>> = {
  own: undefined,
  kept: undefined,
  insufficient: undefined,
  "kept-last": "kept-last",
  unjudged: "unjudged",
  passed: "passed",
};

const realClock = {
  now: () => Date.now(),
  sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
};

/** H6 — an opening refused while the venue holds no stop for the grid. */
export const VENUE_STOP_MISSING = "venue-stop-missing";

/**
 * Review #5 — an opening refused while one of the grid's positions is gone
 * and the venue's trades do not yet say who closed it.
 */
export const VENUE_EXIT_UNEXPLAINED = "venue-exit-unexplained";

/** How long an unexplained exit waits before its trades are read again. */
const EXIT_RETRY_MS = 5_000;

/**
 * BUG-0900 — how long a position's shortfall must stand before the grid halts:
 * the venue's position and the grid's own fills arrive on separate channels,
 * and one can show a close before the other has booked it.
 */
const REDUCTION_CONFIRM_MS = 15_000;

/** FEAT-0904 — the wait before a closed position's final figure is read again to confirm it. */
export const FUNDING_CONFIRM_MS = 60_000;
/**
 * FEAT-0904 — a history read without an answer by then is given up. This ends
 * the wait, not the request: signed reads carry no abort signal, so a hung
 * request stays open until the browser drops it.
 */
export const FUNDING_READ_TIMEOUT_MS = 30_000;
/**
 * FEAT-0904 — a share check walks up to twenty trade pages, each given 8 s
 * upstream, so the bound lies above what a slow but complete walk can take.
 */
export const FUNDING_CHECK_TIMEOUT_MS = 240_000;
/** FEAT-0904 — the failures after which an ended run is not read again. */
const FUNDING_ENDED_ATTEMPTS = 12;
/** FEAT-0904 — the longest wait between two failing funding share checks. */
const FUNDING_RETRY_MAX_MS = 15 * 60_000;

export const VENUE_POSITION_REDUCED = "venue-position-reduced";

/** The slot a venue position belongs to, when a running live grid holds it. */
function ownerOfPosition(
  position: LiveBookPosition,
  grids: readonly GridDocument[],
  records: Readonly<Record<string, GridRuntimeRecord>>,
  accountId: string,
): GridDocument | undefined {
  const symbol = position.symbol.trim().toUpperCase();
  return grids.find((grid) => {
    if (grid.consequence_level !== "send" || grid.symbol.trim().toUpperCase() !== symbol) return false;
    // Decision 3: a grid bound to another account owns nothing on this one.
    if (records[grid.id]?.liveAccountId !== accountId) return false;
    const status = records[grid.id]?.status;
    if (status !== "active" && status !== "paused" && status !== "stopping") return false;
    return grid.side === "neutral" || grid.side === position.side;
  });
}

function asPaperPosition(position: LiveBookPosition, grid: GridDocument): PaperPosition {
  return {
    // The venue's id, so a close and the position stop address the position
    // the venue actually holds; without one it could only be guessed.
    positionId: position.positionId ?? "",
    symbol: position.symbol,
    side: position.side,
    amount: position.qty,
    entryPrice: position.entryPrice ?? "0",
    leverage: position.leverage ?? grid.leverage ?? "1",
    origin: "bot",
    botId: grid.id,
    ruleId: grid.id,
    gridOwnedAmount: position.qty,
  } as unknown as PaperPosition;
}

function asPaperOrder(order: LiveBookOrder, gridId: string): PaperOrder {
  return {
    orderId: order.orderId,
    symbol: order.symbol,
    side: order.side,
    tradeSide: order.tradeSide ?? "OPEN",
    reduceOnly: order.reduceOnly === true,
    qty: order.qty,
    price: order.price,
    status: order.status,
    // The runtime knows a slot by its own id, whatever cycle the venue's is.
    clientOrderId: order.clientId?.replace(/:c\d+$/, ""),
    origin: "bot",
    botId: gridId,
  } as unknown as PaperOrder;
}

/**
 * The fill as the runtime reads it. The runtime knows a slot's last leg only
 * by the grid's clientId on the fill; without it a filled opening reads as
 * never filled and is laid again.
 */
function asPaperFill(fill: LiveSlotFill, grid: GridDocument, fillId: string, fee: Decimal): PaperFill {
  const side = fill.side ?? (fill.leg === "open" ? "BUY" : "SELL");
  return {
    fillId,
    orderId: fill.orderId ?? "",
    clientOrderId: `grid:${fill.gridId}:s${fill.slotIndex}:${fill.leg}`,
    symbol: grid.symbol,
    side,
    tradeSide: fill.leg === "open" ? "OPEN" : "CLOSE",
    orderType: "LIMIT",
    qty: fill.qty.toString(),
    price: fill.price.toString(),
    fee: fee.toString(),
    realizedPnl: "0",
    positionId: "",
    createdAt: fill.at,
    origin: "bot",
    botId: fill.gridId,
  } as unknown as PaperFill;
}

/**
 * The direction a slot trades: the grid's own for a long or a short; for a
 * neutral grid the side its opening order was placed at, because the same
 * grid fills longs below and shorts above. Reading a short fill as a long
 * would turn its loss into a win in the journal.
 */
function directionOfOpen(fill: LiveSlotFill, grid: GridDocument): "long" | "short" {
  if (grid.side !== "neutral") return grid.side;
  return fill.side === "SELL" ? "short" : "long";
}

/** The runtime's environment, plus what only the live side can say. */
export type LiveGridEnvironment = GridRuntimeEnvironment & {
  /** Whether an opening of this grid on this side is still unclosed. */
  holdsSide: (gridId: string, side: "long" | "short") => boolean;
  /** BUG-0887 — journals the waiting fills of a grid whose account is gone. */
  journalOrphanedFills: (gridId: string, accountId: string) => void;
  /** FEAT-0904 — drops what was noted for funding figures no record holds any more. */
  forgetDroppedFunding: () => void;
  /** FEAT-0904 — reads what ended runs of the executing account still owe. */
  settleEndedFunding: () => void;
};

/**
 * `start`'s answer, or a rejection after `ms`. A read that throws at once
 * rejects like any other; one that answers late is ignored.
 */
function answeredWithin<T>(start: () => Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return new Promise<T>((resolve, reject) => {
    timer = setTimeout(() => reject(new Error("venue-read-timeout")), ms);
    start().then(resolve, reject);
  }).finally(() => clearTimeout(timer));
}

/**
 * The live environment: the paper one with the venue's book while an
 * exchange account executes, decided anew on every read.
 */
export function createLiveGridEnvironment(
  base: GridRuntimeEnvironment,
  deps: LiveEnvironmentDeps,
): LiveGridEnvironment {
  const active = () => deps.isLiveActive();
  const throttle = deps.throttle ?? createPlacementThrottle(realClock);
  /**
   * The venue stop put on each side, with the position it went on and its
   * price (reviews #4 and #13): a new position on the same side, or a stop
   * that moved, is not covered by the stop that is already there.
   */
  const stopsPlaced = new Map<string, Map<"long" | "short", HeldStop>>();
  const stopMemories = new Map<string, StopMemory>();
  /** What is known of the stop on this position; another position starts over. */
  const stopMemory = (gridId: string, side: "long" | "short", positionId: string): StopMemory => {
    const key = `${gridId}:${side}`;
    const known = stopMemories.get(key);
    if (known?.positionId === positionId) return known;
    const fresh: StopMemory = { positionId, hadStop: false };
    stopMemories.set(key, fresh);
    return fresh;
  };
  const forgetStops = (gridId: string): void => {
    stopsPlaced.delete(gridId);
    for (const side of ["long", "short"] as const) stopMemories.delete(`${gridId}:${side}`);
  };
  const clock = () => base.now?.() ?? Date.now();
  /** The state a stop was found in. One that no longer protects takes the openings with it. */
  const noteStopState = (gridId: string, memory: StopMemory, state: StopMemory["state"]): void => {
    const entered = memory.state !== state;
    memory.state = state;
    if (state !== "passed") memory.passedAt = undefined;
    if (state === undefined) return;
    unprotected.add(gridId);
    // Without a mark price nothing is known to be wrong: the orders stay.
    if (entered && state !== "unjudged") withdraw(gridId, "open");
  };
  const verifying = new Set<string>();
  /** A `checkedAt` that has the stop read again within seconds instead of at the next check. */
  const checkSoon = () => clock() - STOP_VERIFY_MS + POSITION_ASK_MS;
  /**
   * Review #6: a stop the venue accepted can still vanish — deleted by hand,
   * or failed when it triggered. Every stop put on a position is checked at
   * the venue now and then. One the trader moved closer is kept (BUG-1039);
   * for one that is gone or further away openings halt, and the next pass puts
   * it back. A read that fails proves nothing gone.
   */
  const verifyStops = (grid: GridDocument): void => {
    const placedStops = stopsPlaced.get(grid.id);
    const readStops = deps.readPositionStops;
    if (readStops === undefined || placedStops === undefined) return;
    for (const [side, held] of placedStops) {
      const key = `${grid.id}:${side}`;
      if (verifying.has(key) || clock() - held.checkedAt < STOP_VERIFY_MS) continue;
      verifying.add(key);
      const memory = stopMemory(grid.id, side, held.positionId);
      void answeredWithin(() => readStops(grid.symbol, held.positionId), STOP_READ_TIMEOUT_MS)
        .then(
          (plan) => {
            held.checkedAt = clock();
            if (placedStops.get(side) !== held) return;
            if (plan.takeProfit !== undefined) memory.takeProfitMayBeLost = undefined;
            // The grid's own stop is where it was sent: one the run has moved
            // since is moved by the pass, not reported as gone.
            const wanted = held.own ? held.price : (wantedStop(grid, side) ?? held.price);
            const verdict = judgeStop(plan, {
              side,
              want: wanted,
              own: memory.sent,
              mark: base.markPrice(grid.symbol),
            });
            if (verdict !== "insufficient" && verdict !== "passed") {
              held.own = verdict === "own";
              held.price = plan.stop?.price ?? held.price;
              noteStopState(grid.id, memory, HELD_BACK_BY[verdict]);
              if (verdict === "unjudged") held.checkedAt = checkSoon();
              return;
            }
            logger.error(
              "alerts",
              `[LiveGrid] The ${side} stop of grid ${grid.id} no longer protects its position; openings halted`,
            );
            placedStops.delete(side);
            unprotected.add(grid.id);
            withdraw(grid.id, "open");
          },
          (e: unknown) => {
            held.checkedAt = clock();
            logger.warn("alerts", `[LiveGrid] The stops of grid ${grid.id} could not be read`, e);
            // An answer that cannot be told apart is not a failed read: what
            // protects the position now is unknown.
            const answered = e instanceof TpSlModifyRefusedError && e.message !== TPSL_MODIFY_REFUSALS.READ_FAILED;
            if (!answered || placedStops.get(side) !== held) return;
            held.checkedAt = checkSoon();
            noteStopState(grid.id, memory, "unread");
          },
        )
        .finally(() => verifying.delete(key));
    }
  };
  /**
   * The last venue position id seen per grid and direction (review #8): a
   * close's entry still names its position after the venue dropped it, and a
   * position gone since is read back (review #5).
   */
  const knownPositionIds = new Map<string, string>();
  const openDirections = new Map<string, "long" | "short">();
  let stored: ReturnType<typeof readOpenings>;
  try {
    stored = readOpenings(deps.openings?.read() ?? {});
  } catch (e) {
    logger.error("alerts", "[LiveGrid] Stored openings could not be read", e);
    stored = new Map();
  }
  /** N7 — the journal rows each open slot's opening wrote, closed with it. */
  const openingRows = new Map<string, string[]>();
  /** The fill that opened a slot, so its close knows its entry and its size. */
  const openingFills = new Map<string, OpeningRecord>();
  /** Slots whose close has filled since their opening: the next opening replaces it. */
  const closedSlots = new Set<string>();
  /** BUG-0888 — which account opened each slot, and what is set aside for others. */
  const slotAccounts = new Map<string, string>();
  const parked = new Map<string, Map<string, SlotState>>();
  const park = (account: string, slot: string, state: SlotState): void => {
    const slots = parked.get(account) ?? new Map<string, SlotState>();
    slots.set(slot, state);
    parked.set(account, slots);
  };
  for (const [key, opening] of stored) {
    const mark = key.indexOf(PARKED_MARK);
    if (mark !== -1) {
      const { direction, closed, journalIds, positionId, price, qty, at, fee } = opening;
      park(key.slice(mark + 1), key.slice(0, mark), {
        direction,
        fill: { price, qty, at, ...(fee !== undefined ? { fee } : {}) },
        closed,
        ...(journalIds !== undefined && journalIds.length > 0 ? { rows: journalIds } : {}),
        ...(positionId !== undefined ? { positionId } : {}),
      });
      continue;
    }
    const slot = key;
    if (opening.account !== undefined) slotAccounts.set(slot, opening.account);
    openDirections.set(slot, opening.direction);
    openingFills.set(slot, {
      price: opening.price,
      qty: opening.qty,
      at: opening.at,
      ...(opening.fee !== undefined ? { fee: opening.fee } : {}),
    });
    // A closed slot keeps its rows only while its close is not journalled yet.
    if (opening.journalIds !== undefined && opening.journalIds.length > 0) {
      openingRows.set(slot, opening.journalIds);
    }
    if (opening.closed) {
      closedSlots.add(slot);
      continue;
    }
    if (opening.positionId !== undefined) {
      knownPositionIds.set(`${gridOfSlot(slot)}:${opening.direction}`, opening.positionId);
    }
  }
  /** The position a side's open slots grew into: one awaiting its exit first. */
  const positionOfSide = (gridId: string, side: "long" | "short"): string | undefined =>
    [...pendingExits.values()].find((exit) => exit.gridId === gridId && exit.side === side)?.positionId ??
    knownPositionIds.get(`${gridId}:${side}`);
  const persistOpenings = (): void => {
    if (deps.openings === undefined) return;
    const all: Record<string, StoredOpening> = {};
    for (const [key, fill] of openingFills) {
      const dir = openDirections.get(key);
      if (dir === undefined) continue;
      const positionId = closedSlots.has(key) ? undefined : positionOfSide(gridOfSlot(key), dir);
      const state: SlotState = {
        direction: dir,
        fill,
        closed: closedSlots.has(key),
        rows: openingRows.get(key),
        positionId,
      };
      all[key] = storedOpening(state, slotAccounts.get(key));
    }
    for (const [account, slots] of parked) {
      for (const [slot, state] of slots) all[`${slot}${PARKED_MARK}${account}`] = storedOpening(state, account);
    }
    try {
      deps.openings.write(all);
    } catch (e) {
      // Kept in memory still; only a reload loses it, and the log says so.
      logger.error("alerts", "[LiveGrid] Openings could not be stored", e);
    }
  };
  /**
   * Keeps a slot's opening, in memory and on the device. A partial fill of an
   * opening still running joins it at the average price, so its close books
   * against all of it; after a close the next opening starts afresh.
   */
  const rememberOpening = (slot: string, direction: "long" | "short", opening: OpeningRecord): void => {
    const running = closedSlots.has(slot) ? undefined : openingFills.get(slot);
    const qty = running === undefined ? opening.qty : running.qty.plus(opening.qty);
    const price =
      running === undefined
        ? opening.price
        : running.price.times(running.qty).plus(opening.price.times(opening.qty)).div(qty);
    const fee =
      running?.fee === undefined && opening.fee === undefined
        ? undefined
        : (running?.fee ?? new Decimal(0)).plus(opening.fee ?? 0);
    openDirections.set(slot, direction);
    openingFills.set(slot, { price, qty, at: running?.at ?? opening.at, ...(fee !== undefined ? { fee } : {}) });
    closedSlots.delete(slot);
    persistOpenings();
  };

  /** N7 — the slot has closed: so have the rows its opening wrote. */
  const completeOpeningRows = (slot: string): void => {
    markRowsComplete(slot);
    // Forgotten once stored: a refused or failed write can then be repeated.
    if (deps.journal.persist()) openingRows.delete(slot);
  };

  const markRowsComplete = (slot: string): void => {
    for (const id of openingRows.get(slot) ?? []) {
      try {
        deps.journal.complete?.(id);
      } catch (e) {
        logger.error("alerts", `[LiveGrid] Opening row ${id} could not be closed`, e);
      }
    }
  };

  /**
   * Books a stop-out's close slot at the venue position's entry and closes
   * the slots that position grew from; returns the undo for a close that was
   * never sent. Without a usable entry price nothing is rewritten.
   */
  const rememberExit = (
    gridId: string,
    slot: string,
    side: "long" | "short",
    params: { symbol: string; amount?: Decimal },
  ): (() => void) => {
    const symbol = params.symbol.trim().toUpperCase();
    const held = deps.venue
      .positions()
      .find((p) => p.symbol.trim().toUpperCase() === symbol && p.side === side);
    const entry = positiveDecimal(held?.entryPrice);
    if (held === undefined || entry === null) return () => undefined;
    const before = {
      fills: new Map(openingFills),
      closed: new Set(closedSlots),
      directions: new Map(openDirections),
      accounts: new Map(slotAccounts),
    };
    openDirections.set(slot, side);
    slotAccounts.set(slot, deps.accountId());
    // Review #15: the slots this position grew from close with it — their own
    // closes never come — so their fees move onto the exit, and a restarted
    // grid's next opening on them stands alone.
    let openingFee: Decimal | undefined;
    for (const [key, opening] of openingFills) {
      if (key === slot || gridOfSlot(key) !== gridId) continue;
      if (closedSlots.has(key) || openDirections.get(key) !== side) continue;
      if (opening.fee !== undefined) openingFee = (openingFee ?? new Decimal(0)).plus(opening.fee);
      closedSlots.add(key);
    }
    const previous = closedSlots.has(slot) ? undefined : openingFills.get(slot);
    // Set, not averaged: the venue's entry is the whole position's, and a
    // retried stop asks again for the same one.
    openingFills.set(slot, {
      price: entry,
      qty: params.amount ?? new Decimal(held.qty),
      at: base.now?.() ?? Date.now(),
      ...(openingFee !== undefined || previous?.fee !== undefined ? { fee: openingFee ?? previous?.fee } : {}),
    });
    closedSlots.delete(slot);
    persistOpenings();
    return () => {
      openingFills.clear();
      for (const [key, value] of before.fills) openingFills.set(key, value);
      closedSlots.clear();
      for (const key of before.closed) closedSlots.add(key);
      openDirections.clear();
      for (const [key, value] of before.directions) openDirections.set(key, value);
      slotAccounts.clear();
      for (const [key, value] of before.accounts) slotAccounts.set(key, value);
      persistOpenings();
    };
  };

  const liveGrids = () => deps.grids().filter((grid) => grid.consequence_level === "send");
  /**
   * The fills handed to the runtime, oldest first. The runtime reads them
   * several times in one pass, as it reads the paper book's; the venue's
   * queue is drained into this once.
   */
  let history: PaperFill[] = [];

  /**
   * The cancels sent per grid and not yet settled. The runtime's cancel
   * returns a count at once; a stop-out awaits these before it closes, so a
   * close never races an order still resting at the venue.
   */
  const pendingCancels = new Map<string, Promise<{ failed: number }>>();
  /** Orders a cancel went out for, so a stop-out does not ask twice. */
  const cancelSent = new Map<string, Set<string>>();
  /**
   * The runtime's withdrawals per grid. A settle it gave up on (BUG-0912) can
   * resume beside a later one's and must leave the shared state to that one.
   */
  const withdrawals = new Map<string, number>();
  const noteWithdrawal = (botId: string) => withdrawals.set(botId, (withdrawals.get(botId) ?? 0) + 1);
  /** Grids whose venue stop was refused: they open nothing until it holds. */
  const unprotected = new Set<string>();
  const protecting = new Set<string>();
  const cycles = createClientIdCycles(deps.clientCycles);
  /** Grids with a withdrawal of more than their openings waiting to settle. */
  const withdrawingAll = new Set<string>();
  // BUG-0901: the venue's limit counts every request of the uid, so a ladder
  // withdrawn at once (a stop, a trailing shift) queues like its placements.
  const throttledCancel: LiveCancelFn = (targets) => throttle.place(() => deps.cancelOrders(targets));
  const withdraw = (botId: string, leg?: "open" | "close", unsentOnly = false): number => {
    if (leg !== "open") withdrawingAll.add(botId);
    // A withdrawal of everything asks for all that rests again, so what an
    // earlier one was refused no longer counts against it (BUG-0912).
    const everything = leg === undefined && !unsentOnly;
    const asked = everything ? new Set<string>() : (cancelSent.get(botId) ?? new Set<string>());
    cancelSent.set(botId, asked);
    const targets = ownedRestingOrders(botId, deps.venue.orders(), leg).filter(
      (order) => !unsentOnly || !asked.has(order.orderId),
    );
    for (const order of targets) asked.add(order.orderId);
    const sent = withdrawOwnedOrders(botId, targets, throttledCancel, leg).then(
      (result) => ({ failed: result.failed.length }),
      // A call that threw settled nothing: every target counts as failed.
      () => ({ failed: targets.length }),
    );
    const earlier = pendingCancels.get(botId) ?? Promise.resolve({ failed: 0 });
    const before = everything ? earlier.then(() => ({ failed: 0 })) : earlier;
    pendingCancels.set(
      botId,
      Promise.all([before, sent]).then(([a, b]) => ({ failed: a.failed + b.failed })),
    );
    return targets.length;
  };

  /**
   * The grid's own positions at the venue, by side: only one the venue names
   * can carry a stop, because its endpoint addresses the position by id.
   */
  const ownPositions = (grid: GridDocument): Map<"long" | "short", string> => {
    const grids = liveGrids();
    const records = deps.records();
    const accountId = deps.accountId();
    const out = new Map<"long" | "short", string>();
    for (const position of deps.venue.positions()) {
      if (position.positionId === undefined) continue;
      if (ownerOfPosition(position, grids, records, accountId)?.id !== grid.id) continue;
      out.set(position.side, position.positionId);
    }
    return out;
  };

  /** Review #5 — exits waiting for the venue's trades to explain them. */
  const pendingExits = new Map<
    string,
    {
      gridId: string;
      side: "long" | "short";
      positionId: string;
      nextAt: number;
      reading: boolean;
      /** The grid's own closes cover what was held: the read only confirms it. */
      provisional: boolean;
    }
  >();
  /**
   * Per venue position id (N5): the size it had when last seen, and the
   * grid's own closes since. A new position starts from nothing, never from
   * the count of the one it replaced.
   */
  const lastSeenQty = new Map<string, Decimal>();
  const closedSinceSeen = new Map<string, Decimal>();
  /** A replayed close (BUG-0885) is counted once, not once per try to store it. */
  const countedCloses = new Set<string>();
  /**
   * Grids the venue closed out, with when their stop is asked for again: they
   * open nothing until the run has left the running states, so a stop that
   * did not land cannot leave a ladder laid again under a booked loss.
   */
  const closedByVenue = new Map<string, number>();
  /** BUG-0900 — a position seen smaller than its own closes explain, until it stays so. */
  const reductionSuspects = new Map<string, { gridId: string; shortfall: Decimal; since: number }>();
  /** BUG-0900 — grids halted for a reduction; they open nothing until they stop. */
  const reducedByVenue = new Set<string>();
  const exitUnexplained = (gridId: string): boolean =>
    closedByVenue.has(gridId) ||
    reducedByVenue.has(gridId) ||
    [...pendingExits.values()].some((exit) => exit.gridId === gridId && !exit.provisional);

  const notePositions = (grid: GridDocument): void => {
    // N6: an owed or unread book names positions that may be gone; adopting
    // them would persist stale ids and misread the next exit.
    if (deps.venue.needsReconcile() || deps.venue.bookUnreadable()) return;
    let changed = false;
    for (const [side, positionId] of ownPositions(grid)) {
      const key = `${grid.id}:${side}`;
      // N4: a different id on a known side is adopted by `watchExits`, after
      // the old position's exit has been opened — never over it here.
      if (!knownPositionIds.has(key)) {
        knownPositionIds.set(key, positionId);
        changed = true;
      }
      if (knownPositionIds.get(key) !== positionId) continue;
      const qty = deps.venue.positions().find((p) => p.positionId === positionId)?.qty;
      if (qty === undefined) continue;
      const seen = new Decimal(qty);
      const before = lastSeenQty.get(positionId);
      if (before !== undefined && seen.lt(before)) {
        // What the grid's own closes since the last read explain is no reduction.
        const shortfall = before.minus(closedSinceSeen.get(positionId) ?? 0).minus(seen);
        if (shortfall.gt(0) && !reductionSuspects.has(positionId)) {
          reductionSuspects.set(positionId, { gridId: grid.id, shortfall, since: clock() });
        }
      } else if (before !== undefined && seen.gt(before)) {
        // The position grew back (a lagging read, or an opening): nothing was taken.
        reductionSuspects.delete(positionId);
      }
      if (!lastSeenQty.get(positionId)?.eq(seen)) {
        lastSeenQty.set(positionId, seen);
        closedSinceSeen.set(positionId, new Decimal(0));
      }
    }
    if (changed) persistOpenings();
  };

  /** FEAT-0904 — one share check per run's position: running, or when it may run again. */
  const fundingChecks = new Map<
    string,
    { gridId: string; positionId: string; amount: string; failures: number; nextAt: number | "reading" }
  >();
  /** Notes are per grid: two grids can have held the same venue position id. */
  const noteKey = (gridId: string, positionId: string) => `${gridId}:${positionId}`;
  /**
   * An ended run is read a bounded number of times per app start: the history
   * budget is shared with the exit reads. The figure then stays incomplete.
   */
  // `over` is read when the request starts: a record unreadable when it
  // settles neither caps a running run nor uncaps an ended one.
  const givenUp = (over: boolean, attempts: number): boolean => over && attempts >= FUNDING_ENDED_ATTEMPTS;
  const runOver = (gridId: string) => deps.records()[gridId]?.status === "closed";
  /** Positions of ended runs that the read before this one still listed. */
  let listedAfterEnd = new Set<string>();

  /**
   * FEAT-0904 — the funding is the whole position's. A position that holds a
   * trade the grid did not make is shared, and its figure is not the grid's.
   * Asked again whenever the venue's figure moves. A failing check backs off;
   * a trade list too long to read waits for the next figure, so it does not
   * spend the trade-history rate limit the exit reads need.
   */
  const checkFundingShare = (grid: GridDocument, positionId: string, side: "long" | "short", amount: string) => {
    const read = deps.readPositionTrades;
    const key = noteKey(grid.id, positionId);
    const last = fundingChecks.get(key);
    if (read === undefined || last?.nextAt === "reading") return;
    const same = last?.amount === amount ? last : undefined;
    if (same !== undefined && clock() < (same.nextAt as number)) return;
    const failures = same?.failures ?? 0;
    const over = runOver(grid.id);
    fundingChecks.set(key, { gridId: grid.id, positionId, amount, failures, nextAt: "reading" });
    const retry = (e?: unknown) => {
      const unbounded = e instanceof Error && e.message === "trades-unbounded";
      const wait = Math.min(EXIT_RETRY_MS * 2 ** failures, FUNDING_RETRY_MAX_MS);
      fundingChecks.set(key, {
        gridId: grid.id,
        positionId,
        amount,
        failures: failures + 1,
        nextAt: unbounded || givenUp(over, failures + 1) ? Number.POSITIVE_INFINITY : clock() + wait,
      });
      if (e !== undefined && failures === 0) {
        logger.warn("alerts", `[LiveGrid] Funding of position ${positionId} stays unknown`, e);
      }
    };
    void answeredWithin(() => read(positionId, side), FUNDING_CHECK_TIMEOUT_MS)
      .then((trades) => {
        const openSide = side === "long" ? "BUY" : "SELL";
        const opens = trades.filter((t) => t.side === openSide);
        const current = deps.records()[grid.id]?.funding;
        const entry = current?.[positionId];
        // A list without the opening trade lags behind the position.
        if (opens.length === 0 || current === undefined || entry === undefined) return retry();
        const foreign = opens.some(
          (t) => t.clientId === undefined || gridClientIdOf(t.clientId)?.gridId !== grid.id,
        );
        // A list can lag a just-filled add and still hold older openings. Only
        // opens less closes equal to the position (none when it is gone) show
        // that nothing is missing; a foreign opening needs no such proof.
        const net = trades.reduce(
          (sum, t) => (t.side === openSide ? sum.plus(t.qty) : sum.minus(t.qty)),
          new Decimal(0),
        );
        const held = deps.venue.positions().find((p) => p.positionId === positionId)?.qty ?? 0;
        // The figure moved while the trades were read: the next pass asks again.
        if (!foreign && entry.amount !== amount) return void fundingChecks.delete(key);
        if (!foreign && !net.eq(held)) return retry();
        deps.writeFunding?.(grid.id, {
          ...current,
          [positionId]: { ...entry, verified: amount, ...(foreign ? { shared: true } : {}) },
        });
        fundingChecks.delete(key);
      })
      .catch(retry);
  };

  /** FEAT-0904 — per closed position: the figure awaiting a second read, and when. */
  const finalReads = new Map<
    string,
    { gridId: string; positionId: string; candidate?: string; failures: number; ended: number; nextAt: number }
  >();
  /** One history read at a time: they share the venue's per-account rate limit. */
  let readingFinal = false;

  /**
   * FEAT-0904 — nothing noted outlives its figure on the record: gone with a
   * new run, an arming or a deletion. A stopped run keeps its figures and is
   * still read. A running share check keeps its guard until it settles or
   * times out.
   */
  const forgetDroppedFunding = (known?: ReturnType<typeof deps.records>): void => {
    if (finalReads.size === 0 && fundingChecks.size === 0) return;
    // A cleanup for a display figure: it must not stop the pass it runs in.
    try {
      const records = known ?? deps.records();
      const dropped = (note: { gridId: string; positionId: string }) =>
        records[note.gridId]?.funding?.[note.positionId] === undefined;
      for (const [key, note] of finalReads) {
        if (dropped(note)) finalReads.delete(key);
      }
      for (const [key, note] of fundingChecks) {
        if (note.nextAt !== "reading" && dropped(note)) fundingChecks.delete(key);
      }
    } catch (e) {
      logger.warn("alerts", "[LiveGrid] Funding notes of ended runs could not be dropped", e);
    }
  };

  /**
   * FEAT-0904 — a closed position's last sample can predate a settlement, so the
   * history is asked. Whether its row is already complete when the position
   * disappears is not documented: a figure counts once a later read repeats it.
   * It is then checked against the trades of the position's whole life.
   */
  const readFinalFunding = (grid: GridDocument, positionId: string, side: "long" | "short") => {
    const read = deps.readClosedFunding;
    const key = noteKey(grid.id, positionId);
    const last = finalReads.get(key);
    if (read === undefined || readingFinal || (last !== undefined && clock() < last.nextAt)) return;
    const failures = last?.failures ?? 0;
    const record = deps.records()[grid.id];
    const over = record?.status === "closed";
    // Reads made after the end, whatever they answered: a figure that keeps
    // changing must not be asked for forever either.
    const ended = over ? (last?.ended ?? 0) + 1 : 0;
    const later = (wait: number) => (givenUp(over, ended) ? Number.POSITIVE_INFINITY : clock() + wait);
    readingFinal = true;
    const retry = (e?: unknown) => {
      const wait = Math.min(EXIT_RETRY_MS * 2 ** failures, FUNDING_RETRY_MAX_MS);
      finalReads.set(key, {
        gridId: grid.id,
        positionId,
        candidate: last?.candidate,
        failures: failures + 1,
        ended,
        nextAt: later(wait),
      });
      if (e !== undefined && failures === 0) {
        logger.warn("alerts", `[LiveGrid] Final funding of position ${positionId} could not be read`, e);
      }
    };
    // The flag blocks every other position, so no read may keep it for good.
    const expected = { side, since: record?.startedAt, ...(over ? { until: record?.endedAt } : {}) };
    void answeredWithin(() => read(positionId, expected), FUNDING_READ_TIMEOUT_MS)
      .then((amount) => {
        if (amount === undefined) return retry();
        const record = deps.records()[grid.id];
        const entry = record?.funding?.[positionId];
        // Armed or started anew meanwhile: not this run's any more.
        if (record?.funding === undefined || entry === undefined) {
          return void finalReads.delete(key);
        }
        if (!needsFinalFunding(entry)) {
          if (entry.final || entry.shared || entry.leftOpen) return void finalReads.delete(key);
          // Listed again for now: the reads already made still count.
          return void finalReads.set(key, {
            gridId: grid.id,
            positionId,
            failures: 0,
            ended,
            nextAt: later(FUNDING_CONFIRM_MS),
          });
        }
        if (last?.candidate !== amount) {
          finalReads.set(key, {
            gridId: grid.id,
            positionId,
            candidate: amount,
            failures: 0,
            ended,
            nextAt: later(FUNDING_CONFIRM_MS),
          });
          return;
        }
        const { verified: _stale, ...rest } = entry;
        deps.writeFunding?.(grid.id, { ...record.funding, [positionId]: { ...rest, amount, final: true } });
        finalReads.delete(key);
      })
      .catch(retry)
      .finally(() => {
        readingFinal = false;
      });
  };

  /** FEAT-0904 — keeps the run's funding per position as the venue last stated it. */
  const noteFunding = (grid: GridDocument): void => {
    // A display figure: whatever fails here must not stop the money pass.
    try {
      const record = deps.records()[grid.id];
      if (record?.funding === undefined || !LIVE_GRID_RUNNING.has(record.status)) return;
      if (deps.venue.needsReconcile() || deps.venue.bookUnreadable()) return;
      const held = [...ownPositions(grid)].map(([side, positionId]) => ({
        positionId,
        side,
        funding: deps.venue.positions().find((p) => p.positionId === positionId)?.funding,
      }));
      recordFunding(grid, record.funding, sampleGridFunding(record.funding, held));
    } catch (e) {
      logger.error("alerts", `[LiveGrid] Funding of grid ${grid.id} could not be recorded`, e);
    }
  };

  /** FEAT-0904 — stores a sample and asks for what its figures still lack. */
  const recordFunding = (grid: GridDocument, previous: GridFundingMap, next: GridFundingMap): void => {
    if (JSON.stringify(next) !== JSON.stringify(previous)) deps.writeFunding?.(grid.id, next);
    for (const [positionId, entry] of Object.entries(next)) {
      if (needsFundingCheck(entry)) checkFundingShare(grid, positionId, entry.side, entry.amount!);
      // Still listed by the venue means not closed, whatever the grid holds.
      if (needsFinalFunding(entry) && !deps.venue.positions().some((p) => p.positionId === positionId)) {
        readFinalFunding(grid, positionId, entry.side);
      }
    }
  };

  /**
   * FEAT-0904 — a close that also ends the run (its stop, a venue stop, a
   * liquidation, a close by hand) leaves the final figure unread. A position
   * the venue still lists keeps its last figure and is never finalised.
   */
  const settleEndedFunding = (): void => {
    if (!active()) return;
    // A display figure: whatever fails here must not stop the beat.
    try {
      // Rebuilt by every pass, so nothing from a skipped one, another account
      // or an earlier run counts as "listed the read before".
      const before = listedAfterEnd;
      listedAfterEnd = new Set();
      if (deps.venue.needsReconcile() || deps.venue.bookUnreadable()) return;
      const account = deps.accountId();
      const records = deps.records();
      for (const grid of liveGrids()) {
        const record = records[grid.id];
        if (record?.status !== "closed" || record.funding === undefined) continue;
        // The history is per account: another one would not list the position.
        // Without its end, no row could be told from a later one.
        if (record.liveAccountId !== account || record.endedAt === undefined) continue;
        const listed = new Set(deps.venue.positions().flatMap((p) => p.positionId ?? []));
        const open = Object.keys(record.funding).filter((id) => listed.has(id));
        const stayed = new Set(open.filter((id) => before.has(noteKey(grid.id, id))));
        for (const id of open) listedAfterEnd.add(noteKey(grid.id, id));
        recordFunding(grid, record.funding, endGridFunding(record.funding, listed, stayed));
      }
    } catch (e) {
      logger.error("alerts", "[LiveGrid] Funding of ended runs could not be read", e);
    }
  };

  /**
   * Review #5 — books an exit the grid did not make (the venue's stop, a
   * liquidation, a close by hand). Only once the venue's trades cover the
   * whole position: a trade list that lags would otherwise read the stop as
   * absent, and the grid would lay its ladder again under a loss nobody saw.
   */
  const explainExit = async (grid: GridDocument, side: "long" | "short", positionId: string) => {
    const read = deps.readPositionTrades;
    if (read === undefined) return "explained" as const;
    const trades = await read(positionId, side);
    const openSide = side === "long" ? "BUY" : "SELL";
    const opens = trades.filter((t) => t.side === openSide);
    const closes = trades.filter((t) => t.side !== openSide);
    const opened = tradesSummary(opens);
    const closed = tradesSummary(closes);
    if (opened === null || closed === null || closed.qty.lt(opened.qty)) return "pending" as const;
    const external = closes.filter(
      (t) => t.clientId === undefined || gridClientIdOf(t.clientId)?.gridId !== grid.id,
    );
    const exit = tradesSummary(external);
    if (exit === null) return "explained" as const;
    const id = `live:exit:${positionId}`;
    if (!deps.journal.has(id)) {
      const last = external.reduce((a, b) => (b.at >= a.at ? b : a));
      const added = deps.journal.addEntry(
        liveGridJournalEntry({
          id,
          fill: {
            gridId: grid.id,
            slotIndex: gridExitSlot(side),
            leg: "close",
            side: openSide === "BUY" ? "SELL" : "BUY",
            orderId: last.orderId,
            qty: exit.qty,
            price: exit.price,
            at: exit.at,
            fee: exit.fee,
          },
          grid,
          direction: side,
          accountId: deps.accountId(),
          accountSize: deps.accountSize(),
          fee: exit.fee,
          venuePositionId: positionId,
          strategyHash: deps.strategyHash(grid),
          stopPrice: null,
          opening: {
            price: opened.price,
            qty: opened.qty,
            at: Math.min(...opens.map((t) => t.at)),
            fee: opened.fee,
          },
        }),
      );
      if (!added) return "pending" as const;
    }
    // Settled only once stored: a restore or a failing device keeps it open.
    if (!deps.journal.persist()) return "pending" as const;
    return "external" as const;
  };

  const settleExit = (key: string, grid: GridDocument, outcome: "explained" | "external") => {
    const exit = pendingExits.get(key);
    pendingExits.delete(key);
    if (exit !== undefined) {
      const sideKey = `${exit.gridId}:${exit.side}`;
      if (knownPositionIds.get(sideKey) === exit.positionId) knownPositionIds.delete(sideKey);
      lastSeenQty.delete(exit.positionId);
      closedSinceSeen.delete(exit.positionId);
    }
    if (outcome === "external" && exit !== undefined) {
      // N14: the side holds nothing now; its stop is no longer awaited.
      openedSides.get(grid.id)?.delete(exit.side);
      leftOpen.delete(`${grid.id}:${exit.side}`);
      // The slots this position grew from are closed with it: their own
      // closes never come.
      for (const slot of openingFills.keys()) {
        if (gridOfSlot(slot) !== grid.id || openDirections.get(slot) !== exit.side) continue;
        closedSlots.add(slot);
        completeOpeningRows(slot);
      }
    }
    persistOpenings();
    if (outcome === "external") {
      logger.warn("alerts", `[LiveGrid] The venue closed grid ${grid.id}'s ${exit?.side} position; stopping it`);
      closedByVenue.set(grid.id, clock() + EXIT_RETRY_MS);
      deps.onExternalExit?.(grid.id);
    }
  };

  /**
   * Review #5 — a position the grid held that the venue no longer lists. Only
   * a current book can say so: an unread one would read every position as gone.
   */
  const watchExits = (grid: GridDocument): void => {
    const status = deps.records()[grid.id]?.status;
    if (status === undefined || !LIVE_GRID_RUNNING.has(status)) {
      // A stopped grid hands its positions back; nothing of it is watched.
      for (const side of ["long", "short"] as const) knownPositionIds.delete(`${grid.id}:${side}`);
      for (const [key, exit] of [...pendingExits]) if (exit.gridId === grid.id) pendingExits.delete(key);
      closedByVenue.delete(grid.id);
      reducedByVenue.delete(grid.id);
      for (const [id, suspect] of [...reductionSuspects]) if (suspect.gridId === grid.id) reductionSuspects.delete(id);
      // N14: a later run starts with no side awaiting a stop and none refused.
      openedSides.delete(grid.id);
      unprotected.delete(grid.id);
      positionAsks.delete(grid.id);
      stopless.delete(grid.id);
      forgetStops(grid.id);
      forgetLeftOpen(grid.id);
      return;
    }
    const askAgainAt = closedByVenue.get(grid.id);
    if (askAgainAt !== undefined && clock() >= askAgainAt) {
      closedByVenue.set(grid.id, clock() + EXIT_RETRY_MS);
      deps.onExternalExit?.(grid.id);
    }
    if (deps.venue.needsReconcile() || deps.venue.bookUnreadable()) return;
    const current = ownPositions(grid);
    const now = clock();
    let adopted = false;
    for (const side of ["long", "short"] as const) {
      const sideKey = `${grid.id}:${side}`;
      const currentId = current.get(side);
      // A position the venue lists again was never gone.
      for (const [key, exit] of [...pendingExits]) {
        if (exit.gridId !== grid.id || exit.side !== side || exit.positionId !== currentId) continue;
        pendingExits.delete(key);
        knownPositionIds.set(sideKey, exit.positionId);
      }
      const known = knownPositionIds.get(sideKey);
      if (known === undefined || currentId === known) continue;
      const held = lastSeenQty.get(known);
      const provisional = held !== undefined && (closedSinceSeen.get(known) ?? new Decimal(0)).gte(held);
      const exitKey = `${sideKey}:${known}`;
      if (!pendingExits.has(exitKey)) {
        pendingExits.set(exitKey, { gridId: grid.id, side, positionId: known, nextAt: now, reading: false, provisional });
      }
      // N4: the side's new position (if any) is watched from here on, with
      // its own counts; the old one stays pending until its trades explain it.
      if (currentId === undefined) knownPositionIds.delete(sideKey);
      else knownPositionIds.set(sideKey, currentId);
      adopted = true;
    }
    if (adopted) persistOpenings();
    for (const [positionId, suspect] of [...reductionSuspects]) {
      if (suspect.gridId !== grid.id) continue;
      const stillShort = suspect.shortfall.minus(closedSinceSeen.get(positionId) ?? 0);
      if (!stillShort.gt(0) || ![...current.values()].includes(positionId)) {
        reductionSuspects.delete(positionId);
        continue;
      }
      if (now - suspect.since < REDUCTION_CONFIRM_MS) continue;
      reductionSuspects.delete(positionId);
      reducedByVenue.add(grid.id);
      logger.error(
        "alerts",
        `[LiveGrid] The venue reduced position ${positionId} of grid ${grid.id} by ${stillShort.toString()} with no fill of the grid's own; halting it`,
      );
      deps.onPositionReduced?.(grid.id);
    }
    for (const [exitKey, exit] of [...pendingExits]) {
      if (exit.gridId !== grid.id || exit.reading || now < exit.nextAt) continue;
      exit.reading = true;
      void explainExit(grid, exit.side, exit.positionId)
        .then(
          (outcome) => {
            if (outcome === "pending") exit.nextAt = clock() + EXIT_RETRY_MS;
            else settleExit(exitKey, grid, outcome);
          },
          (e) => {
            logger.warn("alerts", `[LiveGrid] The trades of position ${exit.positionId} could not be read`, e);
            exit.nextAt = clock() + EXIT_RETRY_MS;
          },
        )
        .finally(() => {
          exit.reading = false;
        });
    }
  };

  /** Sides that filled an opening since their position last carried a stop. */
  const openedSides = new Map<string, Set<"long" | "short">>();
  /**
   * What the grid's own fills left open per `grid:side`, never below zero. A
   * slot counts as closed from its first partial close, so slots alone do not
   * say that a side holds nothing (BUG-1037).
   */
  const leftOpen = new Map<string, Decimal>();
  const forgetLeftOpen = (gridId: string): void => {
    for (const side of ["long", "short"] as const) {
      leftOpen.delete(`${gridId}:${side}`);
      replayedPositions.delete(`${gridId}:${side}`);
    }
  };
  /**
   * The position per `grid:side` whose fills were handed over again, null until
   * the venue lists it: it may have had a stop before the restart (BUG-1039).
   */
  const replayedPositions = new Map<string, string | null>();

  /**
   * Decision 5 — every position the grid holds carries the venue's stop. It
   * is decided by the position the venue names, not by a fill, so a position
   * found after a reload is covered as well. A refusal is not swallowed: the
   * grid's openings are withdrawn and refused until a later read places the
   * stop, so no position grows unprotected. A fill whose position the venue
   * does not name yet holds new openings without withdrawing anything: that
   * is the channel's lag, not a refusal.
   */
  /**
   * N13 — a venue stop at the symbol's tick, as the venue will hold it: a
   * long's up and a short's down, toward the position, so rounding never
   * widens the loss. Unknown tick: the price as computed.
   */
  const atTick = (grid: GridDocument, side: "long" | "short", price: Decimal): Decimal => {
    const step = base.symbolSteps?.(grid.symbol)?.priceStep;
    if (step === undefined || !step.isFinite() || !step.gt(0)) {
      // A venue switch leaves no step until the new read lands (BUG-0961).
      // The stop still goes out — protection first — but an off-grid price is
      // then the venue's answer, so say why it was not rounded.
      if (step === undefined) {
        logger.debug(
          "alerts",
          `[LiveGrid] No price step for ${grid.symbol}; the stop goes out unrounded`,
        );
      }
      return price;
    }
    const ticks = price.div(step);
    return (side === "long" ? ticks.ceil() : ticks.floor()).times(step);
  };

  /** Where the grid wants its stop on a side now, as the venue would hold it. */
  const wantedStop = (grid: GridDocument, side: "long" | "short"): Decimal | undefined => {
    const range = deps.rangeStops?.(grid.id);
    const stop = liveGridVenueStops(grid, range?.stop, range?.upperStop).find((s) => s.side === side);
    return stop === undefined ? undefined : atTick(grid, side, stop.price);
  };

  /** FEAT-1052 — per grid, the sides whose position has no stop at the venue. */
  const stopless = new Map<
    string,
    Map<"long" | "short", { positionId: string | null; since: number; refused: boolean }>
  >();
  const noteStopless = (
    gridId: string,
    sides: readonly ("long" | "short")[],
    positions: ReadonlyMap<"long" | "short", string>,
  ): void => {
    const before = stopless.get(gridId);
    const after = new Map(
      sides.map((side) => {
        const positionId = positions.get(side) ?? null;
        const known = before?.get(side);
        // Another position on the side starts over. One the venue only now
        // lists, or leaves out for a moment, keeps the age of the wait for it.
        const same = positionId === null || known?.positionId === null || known?.positionId === positionId;
        const held = same ? known : undefined;
        return [side, { positionId, since: held?.since ?? clock(), refused: held?.refused ?? false }] as const;
      }),
    );
    if (after.size > 0) stopless.set(gridId, after);
    else stopless.delete(gridId);
  };

  /** When each grid's position may be asked for again. */
  const positionAsks = new Map<string, number>();
  /**
   * BUG-1037 — a stop could not be placed: its position or that position's
   * entry price is unknown, or the venue refused it, maybe because the position
   * held here is not the one it holds. Nothing else would read it again, so the
   * grid would try against the same state for as long as it lasts.
   */
  const askForPosition = (gridId: string, graceMs: number): void => {
    const next = positionAsks.get(gridId);
    if (next === undefined && graceMs > 0) {
      positionAsks.set(gridId, clock() + graceMs);
      return;
    }
    if (next !== undefined && clock() < next) return;
    positionAsks.set(gridId, clock() + POSITION_ASK_MS);
    deps.readPositionsSoon?.();
  };

  const protect = (grid: GridDocument): void => {
    if (protecting.has(grid.id)) return;
    // N6: an owed book's positions may be gone or replaced; a stop placed on
    // them addresses the wrong position. The next current read places it.
    if (deps.venue.needsReconcile() || deps.venue.bookUnreadable()) return;
    verifyStops(grid);
    const placedStops = stopsPlaced.get(grid.id) ?? new Map<"long" | "short", HeldStop>();
    stopsPlaced.set(grid.id, placedStops);
    const positions = ownPositions(grid);
    const memoryOf = (side: "long" | "short", positionId: string) => stopMemory(grid.id, side, positionId);
    for (const [side, id] of positions) {
      if (replayedPositions.get(`${grid.id}:${side}`) === null) replayedPositions.set(`${grid.id}:${side}`, id);
    }
    /** Another position took the side while its stop was on the way. */
    const replaced = (side: "long" | "short") => {
      const now = ownPositions(grid).get(side);
      return now !== undefined && now !== positions.get(side);
    };
    const heldBack = () => [...positions].some(([side, id]) => memoryOf(side, id).state !== undefined);
    const opened = openedSides.get(grid.id) ?? new Set<"long" | "short">();
    openedSides.set(grid.id, opened);
    // The grid closed it again before a stop went on: nothing is left to protect.
    for (const side of [...opened]) {
      const left = leftOpen.get(`${grid.id}:${side}`);
      if (!positions.has(side) && !holdsSide(grid.id, side) && !left?.gt(0)) opened.delete(side);
    }
    const range = deps.rangeStops?.(grid.id);
    const wanted = liveGridVenueStops(grid, range?.stop, range?.upperStop);
    const priced = new Set(wanted.map((s) => s.side));
    // A stop holds only for the position it went on and at the price it went
    // at. A position gone — or replaced by a new one between two reads — took
    // its stop with it; a stop the run has moved since must move at the venue.
    const placed = new Set<"long" | "short">();
    for (const [side, held] of [...placedStops]) {
      if (positions.get(side) !== held.positionId) {
        placedStops.delete(side);
        continue;
      }
      const want = wanted.find((stop) => stop.side === side);
      if (want === undefined) continue;
      const price = atTick(grid, side, want.price);
      // The trader's closer stop holds until the grid's own is the closer one.
      if (held.own ? price.eq(held.price) : atLeastAsTight(side, held.price, price)) placed.add(side);
    }
    // Held, but no stop price to put at the venue: the position stays, the
    // grid adds nothing to it until a stop can be named.
    const unpriced = [...positions.keys()].filter((side) => !priced.has(side));
    const unnamed = [...opened].filter((side) => !positions.has(side));
    const awaiting = [...unnamed, ...unpriced];
    const missing = missingVenueStops(grid, placed, range?.stop, range?.upperStop).filter((stop) =>
      positions.has(stop.side),
    );
    const due = missing.filter((stop) => {
      const retryAt = memoryOf(stop.side, positions.get(stop.side)!).retryAt;
      return retryAt === undefined || clock() >= retryAt;
    });
    // A stop the run has moved still rests at its old price: not without one.
    // Neither is one the mark has passed, nor a plan nobody could read.
    const mayRest = (side: "long" | "short") => {
      const positionId = positions.get(side);
      return placedStops.has(side) || (positionId !== undefined && memoryOf(side, positionId).state !== undefined);
    };
    noteStopless(
      grid.id,
      [...awaiting, ...missing.map((stop) => stop.side)].filter((side) => !mayRest(side)),
      positions,
    );
    if (due.length === 0) {
      if (awaiting.length > 0 || missing.length > 0 || heldBack()) unprotected.add(grid.id);
      else unprotected.delete(grid.id);
      if (unnamed.length > 0) askForPosition(grid.id, POSITION_PUSH_GRACE_MS);
      else positionAsks.delete(grid.id);
      return;
    }
    protecting.add(grid.id);
    const refuse = (sides: readonly string[]) => {
      logger.error(
        "alerts",
        `[LiveGrid] The venue refused the stop of grid ${grid.id} (${sides.join(", ")}); openings halted`,
      );
      unprotected.add(grid.id);
      withdraw(grid.id, "open");
      askForPosition(grid.id, 0);
      for (const [side, entry] of stopless.get(grid.id) ?? []) {
        if (sides.includes(side) || sides.includes("unknown")) entry.refused = true;
      }
    };
    // A side without a position is left out here, not failed: there is
    // nothing at the venue to put its stop on yet.
    const skip = new Set(
      (["long", "short"] as const).filter((side) => !due.some((stop) => stop.side === side)),
    );
    void ensureVenueStops(
      grid,
      skip,
      async (stop) => {
        const positionId = positions.get(stop.side);
        if (positionId === undefined) throw new Error("venue-position-unknown");
        // N1: the gate checks a stop against its position's entry; without
        // one the stop is unsendable, and is refused here, visibly.
        const position = deps.venue.positions().find((p) => p.positionId === positionId);
        const entry = position?.entryPrice;
        const entryPrice = entry === undefined || entry === "" ? null : new Decimal(entry);
        if (entryPrice === null || !entryPrice.isFinite() || !entryPrice.gt(0)) {
          throw new Error("venue-position-entry-unknown");
        }
        const price = atTick(grid, stop.side, stop.price);
        const { side } = stop;
        const memory = memoryOf(side, positionId);
        const sideKey = `${grid.id}:${side}`;
        const fresh = opened.has(side) && replayedPositions.get(sideKey) !== positionId;
        // All of it filled in this session and no stop has rested on it yet.
        const first =
          fresh &&
          !memory.hadStop &&
          (leftOpen.get(sideKey)?.gte(position?.qty ?? "Infinity") ?? false);
        const ask: LivePositionStop = {
          symbol: grid.symbol,
          positionId,
          side,
          price,
          entryPrice,
          botId: grid.id,
          mark: () => base.markPrice(grid.symbol),
          own: memory.sent,
          first,
          // Nothing is placed on an owed book: the position was read since.
          restorePassed: memory.passedAt !== undefined && clock() - memory.passedAt >= POSITION_ASK_MS,
        };
        const held = await deps.placePositionStop(ask).catch((e: unknown) => {
          // The plan was read, and the venue refused what it lacks.
          if (memory.state === "unread") memory.state = undefined;
          memory.refusals = (memory.refusals ?? 0) + 1;
          memory.retryAt = memory.refusals > STOP_QUICK_RETRIES ? clock() + POSITION_ASK_MS : undefined;
          throw e;
        });
        // What was learned is of a position or a run that is gone; the one
        // there now still awaits its own stop.
        if (stopMemories.get(sideKey) !== memory || replaced(side)) return;
        memory.refusals = undefined;
        memory.retryAt = undefined;
        if (held.kind === "unread" || held.kind === "passed") {
          logger.warn("alerts", `[LiveGrid] The ${side} stop of grid ${grid.id} was left as it is: ${held.kind}`);
          noteStopState(grid.id, memory, held.kind);
          memory.retryAt = clock() + POSITION_ASK_MS;
          if (held.kind === "passed") {
            memory.passedAt ??= clock();
            positionAsks.delete(grid.id);
            askForPosition(grid.id, 0);
          }
          return;
        }
        if (held.kind === "sent") {
          const from = held.previous ?? null;
          // A first stop changes nothing; every other one is named.
          if (from !== null || memory.hadStop || !fresh) memory.changed = { from, to: price };
          if (held.takeProfitMayBeLost) memory.takeProfitMayBeLost = true;
          // The price as sent: the venue's echo is compared with this one.
          memory.sent = price;
        }
        noteStopState(grid.id, memory, held.kind === "kept" ? HELD_BACK_BY[held.verdict] : undefined);
        memory.hadStop = true;
        placedStops.set(side, {
          positionId,
          price: held.kind === "kept" ? held.price : price,
          own: held.kind === "sent" || held.verdict === "own",
          // Sent unread, it may have taken a take-profit with it: look soon.
          checkedAt: held.kind === "sent" && held.takeProfitMayBeLost ? checkSoon() : clock(),
        });
        opened.delete(side);
        stopless.get(grid.id)?.delete(side);
      },
      range?.stop,
      range?.upperStop,
    )
      .then(
        (result) => {
          if (result.failed.length > 0) refuse(result.failed);
          else if (
            awaiting.length > 0 ||
            due.length < missing.length ||
            due.some((stop) => replaced(stop.side)) ||
            heldBack()
          ) {
            unprotected.add(grid.id);
          }
          else unprotected.delete(grid.id);
        },
        () => refuse(["unknown"]),
      )
      .finally(() => protecting.delete(grid.id));
  };

  const holdsSide = (gridId: string, side: "long" | "short"): boolean =>
    [...openingFills.keys()].some(
      (slot) => gridOfSlot(slot) === gridId && !closedSlots.has(slot) && openDirections.get(slot) === side,
    );

  /**
   * Drops what was seen of the grid's venue positions: ids, exits, stops. A
   * side with an opening still in use keeps its position, so its exit is found.
   */
  const forgetVenueState = (gridId: string): void => {
    for (const side of ["long", "short"] as const) {
      if (holdsSide(gridId, side)) continue;
      knownPositionIds.delete(`${gridId}:${side}`);
      for (const [key, exit] of [...pendingExits]) {
        if (exit.gridId === gridId && exit.side === side) pendingExits.delete(key);
      }
    }
    closedByVenue.delete(gridId);
    openedSides.delete(gridId);
    unprotected.delete(gridId);
    positionAsks.delete(gridId);
    stopless.delete(gridId);
    forgetStops(gridId);
    forgetLeftOpen(gridId);
  };
  /**
   * BUG-0888 — makes the grid's opening state that of `account`: another
   * account's slots are set aside and this one's come back. Without this a
   * close would be priced off an opening the other account holds. `rebound`:
   * the grid's binding changed, also with no opening to set aside.
   */
  const useOpeningsOf = (gridId: string, account: string, rebound = false): void => {
    let moved = false;
    for (const [slot, fill] of [...openingFills]) {
      const owner = slotAccounts.get(slot);
      const direction = openDirections.get(slot);
      if (gridOfSlot(slot) !== gridId || owner === undefined || owner === account) continue;
      if (direction === undefined) continue;
      park(owner, slot, {
        direction,
        fill,
        closed: closedSlots.has(slot),
        rows: openingRows.get(slot),
        positionId: closedSlots.has(slot) ? undefined : positionOfSide(gridId, direction),
      });
      for (const map of [openingFills, openDirections, openingRows, slotAccounts]) map.delete(slot);
      closedSlots.delete(slot);
      moved = true;
    }
    if (rebound) moved = true;
    // Only now: the slots set aside took their position with them.
    if (moved) forgetVenueState(gridId);
    for (const [slot, state] of [...(parked.get(account) ?? [])]) {
      if (gridOfSlot(slot) !== gridId) continue;
      parked.get(account)?.delete(slot);
      slotAccounts.set(slot, account);
      openingFills.set(slot, state.fill);
      openDirections.set(slot, state.direction);
      if (state.rows !== undefined) openingRows.set(slot, state.rows);
      if (state.closed) closedSlots.add(slot);
      else if (state.positionId !== undefined) knownPositionIds.set(`${gridId}:${state.direction}`, state.positionId);
      moved = true;
    }
    if (moved) persistOpenings();
  };
  /** Names the owner of the grid's slots stored before openings carried one. */
  const claimOpenings = (gridId: string, account: string): void => {
    for (const slot of openingFills.keys()) {
      if (gridOfSlot(slot) === gridId && !slotAccounts.has(slot)) slotAccounts.set(slot, account);
    }
  };

  /** BUG-0885 — the queued copy goes only once the journal holds the fill. */
  const settleIfStored = (fill: LiveSlotFill): boolean => {
    const stored = deps.journal.persist();
    if (stored) deps.venue.settleFill(fill);
    return stored;
  };
  /**
   * Marks the rows of closed slots complete and, once the journal holds the
   * close, forgets them.
   */
  const settleClose = (fill: LiveSlotFill, slots: readonly string[]): boolean => {
    const stored = settleIfStored(fill);
    if (stored && slots.length > 0) {
      for (const slot of slots) openingRows.delete(slot);
      persistOpenings();
    }
    return stored;
  };
  /**
   * Journals one drained fill under `account` and settles it once the journal
   * is on the device; `null` when the journal already held it.
   */
  const bookFill = (grid: GridDocument, fill: LiveSlotFill, account: { id: string; size: Decimal }) => {
    useOpeningsOf(grid.id, account.id);
    const knownId = liveFillId(fill);
    // Booked before a reload: neither the journal nor the runtime may see it
    // twice — the runtime would lay its counter-order again.
    if (knownId !== null && deps.journal.has(knownId)) {
      // The journal got the close by a later save: its rows close now.
      const retained =
        fill.leg === "close"
          ? [...openingRows.keys()].filter((slot) => gridOfSlot(slot) === grid.id && closedSlots.has(slot))
          : [];
      retained.forEach(markRowsComplete);
      settleClose(fill, retained);
      return null;
    }
    const id = knownId ?? deps.nextJournalId();
    const slot = `${fill.gridId}:${fill.slotIndex}`;
    // The venue's own fee; unnamed, an estimate at the account's taker
    // rate — a cost left out would shrink the day's loss.
    const fee = fill.fee ?? fill.qty.times(fill.price).times(deps.liveFeeRate());
    // BUG-0885: a replay after a journal that could not be stored finds
    // its part already in the stored opening. The row's id goes in with
    // the size, in one write, so neither is stored without the other.
    if (fill.leg === "open" && !openingRows.get(slot)?.includes(String(id))) {
      openingRows.set(slot, [...(openingRows.get(slot) ?? []), String(id)]);
      slotAccounts.set(slot, account.id);
      rememberOpening(slot, directionOfOpen(fill, grid), { price: fill.price, qty: fill.qty, at: fill.at, fee });
    }
    const direction = openDirections.get(slot) ?? (grid.side === "neutral" ? "long" : grid.side);
    const opening = fill.leg === "close" ? openingFills.get(slot) : undefined;
    /** Slots whose rows this close completed; forgotten once that is stored. */
    const closedRows: string[] = [];
    if (fill.leg === "close") {
      closedSlots.add(slot);
      markRowsComplete(slot);
      closedRows.push(slot);
      // The exit slot itself has no rows: a stop-out's close whose answer
      // was lost still has to close the ladder rows it took the position
      // from, or they stay open in the journal forever.
      if (fill.slotIndex < 0) {
        for (const ladderSlot of closedSlots) {
          if (gridOfSlot(ladderSlot) !== grid.id) continue;
          if (openDirections.get(ladderSlot) !== direction) continue;
          markRowsComplete(ladderSlot);
          closedRows.push(ladderSlot);
        }
      }
      persistOpenings();
      const held = knownPositionIds.get(`${grid.id}:${direction}`);
      if (fill.slotIndex >= 0 && held !== undefined && lastSeenQty.has(held) && !countedCloses.has(String(id))) {
        countedCloses.add(String(id));
        closedSinceSeen.set(held, (closedSinceSeen.get(held) ?? new Decimal(0)).plus(fill.qty));
      }
    }
    deps.journal.addEntry(
      liveGridJournalEntry({
        id,
        fill,
        grid,
        direction,
        accountId: account.id,
        accountSize: account.size,
        fee,
        venuePositionId: knownPositionIds.get(`${grid.id}:${direction}`),
        strategyHash: deps.strategyHash(grid),
        stopPrice: null,
        opening,
      }),
    );
    const stored = settleClose(fill, closedRows);
    // Held by the journal from here on, so a replay never reaches the count.
    if (stored) countedCloses.delete(String(id));
    return { id, fee, direction, stored };
  };
  /**
   * BUG-0887 — books the waiting fills of a grid whose account is gone. It
   * reads no venue and hands nothing to the runtime: the run is over. The
   * account's balance is unknown, so none is stated. The grid's orders went to
   * that account, so a fill seen only after a switch is booked under it too.
   */
  const journalOrphanedFills = (gridId: string, accountId: string): void => {
    const grid = liveGrids().find((candidate) => candidate.id === gridId);
    if (grid === undefined) return;
    // Taken off the hand-out queue, then read off the unsettled ones: a try the
    // journal did not store can be repeated.
    deps.venue.drainFills(gridId);
    for (const fill of deps.venue.unsettledFills(gridId).sort((a, b) => a.at - b.at)) {
      bookFill(grid, fill, { id: accountId, size: new Decimal(0) });
    }
  };

  const book: LiveGridEnvironment = {
    holdsSide,
    journalOrphanedFills,
    ...base,
    bookUnreadable: () => {
      if (!active()) return base.bookUnreadable();
      // The runtime asks this on every pass, so an owed read is started here:
      // nothing else in the live path runs while the book is unread.
      if (deps.venue.needsReconcile()) void deps.reconcile?.();
      return deps.venue.bookUnreadable();
    },
    // Unmeasured reads as nothing available, so a start is refused rather
    // than sized against a number nobody read.
    availableBalance: () => (active() ? (deps.liveBalance() ?? new Decimal(0)) : base.availableBalance()),
    feeRate: () => (active() ? deps.liveFeeRate() : base.feeRate()),
    positions: () => {
      if (!active()) return base.positions();
      const grids = liveGrids();
      const records = deps.records();
      const accountId = deps.accountId();
      return deps.venue
        .positions()
        .map((position) => {
          const owner = ownerOfPosition(position, grids, records, accountId);
          // Without the venue's position id a close would address a guess.
          if (owner === undefined || position.positionId === undefined) return null;
          return asPaperPosition(position, owner);
        })
        .filter((position): position is PaperPosition => position !== null);
    },
    orders: () => {
      if (!active()) return base.orders();
      return deps.venue.orders().flatMap((order) => {
        // Only what still rests: a filled or cancelled order listed here
        // would read as the slot's order and keep it from being re-placed.
        if (!isResting(order)) return [];
        const owner = liveOrderOwner(order.clientId);
        return owner === null ? [] : [asPaperOrder(order, owner)];
      });
    },
    stopless: {
      list: (gridId) =>
        [...(stopless.get(gridId) ?? [])]
          .filter(([, entry]) => entry.refused || clock() - entry.since >= STOPLESS_WARN_MS)
          .map(([side, entry]) => ({ side, positionId: entry.positionId })),
      checkClose: async (grid, side, positionId) => {
        const reading = deps.reconcile;
        const stopsOf = deps.readPositionStops;
        const current = () => !deps.venue.needsReconcile() && !deps.venue.bookUnreadable();
        const listed = () => ownPositions(grid).get(side) === positionId;
        // The grid's lock is held meanwhile: a venue that never answers must
        // not keep the grid from being stopped.
        const read = async () => {
          if (reading === undefined) return false;
          try {
            return (await answeredWithin(() => reading(true), CLOSE_CHECK_TIMEOUT_MS)) && current();
          } catch (e) {
            logger.warn("alerts", `[LiveGrid] The venue could not be read before a close of grid ${grid.id}`, e);
            return false;
          }
        };
        deps.venue.markGap();
        // A read already under way began before this gap and leaves it owed.
        if (!(await read()) && !(await read())) return "unread";
        if (!listed()) return "gone";
        try {
          const plan =
            stopsOf === undefined
              ? undefined
              : await answeredWithin(() => stopsOf(grid.symbol, positionId), CLOSE_CHECK_TIMEOUT_MS);
          // A stop for part of the position leaves the rest without one.
          if (plan?.stop !== undefined) return "stop-rests";
        } catch (e) {
          // The trader asked to get out; an unreadable stop list is no reason to stay in.
          logger.warn("alerts", `[LiveGrid] The stops of grid ${grid.id} could not be read before its close`, e);
        }
        // It may have been closed or replaced while its stops were read.
        return listed() ? "ok" : "gone";
      },
    },
    stopNotices: (gridId) =>
      (["long", "short"] as const).flatMap((side): StopNotice[] => {
        const memory = stopMemories.get(`${gridId}:${side}`);
        const listed = deps.venue.positions().some((p) => p.positionId === memory?.positionId);
        if (memory === undefined || !listed) return [];
        const { state, changed, takeProfitMayBeLost } = memory;
        return [
          ...(state !== undefined ? [{ kind: state, side }] : []),
          ...(changed !== undefined ? [{ kind: "changed" as const, side, ...changed }] : []),
          ...(takeProfitMayBeLost ? [{ kind: "take-profit-lost" as const, side }] : []),
        ];
      }),
    cancelOrdersOwnedBy: (botId) => {
      if (!active()) return base.cancelOrdersOwnedBy(botId);
      noteWithdrawal(botId);
      return withdraw(botId);
    },
    cancelOpeningOrdersOwnedBy: (botId) => {
      if (!active()) return base.cancelOpeningOrdersOwnedBy(botId);
      noteWithdrawal(botId);
      return withdraw(botId, "open");
    },
    releaseReboundFills: (gridId, previous, bound) => {
      const waiting = () => deps.venue.takeReboundFills(gridId, previous, bound);
      const grid = liveGrids().find((candidate) => candidate.id === gridId);
      if (grid === undefined) return waiting().length === 0;
      if (previous !== undefined) claimOpenings(gridId, previous);
      // BUG-0888: that account does not execute, so its balance is unknown.
      for (const { fill, account } of waiting()) bookFill(grid, fill, { id: account, size: new Decimal(0) });
      return waiting().length === 0;
    },
    bindOpenings: (gridId, previous, bound) => useOpeningsOf(gridId, bound, previous !== bound),
    placeGridOrder: async (params) => {
      if (!active()) return base.placeGridOrder(params);
      // Either leg: a stale book may already hold this slot's order or its
      // close, and a second one is the doubled ladder the read exists to stop.
      if (deps.venue.needsReconcile()) {
        void deps.reconcile?.();
        throw new Error(RECONCILE_PENDING);
      }
      // Either leg: what the order has filled is unknown, so is the next one.
      if (deps.venue.fillsUnreadable(params.attribution.botId)) {
        throw new Error(FILLS_UNREADABLE);
      }
      if (params.leg === "open" && unprotected.has(params.attribution.botId)) {
        throw new Error(VENUE_STOP_MISSING);
      }
      if (params.leg === "open" && reducedByVenue.has(params.attribution.botId)) {
        throw new Error(VENUE_POSITION_REDUCED);
      }
      if (params.leg === "open" && exitUnexplained(params.attribution.botId)) {
        throw new Error(VENUE_EXIT_UNEXPLAINED);
      }
      const sentFor = deps.accountId();
      // Decision 9: an opening only ever rests; a close takes the default.
      let sent = params.leg === "open" ? { ...params, effect: "POST_ONLY" as const } : params;
      if (params.leg === "open" && deps.openingAccountState !== undefined) {
        const grid = liveGrids().find((g) => g.id === params.attribution.botId);
        if (grid !== undefined) sent = { ...sent, accountStateAt: await deps.openingAccountState(grid) };
      }
      sent = { ...sent, clientId: cycles.wire(params.clientId) };
      let answer: unknown;
      try {
        answer = await throttle.place(() => {
          // BUG-1057: the reads and the queue take time; a switch meanwhile
          // must not send this order to the other account.
          const now = deps.accountId();
          if (now !== sentFor) throw new OrderRefusedError(mismatch("account", sentFor, now));
          return base.placeGridOrder(sent);
        });
      } catch (e) {
        if (isDuplicateClientId(e)) cycles.advance(params.clientId);
        // The gate's refusal never left the device; anything else may have.
        if (!(e instanceof OrderRefusedError)) deps.onPlacementFailed?.();
        throw e;
      }
      const orderId = placedOrderId(answer);
      if (orderId === null) {
        // It may rest at the venue under an id nobody told: read it.
        deps.onPlacementFailed?.();
        return answer;
      }
      // Only a named order spends the id: an unnamed answer keeps it, so the
      // venue refuses a second one should the first have landed.
      cycles.advance(params.clientId);
      // BUG-0884: answered after a switch, the order rests on the account it
      // was sent for; that account's next read lists it.
      if (deps.accountId() === sentFor) deps.venue.notePlaced(placedMessage(sent, orderId, clock()));
      else deps.venue.markGap();
      deps.onPlacementAccepted?.();
      return answer;
    },
    closePosition: async (params) => {
      if (!active()) return base.closePosition(params);
      const parsed = params.clientId === undefined ? null : gridClientIdOf(params.clientId);
      const exitSide = parsed === null ? null : gridExitSide(parsed.slotIndex);
      if (parsed === null || exitSide === null) return base.closePosition(params);
      let restore = () => {};
      const ownId = params.clientId as string;
      const sentFor = deps.accountId();
      try {
        const answer = await throttle.place(async () => {
          // Queued behind other orders: a switch forced meanwhile must not send
          // this close to the other account's position.
          const now = deps.accountId();
          if (now !== sentFor) throw new OrderRefusedError(mismatch("account", sentFor, now));
          // The close's fill comes back without an entry: keep the position's
          // own, so the stop-out books its real result (C5). Set before it goes
          // out, since the fill can arrive before the answer does.
          restore = rememberExit(parsed.gridId, `${parsed.gridId}:${parsed.slotIndex}`, exitSide, params);
          return base.closePosition({ ...params, clientId: cycles.wire(ownId) });
        });
        cycles.advance(ownId);
        for (const slot of closedSlots) {
          if (gridOfSlot(slot) === parsed.gridId && openDirections.get(slot) === exitSide) completeOpeningRows(slot);
        }
        persistOpenings();
        return answer;
      } catch (e) {
        if (isDuplicateClientId(e)) cycles.advance(ownId);
        // Only the gate's refusal is known not to have left the device.
        if (e instanceof OrderRefusedError) restore();
        // Anything else may have reached the venue: the book it was decided
        // on is no longer provably current, so it owes a read.
        else deps.onPlacementFailed?.();
        throw e;
      }
    },
    settleCancels: async (botId) => {
      const generation = withdrawals.get(botId);
      // Superseded: it proves nothing and cleans up nothing.
      const superseded = () => withdrawals.get(botId) !== generation;
      const settle = async () => {
        const pending = pendingCancels.get(botId);
        if (pending === undefined) return { failed: 0 };
        pendingCancels.delete(botId);
        return pending;
      };
      const sent = await settle();
      if (superseded()) return { failed: sent.failed + 1 };
      // A refused cancel closes nothing anyway, and its read waits its turn.
      // Withdrawing openings only (decision 12) must not take a hidden close.
      const leg = withdrawingAll.has(botId) ? undefined : "open";
      if (sent.failed > 0 || !active() || !deps.venue.needsReconcile()) {
        cancelSent.delete(botId);
        withdrawingAll.delete(botId);
        return sent;
      }
      // Review 3 R9: the cancels went out of a book that may miss an order;
      // what a gap hid would fill beside the position being closed.
      const read = (await deps.reconcile?.(true)) ?? false;
      if (superseded()) return { failed: sent.failed + 1 };
      if (!read || deps.venue.needsReconcile()) return { failed: sent.failed + 1 };
      withdraw(botId, leg, true);
      const hidden = await settle();
      if (superseded()) return { failed: sent.failed + hidden.failed + 1 };
      cancelSent.delete(botId);
      withdrawingAll.delete(botId);
      return { failed: sent.failed + hidden.failed };
    },
    forgetDroppedFunding,
    settleEndedFunding,
    fills: () => {
      if (!active()) return base.fills();
      if (deps.venue.needsReconcile()) void deps.reconcile?.();
      const account = deps.accountId();
      const records = deps.records();
      forgetDroppedFunding(records);
      for (const grid of liveGrids()) {
        // BUG-0884: another account's fill waits for that account — journalled
        // here it would carry this one's id and fee rate.
        const bound = records[grid.id]?.liveAccountId;
        if (bound !== undefined && bound !== account) continue;
        notePositions(grid);
        for (const fill of deps.venue.drainFills(grid.id, bound === undefined ? account : undefined)) {
          const booked = bookFill(grid, fill, { id: deps.accountId(), size: deps.accountSize() });
          const slot = `${fill.gridId}:${fill.slotIndex}`;
          const direction =
            booked?.direction ??
            openDirections.get(slot) ??
            (fill.leg === "open" ? directionOfOpen(fill, grid) : grid.side === "neutral" ? "long" : grid.side);
          if (booked !== null && !fill.delivered) {
            const { id, fee, stored } = booked;
            // Readable at once: a fill marked delivered must not be lost to a
            // failure later in this pass.
            history = [...history, asPaperFill(fill, grid, String(id), fee)].slice(-LIVE_FILL_HISTORY);
            // After the hand-over, and after the journal's attempt freed what it could.
            if (!stored) deps.venue.markFillDelivered(fill);
          }
          // A fill handed over again after a restart counts too, also one the
          // journal already held: the count lives only as long as this session.
          const replayed = booked === null || fill.delivered === true;
          if (!replayed || clock() - fill.at <= REPLAYED_FILL_COUNTS_MS) {
            const sideKey = `${grid.id}:${direction}`;
            if (replayed) replayedPositions.set(sideKey, knownPositionIds.get(sideKey) ?? null);
            const change = fill.leg === "open" ? fill.qty : fill.qty.neg();
            leftOpen.set(sideKey, Decimal.max(0, (leftOpen.get(sideKey) ?? new Decimal(0)).plus(change)));
          }
          if (fill.leg === "open" && fill.slotIndex >= 0) {
            const opened = openedSides.get(grid.id) ?? new Set<"long" | "short">();
            opened.add(direction);
            openedSides.set(grid.id, opened);
          }
        }
        // After the fills: the grid's own closes tell an exit it made itself.
        watchExits(grid);
        // Every read: a new position, one found after a reload, and a stop
        // refused before all get theirs here.
        protect(grid);
        // Last: display only, after the booking and the protection.
        noteFunding(grid);
      }
      return [...history];
    },
  };
  // Every read decides on its own whether an account executes: the runtime
  // builds its environment once, and an account switched on after that must
  // not leave a live grid reading — and closing against — the paper book.
  return book;
}
