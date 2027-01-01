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
 * FEAT-0819 stage 4 — paper grid bot runtime (ADR-0027, ADR-0028).
 *
 * Owns ladder placement, counter-order rebalancing on fills, pause/resume,
 * trend-filter entry withdrawal/rebuild, strict cancel-before-close stop &
 * stop-out, crash recovery from `"stopping"`, and reload reconciliation from
 * `GridDocument` + `PaperOrder[]` + `PaperPosition` + `PaperFill[]`.
 *
 * Strictly port-based (zero `src/stores/*` value imports). Every order enters
 * through `OrderGate` (`placeGridOrder` / `closePosition`), paper-only.
 */

import { Decimal } from "decimal.js";
import { parseGridOrderClientId } from "../../lib/calculators/gridEditorPreview";
import { runFillsSince } from "../../lib/calculators/gridRunPnl";
import {
  counterOrderOf,
  gridExposure,
  gridSlotsBelowFee,
  gridTrailShiftDue,
  type GridRange,
  type GridSlot,
} from "../../lib/calculators/gridLadder";
import {
  gridLiquidationGate,
  liquidationUnconfirmedReason,
  type GridLiquidationRisk,
} from "../../lib/calculators/gridLiquidationGate";
import { feedsNamedBy, freshReadings, type FeedReading } from "../../lib/rules/feedReadings";
import { collectGridIndicators } from "../../lib/rules/indicatorRequests";
import { computeIndicatorSeries } from "../../lib/rules/indicatorSeries";
import { isRuleRefusedError, ruleSchema } from "../../lib/rules/ruleSchema";
import {
  gridDirections,
  type AccountSnapshot,
  type EvaluationCandle,
  type EvaluationContext,
  type EvaluationIndicatorSeries,
  type GridDirection,
  type GridDocument,
} from "../../lib/rules/types";
import type { PaperFill, PaperOrder, PaperPosition } from "../../stores/paperTrading.svelte";
import type { PositionTier } from "../../stores/market/types";
import { logger } from "../logger";
import type { PlaceGridOrderParams } from "../trade/gridOrder";
import { otherLiveBudgets as liveBudgetsOf, type LiveSlotConflict } from "./liveGridBook";
import { gridExitClientId } from "./liveGridVenue";
import { safeTfToMs } from "../../utils/timeUtils";
import {
  executingBotAccount,
  gridAccountUnavailable,
  isGridPaperOnly,
  isLiveGrid,
  type BotAccount,
} from "./botAccount";
import {
  checkLiveGrid,
  liveGridPrecheck,
  type LiveExecutingAccount,
  type LiveGridCheck,
  type LiveGridContext,
  type LiveRunConfirmations,
  type LiveVenueSettings,
  LIVE_GRID_RUNNING,
} from "./liveGrid";
import type { LiveGridLimits } from "./liveGridReadiness";
import type { BotCloseParams } from "./botExits";
import {
  setGridBookResetListener,
  setGridAccountLeaver,
  setGridAccountRemover,
  journalOrphanedGridFills,
  setGridEntryCheck,
  setGridPriceListener,
  setGridSlotReservationCheck,
  setGridWatchedSymbols,
} from "./gridBookBus";
import { buildGridLadder } from "./gridDocumentLadder";
import { resolveGridRunRange, trailedRunRange, type GridRunRange } from "./gridRange";
import {
  gridPriceStops,
  priceStopReached,
  protectiveStopPrices,
  type GridPriceStop,
} from "./gridPriceStop";
import {
  findGridSlotConflict,
  isClosingOrder,
  isCounterOrder,
  isGridOccupyingSlot,
  isGridWatchingMarket,
  reservedGridSlots,
  type GridBook,
} from "./gridState";
import { slotKey } from "./botState";
import { placementRefusalOf, ruleRefusalOf, type GridPlacementRefusal } from "./gridPlacementRefusal";
import {
  clearGridState,
  getGrid,
  patchGridState,
  readGrids,
  readGridState,
  readGridStates,
  readGridStoreSnapshot,
  writeGridState,
  type GridStoreSnapshot,
  type GridRuntimeRecord,
  type GridStopReason,
  saveGrid,
} from "./gridStore";

export interface GridSymbolSteps {
  priceStep?: Decimal;
  quantityStep?: Decimal;
  /** BUG-0899 — the venue's smallest order quantity, when it states one. */
  minQuantity?: Decimal;
}

export interface GridRuntimeEnvironment {
  paperEnabled: () => boolean;
  bookUnreadable: () => boolean;
  availableBalance: () => Decimal;
  feeRate: () => Decimal;
  symbolSteps: (symbol: string) => GridSymbolSteps;
  positions: () => readonly PaperPosition[];
  orders: () => readonly PaperOrder[];
  fills: () => readonly PaperFill[];
  /**
   * BUG-0888 — journals the waiting fills a grid must not carry to the account
   * it is about to be bound to; `false` while one is still unjournalled.
   */
  releaseReboundFills?: (gridId: string, previous: string | undefined, bound: string) => boolean;
  /** BUG-0888 — the binding is written: the openings in use become that account's. */
  bindOpenings?: (gridId: string, previous: string | undefined, bound: string) => void;
  /**
   * BUG-0875 — the price the paper book settles resting orders against, or
   * `null` without one. An opening order is placed only where it rests on
   * the maker side of this price; anything else would fill on the next tick.
   */
  referencePrice: (symbol: string) => Decimal | null;
  /**
   * FEAT-0873 — the price a pure price stop is read against: the mark price,
   * or the last price when the feed carries no mark, `null` without either.
   * Read on every settled tick (ADR-0027 point 16).
   */
  markPrice: (symbol: string) => Decimal | null;
  /** FEAT-0874 — the venue's position tiers for the symbol, when loaded. */
  positionTiers: (symbol: string) => readonly PositionTier[] | undefined;
  /** FEAT-0874 — load the tiers before the liquidation gate reads them. */
  ensurePositionTiers?: (symbol: string) => Promise<void>;
  placeGridOrder: (params: PlaceGridOrderParams) => Promise<unknown>;
  cancelOrdersOwnedBy: (botId: string) => number;
  cancelOpeningOrdersOwnedBy: (botId: string) => number;
  /**
   * FEAT-0879 — await the cancels sent for a bot so far; `failed` counts the
   * orders the venue did not withdraw. Paper cancels synchronously and has
   * none to await.
   */
  settleCancels?: (botId: string) => Promise<{ failed: number }>;
  closePosition: (params: BotCloseParams) => Promise<unknown>;
  recordBotExit: (positionId: string) => void;
  readCandles: (symbol: string, timeframe: string) => EvaluationCandle[];
  /**
   * FEAT-0851 — the close of the last closed candle of `timeframe`, fetched
   * from the market rather than read off `readCandles`.
   *
   * `readCandles` serves a series that only a subscription fills, and an
   * `armed` grid — the status a manual start begins from — subscribes nothing.
   * Without a fetch, a relative range on a symbol no chart follows has no
   * anchor and every start is refused. A stale series is refused too, so the
   * anchor is a price the run can actually start from.
   */
  fetchClosedClose?: (
    symbol: string,
    timeframe: string,
  ) => Promise<string | undefined>;
  readMarkCandles: (symbol: string, timeframe: string) => EvaluationCandle[];
  ensureMarkCandles?: (
    symbol: string,
    timeframe: string,
    requiredOpenMs?: number,
  ) => Promise<void> | undefined;
  readFeeds?: (symbol: string) => readonly FeedReading[];
  onDroppedTrendFilter?: (dropped: {
    ruleId: string;
    name: string;
    symbol: string;
    feeds: string[];
  }) => void;
  ensureSymbolMeta?: (symbol: string) => Promise<void>;
  /** FEAT-0820 — user policy for manual adds into a grid-owned position. */
  allowManualGridAdds?: () => boolean;
  accountSnapshot?: (
    grid: GridDocument,
    position: PaperPosition | undefined,
  ) => AccountSnapshot;
  syncBook?: () => void;
  syncSubscriptions?: () => void;
  now?: () => number;
  /**
   * FEAT-0879 / ADR-0031 — what a live grid's start, arming and resume read.
   * Absent until the venue runtime exists (stage 3): every live start,
   * arming, resume and reconcile is then refused with `live-runtime-missing`.
   */
  live?: LiveGridPorts;
  /** FEAT-1052 — a live grid's positions without a stop at the venue. */
  stopless?: StoplessPorts;
  /** BUG-1039 — what a live grid has to say about the stops on its positions. */
  stopNotices?: (gridId: string) => StopNotice[];
}

/**
 * BUG-1039 — a stop the grid changed, or one it leaves alone and opens nothing
 * new beside: a closer one on the last price, one it cannot judge for want of a
 * mark price, one the mark has passed, or a plan it cannot read.
 */
export type StopNotice = { side: "long" | "short" } & (
  | { kind: "kept-last" | "unjudged" | "passed" | "unread" | "take-profit-lost" }
  | { kind: "changed"; from: Decimal | null; to: Decimal }
);

/** A side whose position rests without a venue stop; `positionId` is `null` while the venue lists none. */
export interface StoplessPosition {
  side: "long" | "short";
  positionId: string | null;
}

/** The asked grid and its run as the caller has just read them, which spares a second read. */
export interface SeenGrid {
  grid: GridDocument;
  record: GridRuntimeRecord | undefined;
}

/** Both grid stores as the caller has just read them, which spares a second read. */
export interface SeenGridStores {
  grids: GridDocument[];
  states: Record<string, GridRuntimeRecord>;
}

export interface StoplessPorts {
  /** Refused, or without a stop for longer than placing one takes. */
  list: (gridId: string) => StoplessPosition[];
  /** Reads the venue again and says whether the trader's close may still go out. */
  checkClose: (
    grid: GridDocument,
    side: "long" | "short",
    positionId: string,
  ) => Promise<"ok" | "unread" | "gone" | "stop-rests">;
}

/** FEAT-0879 / ADR-0031 — the reads a live grid's checks need. */
export interface LiveGridPorts {
  /** The trader's limits and the live-grid opt-in (decision 6). */
  limits: () => LiveGridLimits;
  /** The exchange account executing now; `null` while paper is on or none is set up. */
  executingAccount: () => LiveExecutingAccount | null;
  /** The active account, named only in a tab that does not trade it (another does). */
  accountTradedElsewhere?: () => string | undefined;
  /** The confirmation policy for the actions a run needs (decision 11). */
  confirmations: () => LiveRunConfirmations;
  /** The account's settings for a symbol, read from the venue (decision 7). */
  venueSettings: (symbol: string, accountId: string) => Promise<LiveVenueSettings | null>;
  /**
   * Decision 7 — a manual order or position, or another live grid, on the
   * slot at the venue. The paper book says nothing about the venue, so the
   * paper slot check alone would let a grid adopt a manual position.
   * `includePositions` is false on a resume: the position on a side the grid
   * still holds openings on is its own, since the venue names no owner; one on
   * any other side of the grid still refuses.
   */
  slotConflict: (
    grid: GridDocument,
    options: { includePositions: boolean },
  ) => LiveSlotConflict | null;
  /** BUG-0918 — the book is unread, or may miss what happened since a gap. */
  bookOwed: () => boolean;
}

export type GridActionResult =
  | { ok: true }
  /**
   * BUG-0887: `ordersSentOn` names the account a refused start had tried to place orders on.
   * BUG-1034: `refusal` says why an order failed, for the trader; `reason` is then the raw text.
   */
  | { ok: false; reason: string; ordersSentOn?: string; refusal?: GridPlacementRefusal };

/**
 * ADR-0028 — whether `grid` trades the book now executing. A grid of the other
 * book is frozen: it holds neither a slot nor money here, so a paper grid left
 * running does not block its own live copy, nor the reverse.
 */
function sharesBook(grid: GridDocument, env: GridRuntimeEnvironment): boolean {
  return isLiveGrid(grid) !== env.paperEnabled();
}

/** FEAT-0876 — the refusal of a start, arming or resume of a grid that states no leverage. */
export const GRID_LEVERAGE_REQUIRED = "leverage-required";

/** A start whose every cycle would lose to its fees is refused. */
export const GRID_SPACING_BELOW_FEE = "spacing-below-fee";

/** BUG-0899 — a live grid with a level under the venue's minimum order quantity. */
export const GRID_BELOW_MIN_QUANTITY = "grid-below-min-quantity";

/** BUG-0899 — a live start whose symbol's minimum order quantity is not known. */
export const MIN_QUANTITY_UNKNOWN = "min-quantity-unknown";

/** BUG-0898 — a live grid whose symbol's tick size or quantity step is not known. */
export const SYMBOL_STEPS_UNKNOWN = "symbol-steps-unknown";

function isPositiveStep(step: Decimal | undefined): boolean {
  return step !== undefined && step.isFinite() && step.gt(0);
}

/** FEAT-0879 — a live grid with no venue runtime to run it (stage 3 builds one). */
export const LIVE_RUNTIME_MISSING = "live-runtime-missing";

/** The longest leaving an account waits for its openings to be withdrawn. */
const LEAVE_ACCOUNT_DEADLINE_MS = 30_000;

/** The lock key every live start shares (H9); no grid id can take this form. */
const LIVE_START_LOCK = "\u0000live-start";

/**
 * Start refusals that only say the venue book could not be read right now.
 * A triggered start with one of these is not consumed: the book may be
 * current by the next close, and a run closed here would never start.
 */
const RETRYABLE_START_REFUSALS: ReadonlySet<string> = new Set([
  "slot-conflict:unreadable",
  "reconcile-pending",
  "book-unreadable",
]);
/** How long a refused price stop waits before it may fire again (review #12). */
const PRICE_STOP_RETRY_MS = 2_000;
/** A price stop that keeps failing waits longer each time, up to this. */
const PRICE_STOP_RETRY_MAX_MS = 60_000;

/** 2 s after the first failure, doubling per failure, capped. */
function priceStopRetryDelay(failures: number): number {
  return Math.min(PRICE_STOP_RETRY_MS * 2 ** (failures - 1), PRICE_STOP_RETRY_MAX_MS);
}



export interface GridStartOptions {
  /**
   * FEAT-0874 — the trader accepted, by name, that the liquidation of this
   * start cannot be checked against a stop (no price stop, or unknown tiers).
   * A proven liquidation before the stop is refused regardless.
   */
  confirmLiquidationRisk?: boolean;
  /**
   * FEAT-0876 — the risks the trader was shown when confirming. Given, the
   * confirmation covers these only: a risk that appeared since (an edit, the
   * tiers gone) is asked for again. Absent, it covers whatever the gate finds.
   */
  acceptedRisks?: readonly GridLiquidationRisk[];
  /**
   * BUG-0976 — the account the trader's confirmation named. A live start,
   * arming or resume that finds another one executing when its turn comes is
   * refused: the request waits behind the live lock and on the venue.
   */
  expectedAccountId?: string;
  /**
   * BUG-0976 (review) — the canonical grid the trader confirmed, as
   * `gridConfirmationRevision` returns it. A start, arming or resume that
   * waited behind the live lock or on the venue is refused when the stored
   * grid no longer matches: an edit while queued must be confirmed again.
   */
  expectedGridRevision?: string;
  /**
   * BUG-1033 — a "Run live" copy that is not stored yet. The start stores it
   * together with its run, once every check has passed, so a refused copy is
   * never listed. Its id is the one the start is asked for.
   */
  unsavedGrid?: GridDocument;
}

/** The canonical form a confirmation names; any edit makes a new revision. */
export function gridConfirmationRevision(grid: GridDocument): string {
  // Before the core has loaded there is nothing to canonicalise with; the
  // stored document is already the canonical form a save wrote, and the
  // runtime refuses the run if it ever disagrees with its own validation.
  if (typeof ruleSchema.isReady === "function" && !ruleSchema.isReady()) {
    return JSON.stringify(grid);
  }
  return JSON.stringify(ruleSchema.validateGrid(grid));
}

/** FEAT-0876 — whether `options` confirm every one of `risks`. */
function confirmsRisks(options: GridStartOptions, risks: readonly GridLiquidationRisk[]): boolean {
  if (options.confirmLiquidationRisk !== true) return false;
  const shown = options.acceptedRisks;
  return shown === undefined || risks.every((risk) => shown.includes(risk));
}

export function gridSlotOpenClientId(gridId: string, slotIndex: number): string {
  return `grid:${gridId}:s${slotIndex}:open`;
}

export function gridSlotCloseClientId(gridId: string, slotIndex: number): string {
  return `grid:${gridId}:s${slotIndex}:close`;
}

export function defaultAccountSnapshot(
  grid: GridDocument,
  position: PaperPosition | undefined,
  availableBalance: Decimal,
  candles: readonly EvaluationCandle[],
): AccountSnapshot {
  if (!position) {
    return {
      position_size: "0",
      unrealised_pnl: "0",
      unrealised_pnl_percent: "0",
      exposure: "0",
      available_balance: availableBalance.toString(),
    };
  }
  const amount = new Decimal(position.amount);
  const statedEntry = new Decimal(position.entryPrice);
  const leverage = new Decimal(position.leverage);
  const latestClose = candles.length > 0 ? new Decimal(candles[candles.length - 1].close) : statedEntry;
  // BUG-1037: an entry the venue has not named yet reads 0. Taken as a price,
  // it shows a short a huge loss that never happened, and a stop would act on it.
  const entry = statedEntry.gt(0) ? statedEntry : latestClose;
  const notional = amount.times(entry);
  const margin = leverage.gt(0) ? notional.div(leverage) : notional;
  const unrealised =
    position.side === "long"
      ? latestClose.minus(entry).times(amount)
      : entry.minus(latestClose).times(amount);
  const percent = margin.gt(0) ? unrealised.div(margin).times(100) : new Decimal(0);

  return {
    position_size: (position.side === "long" ? amount : amount.neg()).toString(),
    unrealised_pnl: unrealised.toString(),
    unrealised_pnl_percent: percent.toString(),
    exposure: notional.toString(),
    available_balance: availableBalance.toString(),
  };
}

/** What of a run fixes its ladder: anchor, neutral start price, trailed steps. */
type GridRunPlacement = Pick<GridRuntimeRecord, "rangeAnchor" | "startPrice" | "trailShifts">;

/**
 * FEAT-0871 — one account view over a neutral grid's long and short position.
 * Size is the net signed size, PnL and exposure add up, and the percentage is
 * the worse of the two, so a percentage stop fires on the side that is losing
 * rather than being averaged away by the side that is winning.
 */
export function combineAccountSnapshots(snapshots: readonly AccountSnapshot[]): AccountSnapshot {
  const sum = (field: keyof AccountSnapshot) =>
    snapshots.reduce((total, s) => total.plus(new Decimal(s[field])), new Decimal(0)).toString();
  const worstPercent = Decimal.min(...snapshots.map((s) => new Decimal(s.unrealised_pnl_percent)));
  return {
    position_size: sum("position_size"),
    unrealised_pnl: sum("unrealised_pnl"),
    unrealised_pnl_percent: worstPercent.toString(),
    exposure: sum("exposure"),
    available_balance: snapshots[0].available_balance,
  };
}

/**
 * BUG-0875 — the levels a grid held back because their opening order would
 * have crossed the price, or (BUG-0896) would sit on the line last touched.
 * Each threshold is the line the price has to reach before the nearest
 * held-back level of that direction can rest: the level's own closing line,
 * at or above `longThreshold`, at or below `shortThreshold`. A neutral grid
 * can hold back both (FEAT-0871). `unpriced` means the grid had no price at
 * all and waits for any.
 */
interface HeldBackLevels {
  symbol: string;
  longThreshold: Decimal | null;
  shortThreshold: Decimal | null;
  unpriced: boolean;
  /**
   * An unread trend filter (BUG-0911) or openings a blocking one has not got
   * withdrawn (BUG-0912): the pass runs again from `notBefore`.
   */
  retry?: boolean;
  notBefore?: number;
}

/** An unread filter is read, and a pending withdrawal repeated, at most this often. */
const TREND_RETRY_MS = 10_000;

/**
 * BUG-0912 — each refusal leaves the live book owing a read, which holds every
 * placement, so a refused withdrawal backs off past the read's own back-off.
 */
const TREND_WITHDRAW_MAX_MS = 300_000;

/** BUG-0912 — a pass holds its locks this long for a cancel's answer, no longer. */
const TREND_SETTLE_MS = 20_000;

/**
 * BUG-0896 — the one-level gap. The line a grid last touched carries no
 * order: below it only buys rest, above it only sells. So an opening order
 * of a long level rests only on a line below it, of a short level only on a
 * line above it. Without a touch yet (a fresh start) nothing is in the way.
 */
function clearsLastTouched(side: GridDirection, openPrice: Decimal, lastTouched: Decimal | null): boolean {
  if (lastTouched === null) return true;
  return side === "long" ? openPrice.lt(lastTouched) : openPrice.gt(lastTouched);
}

/** The newest fill of one grid in a run, as its slot and leg. */
interface OwnFill {
  fillId: string;
  slotIndex: number;
  leg: "open" | "close";
}

/** The newest fill of grid `gridId` in this run, or `null` before its first. */
function newestOwnFill(
  gridId: string,
  fills: readonly PaperFill[],
  runtime: GridRuntimeRecord | undefined,
): OwnFill | null {
  let newest: OwnFill | null = null;
  for (const fill of runFillsSince(fills, runtime?.startedAt, runtime?.startedAfterFillId)) {
    const parsed = parseGridOrderClientId(fill.clientOrderId);
    if (parsed !== null && parsed.gridId === gridId) {
      newest = { fillId: fill.fillId, slotIndex: parsed.slotIndex, leg: parsed.leg };
    }
  }
  return newest;
}

/**
 * BUG-0896 — the line this run touched last: the line of its latest own fill,
 * or the line a later watched price move reached (the highest line at or
 * below an upward move, the lowest at or above a downward one), or the start
 * price until either happens.
 */
function lastTouchedLine(
  slots: readonly GridSlot[],
  lastFill: OwnFill | null,
  runtime: GridRuntimeRecord | undefined,
): Decimal | null {
  const touch = runtime?.lastTouch;
  // A touch counts while no own fill came after it (order, not clock).
  const touchCounts = touch !== undefined && touch.afterFillId === lastFill?.fillId;
  if (touch !== undefined && touchCounts) {
    const price = new Decimal(touch.price);
    // A start splits the ladder at its price, wherever that falls between lines.
    if (touch.direction === "start") return price;
    let line: Decimal | null = null;
    for (const slot of slots) {
      for (const candidate of [slot.openPrice, slot.closePrice]) {
        if (touch.direction === "up" ? candidate.gt(price) : candidate.lt(price)) continue;
        if (line === null || (touch.direction === "up" ? candidate.gt(line) : candidate.lt(line))) {
          line = candidate;
        }
      }
    }
    if (line !== null) return line;
  }
  if (lastFill === null) return null;
  const slot = slots.find((s) => s.index === lastFill.slotIndex);
  if (slot === undefined) return null;
  return lastFill.leg === "open" ? slot.openPrice : slot.closePrice;
}

/** True when an opening order at `openPrice` rests instead of filling at `price`. */
function restsAsMaker(side: GridDirection, openPrice: Decimal, price: Decimal): boolean {
  return side === "long" ? openPrice.lt(price) : openPrice.gt(price);
}

/**
 * The direction of the position a grid order belongs to. A closing order
 * carries the position's side, as the paper book reads it (BUY closes a
 * long); an opening order its own.
 */
function orderDirection(order: Pick<PaperOrder, "side">): GridDirection {
  return order.side === "BUY" ? "long" : "short";
}

/** The amount of `position` that belongs to the grid: its share, or all of it. */
function gridOwnedAmount(position: PaperPosition): Decimal {
  return position.gridOwnedAmount ? new Decimal(position.gridOwnedAmount) : new Decimal(position.amount);
}

/** FEAT-0871 — the grid's positions by direction: one, or two for a neutral grid. */
function ownedPositionsOf(
  gridId: string,
  positions: readonly PaperPosition[],
): Map<GridDirection, PaperPosition> {
  const owned = new Map<GridDirection, PaperPosition>();
  for (const position of positions) {
    if (position.origin !== "bot" || position.botId !== gridId) continue;
    if (!owned.has(position.side)) owned.set(position.side, position);
  }
  return owned;
}

/** BUG-0862 — a book reset, a delete or a reconfigure ended the run's pass. */
const GRID_INTERRUPTED = "invalid-state:interrupted";

export class GridRuntime {
  private env: GridRuntimeEnvironment | null = null;
  private generation = 0;
  /** BUG-0862 — bumped by every paper book reset; a placement begun before one stops. */
  private bookEpoch = 0;
  private checkSnapshot: GridStoreSnapshot | null = null;
  private readonly locks = new Map<string, Promise<unknown>>();
  private selfMutationDepth = 0;
  private ownSyncDepth = 0;
  private pendingExternalReconcile = false;
  private reconcileQueued = false;
  private readonly droppedTrendFilters = new Map<string, string>();
  private readonly pendingMarkAnchors = new Map<string, number>();
  private readonly heldBack = new Map<string, HeldBackLevels>();
  /** BUG-0912 — each grid's withdrawals for its trend filter since nothing rested. */
  private readonly trendWithdrawals = new Map<string, { at: number; attempts: number }>();
  /** FEAT-0873 — pure price stops of every running grid, by grid id. */
  private readonly priceStops = new Map<
    string,
    { symbol: string; stops: GridPriceStop[]; notBefore?: number; failures?: number }
  >();
  /** Grids whose price stop has fired and whose stop has not finished yet. */
  private readonly firingPriceStops = new Set<string>();

  public configure(env: GridRuntimeEnvironment | null): void {
    this.generation += 1;
    this.checkSnapshot = null;
    this.env = env;
    this.droppedTrendFilters.clear();
    this.pendingMarkAnchors.clear();
    this.heldBack.clear();
    this.trendWithdrawals.clear();
    this.priceStops.clear();
    this.firingPriceStops.clear();
    if (env === null) {
      setGridSlotReservationCheck(null);
      setGridEntryCheck(null);
      setGridBookResetListener(null);
      setGridPriceListener(null);
      setGridWatchedSymbols(null);
      setGridAccountLeaver(null);
      setGridAccountRemover(null);
      this.locks.clear();
      this.selfMutationDepth = 0;
      this.ownSyncDepth = 0;
      this.pendingExternalReconcile = false;
      this.reconcileQueued = false;
    } else {
      setGridSlotReservationCheck((symbol, side, botId, positionId) =>
        this.isSlotReservedForOther(symbol, side, botId, env, positionId),
      );
      setGridEntryCheck((gridId, symbol, side) => this.isEntryRefused(gridId, symbol, side, env));
      setGridBookResetListener(() => this.handleBookReset());
      setGridAccountLeaver((change) => this.leaveLiveAccount(change));
      setGridAccountRemover((accountId, remove) => this.removeAccountUnlessHeld(accountId, remove));
      setGridPriceListener((symbol, price) => this.notifyPrice(symbol, price));
      setGridWatchedSymbols(() => [
        ...new Set([
          ...[...this.heldBack.values()].map((h) => h.symbol),
          ...[...this.priceStops.values()].map((p) => p.symbol),
        ]),
      ]);
    }
  }

  /**
   * BUG-0896 — the touch a run restarts from when it takes openings again
   * after a pause or a trend-filter withdrawal: the current price, as at a
   * start. Nothing when there is no price; the old line then stays.
   */
  private restartTouch(
    symbol: string,
    env: GridRuntimeEnvironment,
  ): Pick<GridRuntimeRecord, "lastTouch"> {
    const price = env.referencePrice(symbol);
    return price === null ? {} : { lastTouch: { price: price.toString(), direction: "start" } };
  }

  /**
   * BUG-0875 — a price the paper book settled against. A grid holding back
   * levels is reconciled once the price has passed the nearest of them, so the
   * level is placed as a resting order rather than one that crosses the book.
   */
  public notifyPrice(symbol: string, price: Decimal): void {
    if (!this.env) return;
    const normSym = symbol.trim().toUpperCase();
    const stopped = this.firePriceStops(normSym, this.env);
    for (const [gridId, held] of this.heldBack) {
      if (held.symbol !== normSym || stopped.has(gridId) || this.locks.has(gridId)) continue;
      const upward = held.longThreshold !== null && price.gte(held.longThreshold);
      const downward = held.shortThreshold !== null && price.lte(held.shortThreshold);
      const nowMs = this.env.now ? this.env.now() : Date.now();
      const due = held.retry === true && nowMs >= (held.notBefore ?? 0);
      if (!held.unpriced && !upward && !downward && !due) continue;
      const state = readGridState(gridId);
      // A paused grid places no level, but its refused withdrawal is retried.
      if (state?.status !== "active" && !(held.retry === true && state?.status === "paused")) continue;
      if (upward || downward) {
        // The price reached a line: that line is now the empty one (BUG-0896).
        const newest = newestOwnFill(gridId, this.env.fills(), state);
        patchGridState(gridId, {
          lastTouch: {
            price: price.toString(),
            direction: upward ? "up" : "down",
            ...(newest !== null ? { afterFillId: newest.fillId } : {}),
          },
        });
      }
      if (held.retry === true) {
        // The crossed line is recorded; neither it nor the pass is retried
        // on every tick.
        if (upward) held.longThreshold = null;
        if (downward) held.shortThreshold = null;
        if (!due) continue;
        held.notBefore = nowMs + TREND_RETRY_MS;
      }
      void this.reconcileGrid(gridId).then((res) => {
        if (!res.ok) {
          logger.warn("alerts", `[GridRuntime] Held-back level placement refused for ${gridId}: ${res.reason}`);
        }
      });
    }
  }

  /**
   * FEAT-0873 — stop every grid on `symbol` whose pure price stop the mark
   * price has reached (ADR-0027 point 16). Each fires once: it leaves the
   * watch list before its stop is queued and stays out until the stop ends.
   */
  private firePriceStops(symbol: string, env: GridRuntimeEnvironment): Set<string> {
    const fired = new Set<string>();
    if (this.priceStops.size === 0) return fired;
    const mark = env.markPrice(symbol);
    if (mark === null) return fired;
    for (const [gridId, entry] of this.priceStops) {
      if (entry.symbol !== symbol || this.firingPriceStops.has(gridId)) continue;
      if (entry.notBefore !== undefined && Date.now() < entry.notBefore) continue;
      if (!priceStopReached(entry.stops, mark)) continue;
      this.priceStops.delete(gridId);
      this.firingPriceStops.add(gridId);
      fired.add(gridId);
      const generation = this.generation;
      void this.stopGrid(gridId, "price_stop")
        .then((res) => {
          if (res.ok) return;
          logger.warn("alerts", `[GridRuntime] Price stop of ${gridId} refused: ${res.reason}`);
          // Review #12: a live grid's stop is refused while its book is owed a
          // read, and then no reconcile re-registers it either. Kept armed, it
          // fires again on a later tick — not on every one.
          if (generation !== this.generation || this.priceStops.has(gridId)) return;
          const status = readGridState(gridId)?.status;
          if (status !== "active" && status !== "paused" && status !== "stopping") return;
          // A stop that keeps failing backs off: a close rejected every 2 s
          // would hammer the venue and never get further.
          const failures = (entry.failures ?? 0) + 1;
          this.priceStops.set(gridId, {
            ...entry,
            failures,
            notBefore: Date.now() + priceStopRetryDelay(failures),
          });
        })
        .finally(() => this.firingPriceStops.delete(gridId));
    }
    return fired;
  }

  private isSlotReservedForOther(
    symbol: string,
    side: "long" | "short",
    botId: string | undefined,
    env: GridRuntimeEnvironment,
    positionId?: string,
  ): boolean {
    if (this.env !== env) return false;
    try {
      const snapshot = this.storeForChecks();
      const grids = snapshot.grids.filter((g) => g.id !== botId && sharesBook(g, env));
      const states = snapshot.states;
      const orders = botId ? env.orders().filter((o) => o.botId !== botId) : env.orders();
      const positions = botId
        ? env.positions().filter((p) => p.botId !== botId)
        : env.positions();
      if (positionId && env.allowManualGridAdds?.() === true) {
        const target = positions.find((p) => p.positionId === positionId);
        if (target?.origin === "bot" && target.botId) {
          const owner = grids.find((g) => g.id === target.botId);
          if (
            owner &&
            gridDirections(owner.side).some(
              (direction) => slotKey(owner.symbol, direction) === slotKey(symbol, side),
            )
          ) {
            // The add targets the grid's own position, so it is not a competing
            // entry. The simulator preserves the grid-owned share separately.
            return false;
          }
        }
      }
      const reserved = reservedGridSlots(grids, states, orders, positions);
      return reserved.has(slotKey(symbol.trim().toUpperCase(), side));
    } catch {
      // Fail closed when persisted grid state cannot be verified so manual/other
      // entries never silently merge into an unreadable active grid slot.
      return true;
    }
  }

  /**
   * BUG-0862 — whether `gridId` may no longer open on `(symbol, side)`: it is
   * not stored, not active, or anyone else holds the slot. Fails closed when
   * the stored state cannot be read.
   */
  private isEntryRefused(
    gridId: string,
    symbol: string,
    side: "long" | "short",
    env: GridRuntimeEnvironment,
  ): boolean {
    if (this.env !== env) return true;
    try {
      const { grids, states } = this.storeForChecks();
      if (!grids.some((g) => g.id === gridId)) return true;
      if (states[gridId]?.status !== "active") return true;
      const activeGrids = grids.flatMap((grid) => {
        const status = states[grid.id]?.status;
        return status === undefined || !sharesBook(grid, env) ? [] : [{ grid, status }];
      });
      const book: GridBook = {
        executingAccount: null,
        positions: env.positions(),
        orders: env.orders(),
        activeGrids,
      };
      return findGridSlotConflict(symbol, side, gridId, book) !== null;
    } catch {
      return true;
    }
  }

  /**
   * BUG-0862 — the stored grids and records the exchange's two slot checks
   * read, parsed once while neither stored blob changes. Both checks run for
   * every opening order; read-only, so sharing the parsed values is safe.
   */
  private storeForChecks(): GridStoreSnapshot {
    this.checkSnapshot = readGridStoreSnapshot(this.checkSnapshot);
    return this.checkSnapshot;
  }

  /**
   * BUG-0862 — a placement pass begun under `gen` and `epoch` may go on: the
   * runtime was not reconfigured, the book not reset, and the grid is still
   * stored and occupying its slot.
   */
  private placementStillValid(gridId: string, gen: number, epoch: number): boolean {
    if (this.generation !== gen || this.bookEpoch !== epoch) return false;
    try {
      if (!readGrids().some((g) => g.id === gridId)) return false;
      const status = readGridStates()[gridId]?.status;
      return status !== undefined && isGridOccupyingSlot(status);
    } catch {
      return false;
    }
  }

  private handleBookReset(): void {
    this.bookEpoch += 1;
    try {
      const states = readGridStates();
      let grids: GridDocument[] = [];
      try {
        grids = readGrids();
      } catch {
        // Without the documents nothing is known to be live; a paper reset
        // then closes what it may, and the live gate still refuses any start.
      }
      let changed = false;
      const liveGrids: GridDocument[] = grids;
      for (const [gridId, rec] of Object.entries(states)) {
        // ADR-0031: a live grid's book is the venue's. Resetting the paper
        // book says nothing about its orders or position, so it keeps its
        // record and its stop-out instead of being closed by a paper action.
        if (liveGrids.some((g) => g.id === gridId && isLiveGrid(g))) continue;
        if (rec.status === "active" || rec.status === "paused" || rec.status === "stopping") {
          patchGridState(gridId, { status: "closed", stopReason: "manual", openSlots: [] });
          changed = true;
        }
      }
      if (changed) {
        this.env?.syncSubscriptions?.();
      }
    } catch (e) {
      logger.warn("alerts", "[GridRuntime] Could not reset grid states on book reset", e);
    }
  }

  public isSelfMutating(): boolean {
    return this.selfMutationDepth > 0;
  }

  /**
   * Handle paper book change notifications. External fills occurring while a
   * self-mutation await is in flight set a dirty flag and schedule a single
   * coalesced reconcile once `selfMutationDepth` drops back to 0.
   * Book-change events never auto-retry `"stopping"` grids so partial/zero
   * closes cannot loop on their own book notifications.
   */
  public notifyBookChanged(): void {
    if (!this.env || this.ownSyncDepth > 0) return;
    if (this.selfMutationDepth > 0) {
      this.pendingExternalReconcile = true;
      return;
    }
    void this.reconcileAllGrids({ includeStopping: false });
  }

  private runOwnSync<T>(fn: () => T): T {
    this.ownSyncDepth += 1;
    try {
      return fn();
    } finally {
      this.ownSyncDepth -= 1;
    }
  }

  private async callOwnOrderOp<T>(
    env: GridRuntimeEnvironment,
    ownPositionId: string | undefined,
    fn: () => Promise<T>,
  ): Promise<T> {
    const prevPending = this.pendingExternalReconcile;
    const prevLastFillId = env.fills().at(-1)?.fillId;
    try {
      return await fn();
    } finally {
      const fills = env.fills();
      const idx = prevLastFillId !== undefined
        ? fills.findIndex((f) => f.fillId === prevLastFillId)
        : -1;
      const newFills =
        idx >= 0 ? fills.slice(idx + 1) : fills;
      const hasExternalFill =
        (idx >= 0 || prevLastFillId === undefined || newFills.length > 0) &&
        newFills.some(
          (f) => ownPositionId === undefined || f.positionId !== ownPositionId,
        );
      if (!hasExternalFill) {
        this.pendingExternalReconcile = prevPending;
      }
    }
  }

  private requireEnv(): GridRuntimeEnvironment {
    if (!this.env) throw new Error("gridRuntime is not configured");
    return this.env;
  }

  private withGridLock<T>(gridId: string, task: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(gridId) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(task);
    const tail = next.then(
      () => {
        if (this.locks.get(gridId) === tail) this.locks.delete(gridId);
      },
      () => {
        if (this.locks.get(gridId) === tail) this.locks.delete(gridId);
      },
    );
    this.locks.set(gridId, tail);
    return next;
  }

  /**
   * FEAT-0879 H9 — a live grid's start, arming, resume and triggered start
   * run one at a time across all grids. Each checks the live budget against
   * the grids already running; two checked side by side would both see the
   * same free budget and together exceed it. Always taken before the grid's
   * own lock, never inside one, so the two cannot wait on each other.
   */
  private withLiveLock<T>(
    gridId: string,
    task: () => Promise<T>,
    unsaved?: GridDocument,
  ): Promise<T> {
    let live: boolean;
    try {
      const grid = unsaved ?? getGrid(gridId);
      live = grid !== undefined && isLiveGrid(grid);
    } catch {
      // Unreadable: the task itself reports it; serialising costs nothing.
      live = true;
    }
    if (!live) return this.withGridLock(gridId, task);
    return this.withGridLock(LIVE_START_LOCK, () => this.withGridLock(gridId, task));
  }

  /**
   * BUG-0976 — whether `accountId` executes right now and, where the trader
   * confirmed one, is that account.
   */
  private stillExecutes(
    env: GridRuntimeEnvironment,
    accountId: string,
    confirmed: string = accountId,
  ): boolean {
    return accountId === confirmed && env.live?.executingAccount()?.id === accountId;
  }

  private async runSelfMutation<T>(fn: () => Promise<T> | T): Promise<T> {
    const gen = this.generation;
    this.selfMutationDepth += 1;
    try {
      return await fn();
    } finally {
      this.selfMutationDepth -= 1;
      if (
        this.selfMutationDepth === 0 &&
        this.pendingExternalReconcile &&
        !this.reconcileQueued &&
        this.env &&
        this.generation === gen
      ) {
        this.pendingExternalReconcile = false;
        this.reconcileQueued = true;
        queueMicrotask(() => {
          this.reconcileQueued = false;
          if (this.env && this.generation === gen && this.selfMutationDepth === 0) {
            void this.reconcileAllGrids({ includeStopping: false });
          }
        });
      }
    }
  }

  /** The live grids running on one account. Throws when the stores cannot be read. */
  private runningLiveGridIds(accountId: string): string[] {
    const states = readGridStates();
    return readGrids()
      .filter((grid) => {
        const record = states[grid.id];
        return (
          isLiveGrid(grid) && record?.liveAccountId === accountId && LIVE_GRID_RUNNING.has(record.status)
        );
      })
      .map((grid) => grid.id);
  }

  /** `runningLiveGridIds`, or `null` when unreadable: unread is not free. */
  private readRunningLiveGridIds(accountId: string): string[] | null {
    try {
      return this.runningLiveGridIds(accountId);
    } catch (e) {
      logger.error("alerts", "[GridRuntime] Live grids unreadable while leaving the account", e);
      return null;
    }
  }

  /**
   * ADR-0031 decision 12 — withdraws the resting openings of the live grids on
   * the executing account while its keys still sign, then runs `change` (the
   * switch itself). Positions, their closes and their venue stops stay.
   * `failed` counts what may still rest; `change` runs either way, at the
   * latest after `LEAVE_ACCOUNT_DEADLINE_MS`. With nothing to withdraw and no
   * start under way, `change` runs before this returns. `refused` means another
   * tab runs the account's live grids: only it can withdraw, so nothing
   * changes here.
   */
  public async leaveLiveAccount(
    change: () => void,
  ): Promise<{ failed: number; refused?: boolean }> {
    const env = this.env;
    const elsewhere = env?.live?.accountTradedElsewhere?.();
    if (elsewhere !== undefined && this.readRunningLiveGridIds(elsewhere)?.length !== 0) {
      return { failed: 0, refused: true };
    }
    const accountId =
      env?.live && !env.paperEnabled() ? env.live.executingAccount()?.id : undefined;
    if (env === null || accountId === undefined) {
      change();
      return { failed: 0 };
    }
    // A start holding the lock binds its grid only later: wait for it.
    if (!this.locks.has(LIVE_START_LOCK)) {
      const ids = this.readRunningLiveGridIds(accountId);
      if (ids === null || ids.length === 0) {
        change();
        return { failed: ids === null ? 1 : 0 };
      }
    }
    return this.withdrawThenChange(env, accountId, change);
  }

  private async withdrawThenChange(
    env: GridRuntimeEnvironment,
    accountId: string,
    change: () => void,
  ): Promise<{ failed: number }> {
    let failed = 0;
    let changed = false;
    const changeOnce = () => {
      if (changed) return;
      changed = true;
      change();
    };
    let expire: () => void = () => undefined;
    const expired = new Promise<null>((resolve) => {
      expire = () => resolve(null);
    });
    // Every grid's lock is held until `change` has run: a pass queued meanwhile
    // runs after it, on an account that is no longer the grid's.
    const withdrawFrom = async (ids: string[], index: number): Promise<void> => {
      if (changed) return;
      const id = ids[index];
      if (id === undefined) {
        changeOnce();
        return;
      }
      await this.withGridLock(id, async () => {
        if (changed) return;
        try {
          env.cancelOpeningOrdersOwnedBy(id);
          const settled = await Promise.race([env.settleCancels?.(id), expired]);
          if (settled === null) return;
          failed += settled?.failed ?? 0;
        } catch (e) {
          logger.error("alerts", `[GridRuntime] Openings of ${id} not withdrawn before the switch`, e);
          failed += 1;
        }
        await withdrawFrom(ids, index + 1);
      });
    };
    const locked = this.withGridLock(LIVE_START_LOCK, async () => {
      if (changed) return;
      const ids = this.readRunningLiveGridIds(accountId);
      if (ids === null) {
        failed += 1;
        changeOnce();
        return;
      }
      await withdrawFrom(ids, 0);
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<void>((resolve, reject) => {
      timer = setTimeout(() => {
        try {
          failed = this.countRestingOpenings(env, accountId);
          changeOnce();
          resolve();
        } catch (e) {
          reject(e);
        } finally {
          expire();
        }
      }, LEAVE_ACCOUNT_DEADLINE_MS);
    });
    try {
      await Promise.race([locked, deadline]);
    } finally {
      clearTimeout(timer);
    }
    return { failed };
  }

  /** What may still rest when the wait ran out; never none. */
  private countRestingOpenings(env: GridRuntimeEnvironment, accountId: string): number {
    const ids = new Set(this.readRunningLiveGridIds(accountId) ?? []);
    const resting = env
      .orders()
      .filter((o) => o.botId !== undefined && ids.has(o.botId) && o.tradeSide === "OPEN").length;
    return Math.max(1, resting);
  }

  /**
   * ADR-0031 decision 12 — removing an account destroys its keys, so it is
   * refused while a live grid runs on it: stop the grid first.
   */
  public async removeAccountUnlessHeld(accountId: string, remove: () => void): Promise<boolean> {
    const attempt = () => {
      if (this.readRunningLiveGridIds(accountId)?.length !== 0) return false;
      remove();
      return true;
    };
    if (!this.locks.has(LIVE_START_LOCK)) return attempt();
    return this.withGridLock(LIVE_START_LOCK, async () => attempt());
  }

  /**
   * A live grid whose account no longer exists can reach no venue. It is closed
   * on this device only, so it stops holding budget and can be deleted.
   */
  public endOrphanedGrid(
    gridId: string,
    accountExists: (accountId: string) => boolean,
  ): Promise<GridActionResult> {
    return this.withLiveLock(gridId, async () => {
      const grid = getGrid(gridId);
      if (!grid) return { ok: false, reason: "grid-not-found" };
      const bound = readGridState(gridId)?.liveAccountId;
      if (!isLiveGrid(grid) || bound === undefined || accountExists(bound)) {
        return { ok: false, reason: "account-still-exists" };
      }
      // BUG-0887: no beat reaches this account again, so its fills are booked now.
      try {
        journalOrphanedGridFills(gridId, bound);
      } catch (e) {
        logger.error("alerts", `[GridRuntime] The waiting fills of ${gridId} could not be journalled`, e);
      }
      patchGridState(gridId, {
        status: "closed",
        stopReason: "manual",
        openSlots: [],
        armedAt: undefined,
      });
      this.pendingMarkAnchors.delete(gridId);
      this.heldBack.delete(gridId);
      this.priceStops.delete(gridId);
      this.droppedTrendFilters.delete(gridId);
      this.env?.syncSubscriptions?.();
      return { ok: true };
    });
  }

  /**
   * FEAT-0879 — the venue book a live grid's row is read against; `null` while
   * paper executes or no venue runtime exists. `owed` says a read is still
   * due, so an entry price in it may be from before the last fill (BUG-1037).
   */
  public liveBook(seen?: SeenGridStores): (GridBook & { owed?: boolean }) | null {
    const env = this.env;
    if (!env?.live || env.paperEnabled()) return null;
    return { ...this.buildBook(env, seen), owed: env.live.bookOwed() };
  }

  /** FEAT-1052 — the grid's positions without a venue stop, on its own executing account. */
  public stoplessPositions(gridId: string, seen?: SeenGrid): StoplessPosition[] {
    return this.whileExecuting(gridId, (env) => env.stopless?.list(gridId), seen);
  }

  /** BUG-1039 — what the grid did to its positions' stops, or why it opens nothing beside them. */
  public stopNotices(gridId: string, seen?: SeenGrid): StopNotice[] {
    return this.whileExecuting(gridId, (env) => env.stopNotices?.(gridId), seen);
  }

  /** What `read` lists, while the grid runs on the account executing now. */
  private whileExecuting<T>(
    gridId: string,
    read: (env: GridRuntimeEnvironment) => T[] | undefined,
    seen?: SeenGrid,
  ): T[] {
    const env = this.env;
    if (!env || env.paperEnabled()) return [];
    const listed = read(env) ?? [];
    // The usual case, asked on every refresh of the list: no store read.
    if (listed.length === 0) return [];
    try {
      // Another grid's run must not decide whether this one's warning shows.
      const { grid, record } =
        seen?.grid.id === gridId ? seen : { grid: getGrid(gridId), record: readGridState(gridId) };
      // An ended run closed its positions: there is nothing left to say.
      if (!grid || record?.status === "closed" || this.checkLiveRun(grid, env, record) !== null) return [];
    } catch {
      return [];
    }
    return listed;
  }

  /**
   * FEAT-1052 — "Close now": the trader's close of a position the venue keeps
   * without a stop. Nothing goes out unless a fresh read still shows that
   * position, on the grid's account, without one. The grid then ends as after
   * a stop at the venue.
   */
  public async closeStopless(
    gridId: string,
    side: "long" | "short",
    positionId: string,
  ): Promise<GridActionResult> {
    const capturedGen = this.generation;
    const result = await this.withGridLock<GridActionResult>(gridId, async () => {
      const env = this.env;
      if (this.generation !== capturedGen || !env?.stopless) return { ok: false, reason: "not-configured" };
      const grid = getGrid(gridId);
      if (!grid) return { ok: false, reason: "grid-not-found" };
      if (!this.runtimeExecuting(env)) return { ok: false, reason: "paper-trading-off" };
      const elsewhere = () => this.checkLiveRun(grid, env, readGridState(gridId));
      const before = elsewhere();
      if (before !== null) return before;
      const verdict = await env.stopless.checkClose(grid, side, positionId);
      // The read awaited the venue: the account may have been switched.
      const after = elsewhere();
      if (after !== null) return after;
      if (verdict !== "ok") return { ok: false, reason: `stopless-close:${verdict}` };
      return this.stopGridInternal(gridId, "manual", positionId);
    });
    if (!result.ok) {
      logger.warn("alerts", `[GridRuntime] Close of the ${side} position of grid ${gridId}: ${result.reason}`);
    }
    return result;
  }

  /** BUG-0918 — `liveBook` for a rewrite of a grid: an owed book may miss a fill. */
  public liveEditBook(): GridBook | null {
    const book = this.liveBook();
    if (book === null || !this.env?.live?.bookOwed()) return book;
    return { ...book, bookUnreadable: true };
  }

  private buildBook(env: GridRuntimeEnvironment, seen?: SeenGridStores): GridBook {
    let grids: GridDocument[] = [];
    let states: Record<string, GridRuntimeRecord> = {};
    let unreadable = env.bookUnreadable();
    try {
      ({ grids, states } = seen ?? { grids: readGrids(), states: readGridStates() });
    } catch {
      unreadable = true;
    }
    return {
      executingAccount: this.executingAccountOf(env),
      positions: env.positions(),
      orders: env.orders(),
      activeGrids: grids.filter((grid) => sharesBook(grid, env)).map((grid) => ({
        grid,
        status: states[grid.id]?.status ?? "armed",
      })),
      bookUnreadable: unreadable,
    };
  }

  private reservedBalanceByOtherGrids(
    excludeGridId: string,
    env: GridRuntimeEnvironment,
  ): Decimal {
    let grids: GridDocument[];
    let states: Record<string, GridRuntimeRecord>;
    try {
      grids = readGrids();
      states = readGridStates();
    } catch {
      return new Decimal(0);
    }
    const feeRate = env.feeRate();
    let total = new Decimal(0);
    for (const other of grids) {
      if (other.id === excludeGridId || !sharesBook(other, env)) continue;
      const status = states[other.id]?.status ?? "armed";
      if (!isGridOccupyingSlot(status)) continue;
      const otherSlots = this.computeSlots(other, env, states[other.id]);
      if (!otherSlots.ok) continue;
      total = total.plus(gridExposure(otherSlots.slots, feeRate).reserveWithFees);
    }
    return total;
  }

  /**
   * FEAT-0851 — the grid's range in prices for this run. An absolute grid reads
   * its own fields; a relative one is resolved by the core from the run's
   * anchor (ADR-0027 point 12) and has none before it starts.
   */
  private resolveRange(
    grid: GridDocument,
    rangeAnchor: string | undefined,
  ): GridRunRange {
    try {
      return resolveGridRunRange(grid, rangeAnchor);
    } catch (e) {
      logger.error("alerts", `[GridRuntime] Range of ${grid.id} could not be resolved`, e);
      return { ok: false, reason: "range-unresolved" };
    }
  }

  /**
   * FEAT-0879 (C2) — the stops of this run's range: a relative range carries
   * its stop in the range, and a trailed run's stop has moved with its window.
   * The live grid's venue stop must hold these, which the document alone does
   * not state. Empty when the run's range cannot be resolved.
   */
  public runRangeStops(gridId: string): { stop?: Decimal; upperStop?: Decimal } {
    try {
      const grid = getGrid(gridId);
      if (grid === undefined) return {};
      const record = readGridState(gridId);
      const range = this.resolveRange(grid, record?.rangeAnchor);
      if (!range.ok) return {};
      const trailed = trailedRunRange(grid, range, record?.trailShifts ?? 0);
      if (!trailed.ok) return {};
      return {
        ...(trailed.stop !== undefined ? { stop: trailed.stop } : {}),
        ...(trailed.upperStop !== undefined ? { upperStop: trailed.upperStop } : {}),
      };
    } catch (e) {
      logger.warn("alerts", `[GridRuntime] Range stops of ${gridId} could not be read`, e);
      return {};
    }
  }

  /**
   * FEAT-0851 — the close of the last closed candle of the evaluation
   * timeframe: the anchor of a manual start (ADR-0027 point 12).
   *
   * Only the bucket that just ended counts. An older close belongs to a series
   * nothing has refreshed — a dropped subscription leaves candles behind, which
   * is what `isSeriesObserved` exists for — and anchoring a run on it would fix
   * the ladder and the relative stop on a price the market has left.
   */
  private lastClosedCandle(
    grid: GridDocument,
    env: GridRuntimeEnvironment,
  ): EvaluationCandle | undefined {
    const stepMs = safeTfToMs(grid.evaluation_timeframe);
    const nowMs = env.now ? env.now() : Date.now();
    const fresh = env
      .readCandles(grid.symbol, grid.evaluation_timeframe)
      .filter((c) => {
        const closeMs = c.open_time_ms + stepMs;
        return closeMs <= nowMs && closeMs + stepMs > nowMs;
      });
    return fresh.at(-1);
  }

  /**
   * FEAT-0851 — the anchor of a manual start: a fetched close, falling back to
   * the observed series when the fetch is unavailable or fails.
   *
   * The fetch is the primary source because it does not depend on a
   * subscription the `armed` grid does not hold; the fallback keeps a start
   * working when the venue cannot be reached and the symbol is charted anyway.
   */
  private async anchorClose(
    grid: GridDocument,
    env: GridRuntimeEnvironment,
  ): Promise<string | undefined> {
    if (env.fetchClosedClose) {
      try {
        const fetched = await env.fetchClosedClose(grid.symbol, grid.evaluation_timeframe);
        if (fetched !== undefined) return fetched;
      } catch (e) {
        logger.warn(
          "alerts",
          `[GridRuntime] Closed candle of ${grid.id} could not be fetched`,
          e,
        );
      }
    }
    return this.lastClosedCandle(grid, env)?.close;
  }

  /**
   * The ladder of this run. A neutral grid splits it at the line nearest
   * `startPrice`, the live price its run started at (FEAT-0871); without one
   * it has no ladder. A trailing grid's window has moved `trailShifts` steps
   * (FEAT-0872); the slots it moved past are `retired`.
   */
  private ladderOf(
    grid: GridDocument,
    env: GridRuntimeEnvironment,
    run: GridRunPlacement = {},
    retiredWanted: ReadonlySet<number> = new Set(),
  ):
    | {
        ok: true;
        range: GridRange;
        lines: Decimal[];
        priceStep?: Decimal;
        slots: GridSlot[];
        retired: GridSlot[];
      }
    | { ok: false; reason: string } {
    const resolved = this.resolveRange(grid, run.rangeAnchor);
    if (!resolved.ok) return resolved;
    const steps = env.symbolSteps(grid.symbol);
    // BUG-0898: unrounded lines make the venue reject an opening or move it to
    // another line, which breaks the one-level gap. A live grid does not start
    // on a guess; paper fills at any price and keeps its unrounded ladder.
    if (isLiveGrid(grid) && !(isPositiveStep(steps.priceStep) && isPositiveStep(steps.quantityStep))) {
      return { ok: false, reason: SYMBOL_STEPS_UNKNOWN };
    }
    const ladder = buildGridLadder(grid, resolved, steps, run, retiredWanted);
    // BUG-0899: a level under the venue's minimum is rejected at placement and
    // leaves a hole in the ladder, a missing opening or take-profit leg.
    const min = steps.minQuantity;
    if (
      ladder.ok &&
      isLiveGrid(grid) &&
      min !== undefined &&
      ladder.slots.some((slot) => slot.quantity.lt(min))
    ) {
      return { ok: false, reason: GRID_BELOW_MIN_QUANTITY };
    }
    return ladder;
  }

  /**
   * The slots of this run's current window; see `ladderOf`. Retired slots are
   * built only for the indices in `retiredWanted`.
   */
  private computeSlots(
    grid: GridDocument,
    env: GridRuntimeEnvironment,
    run: GridRunPlacement = {},
    retiredWanted?: ReadonlySet<number>,
  ): { ok: true; slots: GridSlot[]; retired: GridSlot[] } | { ok: false; reason: string } {
    const ladder = this.ladderOf(grid, env, run, retiredWanted);
    if (!ladder.ok) return ladder;
    return { ok: true, slots: ladder.slots, retired: ladder.retired };
  }

  /**
   * FEAT-0874 — the refusal reason of the liquidation gate, or `null` to go on.
   * The grid fills at its own leverage (FEAT-0876: every grid states one).
   */
  private liquidationGateOf(
    grid: GridDocument,
    slots: readonly GridSlot[],
    rangeAnchor: string | undefined,
    env: GridRuntimeEnvironment,
    trailShifts = 0,
  ): { refusal: string } | { risks: GridLiquidationRisk[] } {
    if (grid.leverage === undefined) return { refusal: GRID_LEVERAGE_REQUIRED };
    const resolved = this.resolveRange(grid, rangeAnchor);
    if (!resolved.ok) return { refusal: resolved.reason };
    // FEAT-0876: a trailed run's relative stop moved with its window; clamped
    // as the ladder clamps the shift count.
    const range = trailedRunRange(
      grid,
      resolved,
      Math.min(trailShifts, grid.trailing?.max_shifts ?? 0),
    );
    if (!range.ok) return { refusal: range.reason };
    const gate = gridLiquidationGate({
      slots,
      leverage: new Decimal(grid.leverage),
      feeRate: env.feeRate(),
      tiers: env.positionTiers(grid.symbol),
      stops: protectiveStopPrices(gridPriceStops(grid, range.stop, range.upperStop)),
    });
    if (gate.verdict === "refused") return { refusal: gate.reason };
    return { risks: gate.verdict === "confirm" ? gate.risks : [] };
  }

  /** FEAT-0907 — where a ladder that depends on the start price would sit now. */
  private armingPlacement(grid: GridDocument, env: GridRuntimeEnvironment): GridRunPlacement {
    if (grid.relative_range === undefined && grid.side !== "neutral") return {};
    const price = env.referencePrice(grid.symbol);
    if (price === null) return {};
    return {
      rangeAnchor: grid.relative_range === undefined ? undefined : price.toString(),
      startPrice: grid.side === "neutral" ? price.toString() : undefined,
    };
  }

  /**
   * FEAT-0874 — the gate a grid with a trigger passes when it is armed, so the
   * trader answers it now rather than learning at the trigger that the start
   * was refused. An absolute one-directional ladder is known in full and is
   * checked in full; a relative or neutral one only learns its prices at the
   * start, so arming names what can already be told: no price stop, or tiers
   * the venue did not state. The full gate runs again when the trigger fires.
   */
  private armingGateOf(
    grid: GridDocument,
    env: GridRuntimeEnvironment,
  ): { refusal: string } | { risks: GridLiquidationRisk[] } {
    if (grid.relative_range === undefined && grid.side !== "neutral") {
      const slots = this.computeSlots(grid, env);
      if (slots.ok) return this.liquidationGateOf(grid, slots.slots, undefined, env);
    }
    const risks: GridLiquidationRisk[] = [];
    // A relative range carries its own stop on each losing side (point 12).
    if (grid.relative_range === undefined) {
      const stops = protectiveStopPrices(gridPriceStops(grid));
      if (gridDirections(grid.side).some((direction) => stops[direction] === null)) {
        risks.push("no-price-stop");
      }
    }
    const tiers = env.positionTiers(grid.symbol);
    if (tiers === undefined || tiers.length === 0) risks.push("tiers-unknown");
    return { risks };
  }

  /** FEAT-0874 — load the venue's tiers; unknown tiers are a risk the gate names. */
  private async loadPositionTiers(grid: GridDocument, env: GridRuntimeEnvironment): Promise<void> {
    if (!env.ensurePositionTiers) return;
    try {
      await env.ensurePositionTiers(grid.symbol);
    } catch (e) {
      logger.warn("alerts", `[GridRuntime] Tiers of ${grid.symbol} could not be loaded`, e);
    }
  }

  /**
   * The account a grid may act on now. A live grid needs its ports here; its
   * own checks run in `checkLiveStart`, and a running one is held to the
   * account stored beside it (`checkLiveRun`).
   */
  private checkGridAccount(
    grid: GridDocument,
    env: GridRuntimeEnvironment,
  ): GridActionResult | null {
    if (isLiveGrid(grid)) {
      return env.live ? null : { ok: false, reason: LIVE_RUNTIME_MISSING };
    }
    if (!isGridPaperOnly(grid)) {
      return { ok: false, reason: "level-not-supported" };
    }
    if (gridAccountUnavailable(grid, executingBotAccount(env.paperEnabled()))) {
      return { ok: false, reason: "paper-trading-off" };
    }
    return null;
  }
  /**
   * Whether the runtime may act at all. A tick or a stop used to need the
   * paper book; a live grid runs while an exchange account executes instead
   * (ADR-0031). Each grid's own account check still decides whether it may.
   */
  private runtimeExecuting(env: GridRuntimeEnvironment): boolean {
    return env.paperEnabled() || env.live?.executingAccount() != null;
  }

  /** ADR-0031 decision 3 — the account bots execute on, live accounts included. */
  private executingAccountOf(env: GridRuntimeEnvironment): BotAccount | null {
    return executingBotAccount(env.paperEnabled(), env.live?.executingAccount()?.id ?? null);
  }

  /**
   * FEAT-0879 — every check of a live start, arming or resume (ADR-0031
   * decisions 3, 6, 7, 11). `bind` is the trader's own confirmation or
   * arming; a triggered start and a resume hold to `boundAccountId`.
   */
  private async checkLiveStart(
    grid: GridDocument,
    env: GridRuntimeEnvironment,
    bind: boolean,
    boundAccountId: string | undefined,
  ): Promise<LiveGridCheck> {
    const live = env.live;
    if (!live) return { ok: false, reason: LIVE_RUNTIME_MISSING };
    const otherLiveBudgets = this.otherLiveBudgets(grid.id);
    if (otherLiveBudgets === null) return { ok: false, reason: "state-unreadable" };
    const executing = live.executingAccount();
    const shape: LiveGridContext = {
      limits: live.limits(),
      otherLiveBudgets,
      paperEnabled: env.paperEnabled(),
      executing,
      bind,
      boundAccountId,
      policy: live.confirmations(),
      venue: null,
    };
    // The checks that need no venue run first, so a refused start costs no
    // request and names its cause at once.
    if (liveGridPrecheck(grid, shape) !== null) return checkLiveGrid(grid, shape);
    let venue: LiveVenueSettings | null = null;
    if (executing !== null) {
      try {
        venue = await live.venueSettings(grid.symbol, executing.id);
      } catch (e) {
        logger.warn("alerts", `[GridRuntime] Venue settings of ${grid.symbol} could not be read`, e);
      }
    }
    return checkLiveGrid(grid, { ...shape, venue });
  }

  /**
   * FEAT-0879 — the venue's slot check of a live start or resume. A check
   * that cannot be read refuses: a slot nobody could see is not a free one.
   */
  private liveSlotConflict(
    grid: GridDocument,
    env: GridRuntimeEnvironment,
    includePositions: boolean,
  ): GridActionResult | null {
    if (!isLiveGrid(grid)) return null;
    if (!env.live) return { ok: false, reason: LIVE_RUNTIME_MISSING };
    try {
      const conflict = env.live.slotConflict(grid, { includePositions });
      return conflict === null ? null : { ok: false, reason: `slot-conflict:${conflict.reason}` };
    } catch (e) {
      logger.warn("alerts", `[GridRuntime] Venue slot check of ${grid.id} could not be read`, e);
      return { ok: false, reason: "slot-conflict:unreadable" };
    }
  }

  /** A running live grid acts only on its own bound, executing account. */
  private checkLiveRun(
    grid: GridDocument,
    env: GridRuntimeEnvironment,
    record: GridRuntimeRecord | undefined,
  ): GridActionResult | null {
    if (!isLiveGrid(grid)) return null;
    return gridAccountUnavailable(grid, this.executingAccountOf(env), record?.liveAccountId)
      ? { ok: false, reason: "account_unavailable" }
      : null;
  }

  /**
   * The budgets of every other live grid holding one (decision 6), or `null`
   * when the stores cannot be read.
   */
  private otherLiveBudgets(gridId: string): Decimal | null {
    try {
      return liveBudgetsOf(readGrids(), readGridStates(), gridId);
    } catch {
      return null;
    }
  }


  /**
   * Start a grid. A grid with a `start_trigger` is armed instead: it goes to
   * `waiting` and starts on the first close its trigger reads true (FEAT-0851).
   */
  public async startGrid(gridId: string, options: GridStartOptions = {}): Promise<GridActionResult> {
    return this.withLiveLock(
      gridId,
      () => this.startGridInternal(gridId, undefined, options),
      options.unsavedGrid,
    );
  }

  /** FEAT-0851 — return a waiting grid to `armed`. It holds nothing, so nothing is undone. */
  public async disarmGrid(gridId: string): Promise<GridActionResult> {
    return this.withGridLock(gridId, async () => {
      let state: GridRuntimeRecord | undefined;
      try {
        state = readGridState(gridId);
      } catch {
        return { ok: false, reason: "state-unreadable" };
      }
      if (state?.status !== "waiting") {
        return { ok: false, reason: `invalid-state:${state?.status ?? "armed"}` };
      }
      patchGridState(gridId, { status: "armed", armedAt: undefined });
      this.env?.syncSubscriptions?.();
      return { ok: true };
    });
  }

  /**
   * `trigger` is set only when the start trigger fired: the grid is then
   * `waiting` and `trigger.anchor` is the close it fired on.
   */
  private async startGridInternal(
    gridId: string,
    trigger?: { anchor: string },
    options: GridStartOptions = {},
  ): Promise<GridActionResult> {
    const env = this.requireEnv();
    const unsaved = options.unsavedGrid;
    // Storing the copy must never replace a grid that is already there.
    if (unsaved !== undefined && (unsaved.id !== gridId || getGrid(gridId) !== undefined)) {
      return { ok: false, reason: "grid-changed" };
    }
    const grid = unsaved ?? getGrid(gridId);
    if (!grid) return { ok: false, reason: "grid-not-found" };
    if (env.bookUnreadable()) return { ok: false, reason: "book-unreadable" };

    const accountErr = this.checkGridAccount(grid, env);
    if (accountErr) return accountErr;

    // Set once the grid is persisted as active or waiting; a failure past this point must undo it.
    let rollback: (() => void) | null = null;
    // BUG-0887: the account orders may have gone to when something throws from there on.
    let placingOn: string | undefined;
    try {
      const canonical = ruleSchema.validateGrid(grid);
      // BUG-0976: the trader confirmed this exact document; anything else
      // stored while the request waited for the live lock is a new question.
      if (
        options.expectedGridRevision !== undefined &&
        JSON.stringify(canonical) !== options.expectedGridRevision
      ) {
        return { ok: false, reason: "grid-changed" };
      }
      // FEAT-0876: no new exposure at a leverage the grid does not state.
      if (canonical.leverage === undefined) return { ok: false, reason: GRID_LEVERAGE_REQUIRED };
      let prevState: GridRuntimeRecord | undefined;
      try {
        prevState = readGridState(canonical.id);
      } catch {
        return { ok: false, reason: "state-unreadable" };
      }
      const startableFrom =
        trigger !== undefined
          ? prevState?.status === "waiting"
          : prevState === undefined || prevState.status === "armed" || prevState.status === "closed";
      if (!startableFrom) {
        return { ok: false, reason: `invalid-state:${prevState?.status ?? "armed"}` };
      }
      if (prevState?.status === "closed") {
        const hasResidual =
          env.orders().some((o) => o.origin === "bot" && o.botId === canonical.id) ||
          env
            .positions()
            .some(
              (p) =>
                p.origin === "bot" &&
                p.botId === canonical.id &&
                new Decimal(p.amount).gt(0),
            );
        if (hasResidual) {
          return { ok: false, reason: "exposure-remaining" };
        }
      }

      // FEAT-0879 (ADR-0031 decision 3): the trader's start or arming binds
      // the executing account; a triggered start holds to the stored one.
      let liveAccountId: string | undefined;
      if (isLiveGrid(canonical)) {
        // BUG-0976: a start that waited for the lock asks the venue nothing
        // once the confirmed account no longer executes.
        const confirmed = options.expectedAccountId;
        if (env.live && confirmed !== undefined && !this.stillExecutes(env, confirmed)) {
          return { ok: false, reason: "account_unavailable" };
        }
        const live = await this.checkLiveStart(
          canonical,
          env,
          trigger === undefined,
          prevState?.liveAccountId,
        );
        if (!live.ok) return { ok: false, reason: live.reason };
        liveAccountId = live.accountId;
        // BUG-0976: the venue read above yields, and the caller may have waited
        // for the lock. Before anything is bound to this account.
        if (!this.stillExecutes(env, liveAccountId, options.expectedAccountId)) {
          return { ok: false, reason: "account_unavailable" };
        }
      }

      const arming = canonical.start_trigger !== undefined && trigger === undefined;
      // Everything the start waits for is loaded here, before the document is
      // checked again below: each await lets an edit or a delete land.
      await env.ensureSymbolMeta?.(canonical.symbol);
      // BUG-0899: without the venue's minimum no level can be checked against
      // it. Asked of a start and an arming only; a running, resumed or
      // reconciled grid keeps its legs. A refused triggered start is not
      // deferred (see RETRYABLE_START_REFUSALS): the run closes with
      // start_refused so the reason is seen, as with unknown symbol steps.
      const steps = env.symbolSteps(canonical.symbol);
      if (isLiveGrid(canonical) && !isPositiveStep(steps.minQuantity)) {
        // With no steps either, the metadata is missing as a whole: say that.
        const stepsKnown = isPositiveStep(steps.priceStep) && isPositiveStep(steps.quantityStep);
        return { ok: false, reason: stepsKnown ? MIN_QUANTITY_UNKNOWN : SYMBOL_STEPS_UNKNOWN };
      }
      await this.loadPositionTiers(canonical, env);
      // Point 12: a relative range anchors on the close the trigger fired on,
      // or on the last closed candle for a manual start; never on a live price.
      // The manual anchor is fetched here, before the start is validated below:
      // the observed series is empty for a symbol no chart follows.
      const manualAnchor =
        canonical.relative_range !== undefined && trigger === undefined && !arming
          ? await this.anchorClose(canonical, env)
          : undefined;
      // The await yields: a delete or an edit may have landed meanwhile.
      // Start only the document that is still stored and matches what was validated.
      const current = unsaved ?? getGrid(canonical.id);
      if (!current) return { ok: false, reason: "grid-not-found" };
      // Compare the whole canonical document, not the strategy hash: the hash does not
      // cover every field (level_count, for one), so it would miss a real edit.
      if (
        JSON.stringify(ruleSchema.validateGrid(current)) !== JSON.stringify(canonical)
      ) {
        return { ok: false, reason: "grid-changed" };
      }
      // BUG-0976: the loads above yield too. From here to the write and the
      // first order nothing does.
      if (liveAccountId !== undefined && !this.stillExecutes(env, liveAccountId)) {
        return { ok: false, reason: "account_unavailable" };
      }
      // BUG-0888: before the binding is written, after which a waiting fill
      // would be journalled under the new account. After the loads, so a
      // refused start does not release anything for an edited grid.
      if (
        liveAccountId !== undefined &&
        env.releaseReboundFills?.(canonical.id, prevState?.liveAccountId, liveAccountId) === false
      ) {
        return { ok: false, reason: "fills-unjournalled" };
      }
      const book = this.buildBook(env);
      const conflict = findGridSlotConflict(canonical.symbol, canonical.side, canonical.id, book);
      if (conflict !== null) {
        return { ok: false, reason: `slot-conflict:${conflict.reason}` };
      }
      const venueConflict = this.liveSlotConflict(canonical, env, true);
      if (venueConflict !== null) return venueConflict;

      const startEpoch = this.bookEpoch;
      const restorePrevState = (): void => {
        // BUG-0862: a book reset since closed this run and a delete removed it;
        // a failed start undoes neither.
        if (this.bookEpoch !== startEpoch || getGrid(canonical.id) === undefined) return;
        if (prevState) {
          writeGridState(canonical.id, prevState);
        } else {
          clearGridState(canonical.id);
        }
      };

      // ADR-0027 point 11: a grid with a trigger is armed, not started. It
      // holds nothing while it waits; only the liquidation gate is asked now
      // (FEAT-0874), so a risk is accepted or refused before the trigger fires.
      if (arming) {
        // FEAT-0907: the same fee check the start runs. An absolute
        // one-directional ladder is known now; a relative or neutral one is
        // read on the current price, and the trigger's start asks again.
        const armedSlots = this.computeSlots(canonical, env, this.armingPlacement(canonical, env));
        if (armedSlots.ok && gridSlotsBelowFee(armedSlots.slots, env.feeRate())) {
          return { ok: false, reason: GRID_SPACING_BELOW_FEE };
        }
        const armingGate = this.armingGateOf(canonical, env);
        if ("refusal" in armingGate) return { ok: false, reason: armingGate.refusal };
        const confirmed = confirmsRisks(options, armingGate.risks);
        if (armingGate.risks.length > 0 && !confirmed) {
          return { ok: false, reason: liquidationUnconfirmedReason(armingGate.risks) };
        }
        if (unsaved !== undefined) saveGrid(canonical);
        patchGridState(canonical.id, {
          status: "waiting",
          liveAccountId,
          armedAt: env.now ? env.now() : Date.now(),
          // FEAT-0904: a waiting grid has no run; the ended one's figure goes.
          funding: undefined,
          stopReason: undefined,
          startRefusedReason: undefined,
          placementRefused: undefined,
          openingsWait: undefined,
          rangeAnchor: undefined,
          startPrice: undefined,
          trailShifts: undefined,
          lastTrailAnchorMs: undefined,
          // FEAT-0874: what the trader accepted holds for this strategy and
          // these risks only; any edit, or a new risk at the trigger, asks again.
          liquidationRiskAcceptedHash: confirmed ? ruleSchema.gridContentHash(canonical) : undefined,
          liquidationRisksAccepted: confirmed ? armingGate.risks : undefined,
          lastEvaluatedAnchorMs: undefined,
          lastTrendFilter: null,
          trendAnchorMs: undefined,
          trendUnread: undefined,
          openSlots: [],
        });
        // BUG-1033: an arming reported as failed must not wait and start later.
        rollback = restorePrevState;
        if (liveAccountId !== undefined) env.bindOpenings?.(canonical.id, prevState?.liveAccountId, liveAccountId);
        env.syncSubscriptions?.();
        return { ok: true };
      }

      // Point 12: a relative range anchors on the close the trigger fired on,
      // or on the last closed candle for a manual start; never on a live price.
      const rangeAnchor =
        canonical.relative_range === undefined ? undefined : (trigger?.anchor ?? manualAnchor);
      if (canonical.relative_range !== undefined && rangeAnchor === undefined) {
        return { ok: false, reason: "range-anchor-unavailable" };
      }
      // BUG-0875: without a price nothing tells a resting level from one that
      // crosses the book, so the start is refused rather than placed blind.
      // FEAT-0871: a neutral run also splits its ladder at this price, so it
      // is read before the slots are built.
      const livePrice = env.referencePrice(canonical.symbol);
      if (canonical.side === "neutral" && livePrice === null) {
        return { ok: false, reason: "price-unavailable" };
      }
      const startPrice =
        canonical.side === "neutral" && livePrice !== null ? livePrice.toString() : undefined;
      const slotsRes = this.computeSlots(canonical, env, { rangeAnchor, startPrice });
      if (!slotsRes.ok) return slotsRes;
      // A ladder whose cycle loses to its fees only ever pays them.
      if (gridSlotsBelowFee(slotsRes.slots, env.feeRate())) {
        return { ok: false, reason: GRID_SPACING_BELOW_FEE };
      }

      if (livePrice === null) {
        return { ok: false, reason: "price-unavailable" };
      }

      // FEAT-0874 (ADR-0027 point 17): a start whose liquidation comes before
      // its stop is refused; one that cannot be checked needs the trader's word.
      const strategyHash = ruleSchema.gridContentHash(canonical);
      const gate = this.liquidationGateOf(canonical, slotsRes.slots, rangeAnchor, env);
      if ("refusal" in gate) return { ok: false, reason: gate.refusal };
      const acceptedAtArming = prevState?.liquidationRisksAccepted ?? [];
      const accepted =
        confirmsRisks(options, gate.risks) ||
        (trigger !== undefined &&
          prevState?.liquidationRiskAcceptedHash === strategyHash &&
          gate.risks.every((risk) => acceptedAtArming.includes(risk)));
      if (gate.risks.length > 0 && !accepted) {
        return { ok: false, reason: liquidationUnconfirmedReason(gate.risks) };
      }

      const exposure = gridExposure(slotsRes.slots, env.feeRate());
      const reservedByOthers = this.reservedBalanceByOtherGrids(canonical.id, env);
      const freeForGrid = Decimal.max(0, env.availableBalance().minus(reservedByOthers));
      if (freeForGrid.lt(exposure.reserveWithFees)) {
        return { ok: false, reason: "insufficient-balance" };
      }

      const nowMs = env.now ? env.now() : Date.now();
      const allFills = env.fills();
      const startedAfterFillId =
        allFills.length > 0 ? allFills[allFills.length - 1].fillId : undefined;

      if (unsaved !== undefined) saveGrid(canonical);
      const startedState = patchGridState(canonical.id, {
        status: "active",
        liveAccountId,
        startedAt: nowMs,
        startedAfterFillId,
        lastTrendFilter: null,
        trendAnchorMs: undefined,
        trendUnread: undefined,
        stopReason: undefined,
        openSlots: [],
        rangeAnchor,
        startPrice,
        trailShifts: undefined,
        lastTrailAnchorMs: undefined,
        // FEAT-0904: a live start refuses a position already on the grid's side,
        // so every position of this run is counted from its own opening.
        funding: isLiveGrid(canonical) ? {} : undefined,
        // BUG-0896: the start price is the first gap; nothing above it buys yet.
        lastTouch: { price: livePrice.toString(), direction: "start" },
        // FEAT-0876: what the trader accepted holds for this run's strategy, so
        // a resume asks only for a risk it did not accept, or after an edit.
        liquidationRiskAcceptedHash: gate.risks.length > 0 ? strategyHash : undefined,
        liquidationRisksAccepted: gate.risks.length > 0 ? gate.risks : undefined,
        armedAt: undefined,
        startRefusedReason: undefined,
        placementRefused: undefined,
        openingsWait: undefined,
      });
      // BUG-0887: from here on a refusal may leave a fill behind, also from an
      // order the venue never answered.
      let ordersSentOn: string | undefined;
      rollback = restorePrevState;
      if (liveAccountId !== undefined) env.bindOpenings?.(canonical.id, prevState?.liveAccountId, liveAccountId);
      placingOn = liveAccountId;

      // ADR-0027 point 13: only the start may open through the price, and only
      // when the document says so. Every later pass holds those levels back.
      const placement = await this.placeMissingOrders(
        canonical,
        slotsRes.slots,
        startedState,
        strategyHash,
        env,
        { openThroughPrice: canonical.open_on_start === true },
      );
      if (placement.placed + placement.failed > 0) ordersSentOn = liveAccountId;
      if (placement.failed > 0 || placement.aborted === true) {
        await this.runSelfMutation(() => {
          this.runOwnSync(() => {
            env.cancelOrdersOwnedBy(canonical.id);
            env.syncBook?.();
          });
        });
        restorePrevState();
        return {
          ok: false,
          reason:
            placement.aborted === true
              ? GRID_INTERRUPTED
              : (placement.firstError ?? "start-order-refused"),
          ...(placement.refusal !== undefined ? { refusal: placement.refusal } : {}),
          ...(ordersSentOn !== undefined ? { ordersSentOn } : {}),
        };
      }
      env.syncSubscriptions?.();
      return { ok: true };
    } catch (e) {
      // Anything thrown after activation must not leave the grid persisted as active
      // with orders that may already be placed. Cancel what it owns, then restore.
      if (rollback !== null) {
        try {
          await this.runSelfMutation(() => {
            this.runOwnSync(() => {
              env.cancelOrdersOwnedBy(gridId);
              env.syncBook?.();
            });
          });
        } catch (cleanupErr) {
          logger.error("alerts", `[GridRuntime] Start rollback failed for ${gridId}`, cleanupErr);
        }
        rollback();
      }
      const sent = placingOn !== undefined ? { ordersSentOn: placingOn } : {};
      if (isRuleRefusedError(e)) {
        return { ok: false, ...ruleRefusalOf(e), ...sent };
      }
      logger.error("alerts", `[GridRuntime] Failed to start grid ${gridId}`, e);
      return { ok: false, reason: "start-failed", ...sent };
    }
  }

  public async pauseGrid(gridId: string): Promise<GridActionResult> {
    return this.withGridLock(gridId, async () => {
      const grid = getGrid(gridId);
      if (!grid) return { ok: false, reason: "grid-not-found" };
      const state = readGridState(gridId);
      if (
        state?.status === "closed" ||
        state?.status === "stopping" ||
        state?.status === "waiting"
      ) {
        return { ok: false, reason: `invalid-state:${state.status}` };
      }
      // Pause stops new opening placements while counter-orders and stop-out remain active.
      patchGridState(gridId, { status: "paused" });
      return { ok: true };
    });
  }

  /**
   * BUG-0900 — a live grid whose position the venue made smaller on its own.
   * Its orders are withdrawn and it is paused; its position stays, since
   * flattening it is a market order only the trader may ask for. A resume is
   * refused until the grid is stopped.
   */
  public async haltGrid(gridId: string, reason: "position_mismatch"): Promise<GridActionResult> {
    return this.withGridLock(gridId, async () => {
      const env = this.env;
      if (!env) return { ok: false, reason: "not-configured" };
      const state = readGridState(gridId);
      if (state === undefined || (state.status !== "active" && state.status !== "paused")) {
        return { ok: false, reason: `invalid-state:${state?.status ?? "armed"}` };
      }
      patchGridState(gridId, { status: "paused", stopReason: reason });
      try {
        this.runOwnSync(() => {
          env.cancelOrdersOwnedBy(gridId);
          env.syncBook?.();
        });
      } catch (e) {
        logger.error("alerts", `[GridRuntime] Failed to withdraw the orders of halted grid ${gridId}`, e);
        return { ok: false, reason: "cancel-failed" };
      }
      return { ok: true };
    });
  }

  public async resumeGrid(gridId: string, options: GridStartOptions = {}): Promise<GridActionResult> {
    return this.withLiveLock(gridId, async () => {
      const env = this.requireEnv();
      const grid = getGrid(gridId);
      if (!grid) return { ok: false, reason: "grid-not-found" };
      if (env.bookUnreadable()) return { ok: false, reason: "book-unreadable" };

      const state = readGridState(gridId);
      if (state?.status !== "paused") {
        return { ok: false, reason: `invalid-state:${state?.status ?? "armed"}` };
      }
      // BUG-0900: its position no longer matches what the run books.
      if (state.stopReason === "position_mismatch") {
        return { ok: false, reason: "position-mismatch" };
      }
      // BUG-0862: a book reset does not take this lock; it may close the grid
      // while the awaits below yield, and a resume must not undo it.
      const resumeEpoch = this.bookEpoch;
      const accountErr = this.checkGridAccount(grid, env);
      if (accountErr) return accountErr;

      let canonical: GridDocument;
      try {
        canonical = ruleSchema.validateGrid(grid);
      } catch (e) {
        if (isRuleRefusedError(e)) {
          return { ok: false, ...ruleRefusalOf(e) };
        }
        logger.error("alerts", `[GridRuntime] Failed to validate grid ${gridId} on resume`, e);
        return { ok: false, reason: "resume-validation-failed" };
      }
      // BUG-0976: an edit while the resume waited for the live lock is a
      // new question, not the one the trader answered.
      if (
        options.expectedGridRevision !== undefined &&
        JSON.stringify(canonical) !== options.expectedGridRevision
      ) {
        return { ok: false, reason: "grid-changed" };
      }
      // FEAT-0876: a resume opens again, so it needs what a start needs.
      if (canonical.leverage === undefined) return { ok: false, reason: GRID_LEVERAGE_REQUIRED };
      // FEAT-0879: a live resume is checked like a start, on the bound account.
      let liveAccountId: string | undefined;
      if (isLiveGrid(canonical)) {
        const live = await this.checkLiveStart(canonical, env, false, state.liveAccountId);
        if (!live.ok) return { ok: false, reason: live.reason };
        liveAccountId = live.accountId;
        // BUG-0976: the account the trader confirmed, still executing.
        if (!this.stillExecutes(env, liveAccountId, options.expectedAccountId)) {
          return { ok: false, reason: "account_unavailable" };
        }
      }

      await env.ensureSymbolMeta?.(canonical.symbol);
      await this.loadPositionTiers(canonical, env);
      // The awaits yield: an edit or a delete may have landed meanwhile.
      const current = getGrid(gridId);
      if (!current) return { ok: false, reason: "grid-not-found" };
      if (JSON.stringify(ruleSchema.validateGrid(current)) !== JSON.stringify(canonical)) {
        return { ok: false, reason: "grid-changed" };
      }
      if (this.bookEpoch !== resumeEpoch || readGridState(gridId)?.status !== "paused") {
        return { ok: false, reason: GRID_INTERRUPTED };
      }
      // BUG-0976: the loads above yield; nothing does from here to the orders.
      if (liveAccountId !== undefined && !this.stillExecutes(env, liveAccountId)) {
        return { ok: false, reason: "account_unavailable" };
      }

      const book = this.buildBook(env);
      const conflict = findGridSlotConflict(canonical.symbol, canonical.side, canonical.id, book);
      if (conflict !== null) {
        return { ok: false, reason: `slot-conflict:${conflict.reason}` };
      }
      const venueConflict = this.liveSlotConflict(canonical, env, false);
      if (venueConflict !== null) return venueConflict;

      const precheckSlots = this.computeSlots(canonical, env, state);
      if (!precheckSlots.ok) return precheckSlots;

      // FEAT-0876: the liquidation gate of a start (ADR-0027 point 17), on the
      // run's current window. A risk accepted for this strategy is not asked again.
      const strategyHash = ruleSchema.gridContentHash(canonical);
      const gate = this.liquidationGateOf(
        canonical,
        precheckSlots.slots,
        state.rangeAnchor,
        env,
        state.trailShifts,
      );
      if ("refusal" in gate) return { ok: false, reason: gate.refusal };
      const acceptedForRun = state.liquidationRisksAccepted ?? [];
      const accepted =
        confirmsRisks(options, gate.risks) ||
        (state.liquidationRiskAcceptedHash === strategyHash &&
          gate.risks.every((risk) => acceptedForRun.includes(risk)));
      if (gate.risks.length > 0 && !accepted) {
        return { ok: false, reason: liquidationUnconfirmedReason(gate.risks) };
      }

      const openOrdersBefore = env
        .orders()
        .filter((o) => o.origin === "bot" && o.botId === gridId && !isClosingOrder(o)).length;
      patchGridState(gridId, {
        status: "active",
        // BUG-0911: the filter may have been edited while paused.
        trendAnchorMs: undefined,
        trendUnread: undefined,
        // BUG-0896: a pause leaves no record of where the price went; the
        // price it resumes at is the new first gap.
        ...this.restartTouch(canonical.symbol, env),
        liquidationRiskAcceptedHash: gate.risks.length > 0 ? strategyHash : undefined,
        liquidationRisksAccepted: gate.risks.length > 0 ? gate.risks : undefined,
      });
      let reconcileRes: GridActionResult;
      try {
        reconcileRes = await this.reconcileGridUnlocked(canonical, env);
      } catch (e) {
        // A throw must take the same revert path as a refused reconcile, not leave
        // the grid persisted as active while the caller is told it failed.
        logger.error("alerts", `[GridRuntime] Reconcile failed on resume of ${gridId}`, e);
        reconcileRes = { ok: false, reason: "resume-failed" };
      }
      if (!reconcileRes.ok) {
        const openOrdersAfter = env
          .orders()
          .filter((o) => o.origin === "bot" && o.botId === gridId && !isClosingOrder(o)).length;
        // A reset since closed the run; reverting would reopen it as paused.
        if (openOrdersAfter === openOrdersBefore && this.bookEpoch === resumeEpoch) {
          patchGridState(gridId, {
            status: "paused",
            liquidationRiskAcceptedHash: state.liquidationRiskAcceptedHash,
            liquidationRisksAccepted: state.liquidationRisksAccepted,
          });
        }
        env.syncSubscriptions?.();
        return reconcileRes;
      }
      env.syncSubscriptions?.();
      return { ok: true };
    });
  }

  /**
   * Stop a grid cleanly using strict cancel-before-close ordering:
   * 1. Persist `status: "stopping"` (enables crash recovery on restart).
   * 2. Cancel all resting orders owned by `gridId` BEFORE touching the position.
   * 3. Close any remaining owned position through `OrderGate`.
   * 4. Persist `status: "closed"`.
   */
  public async stopGrid(
    gridId: string,
    reason: GridStopReason = "manual",
  ): Promise<GridActionResult> {
    const capturedGen = this.generation;
    return this.withGridLock(gridId, async () => {
      if (this.generation !== capturedGen || !this.env) {
        return { ok: false, reason: "not-configured" };
      }
      return this.stopGridInternal(gridId, reason);
    });
  }

  private async stopGridInternal(
    gridId: string,
    reason: GridStopReason,
    closeFirst?: string,
  ): Promise<GridActionResult> {
    const env = this.env;
    if (!env) return { ok: false, reason: "not-configured" };
    const grid = getGrid(gridId);
    if (!grid) return { ok: false, reason: "grid-not-found" };

    const existingState = readGridState(gridId);
    // A waiting grid holds nothing: stopping it only disarms it (FEAT-0851).
    if (existingState?.status === "waiting") {
      patchGridState(gridId, { status: "armed", armedAt: undefined });
      env.syncSubscriptions?.();
      return { ok: true };
    }
    if (!this.runtimeExecuting(env)) return { ok: false, reason: "paper-trading-off" };
    // BUG-0910: on any other account the book shows nothing of this run, and
    // the stop would mark it closed while its position stays on the venue.
    const elsewhere = () => this.checkLiveRun(grid, env, existingState);
    const wrongAccount = elsewhere();
    if (wrongAccount !== null) return wrongAccount;
    if (env.bookUnreadable()) return { ok: false, reason: "book-unreadable" };

    const hasOwnedExposure =
      env.orders().some((o) => o.origin === "bot" && o.botId === grid.id) ||
      env
        .positions()
        .some((p) => p.origin === "bot" && p.botId === grid.id && gridOwnedAmount(p).gt(0));
    if (existingState?.status === "closed" && !hasOwnedExposure) {
      return { ok: true };
    }

    // BUG-0910: an ended live run owns no position any more. Only its leftover
    // orders are withdrawn: marking it stopping would claim, and market-close,
    // whatever sits on that symbol and side now.
    const ordersOnly = existingState?.status === "closed" && isLiveGrid(grid);

    const cancelFailure = ordersOnly ? "leftover-cancel-failed" : "cancel-failed";

    return this.runSelfMutation(async () => {
      // Step 1: Durable pre-stop marker so a crash between cancel and close recovers.
      if (!ordersOnly) patchGridState(gridId, { status: "stopping", stopReason: reason });

      // Step 2: Cancel resting orders FIRST so no intervening tick fills a new entry.
      try {
        this.runOwnSync(() => {
          env.cancelOrdersOwnedBy(grid.id);
          env.syncBook?.();
        });
      } catch (e) {
        logger.error("alerts", `[GridRuntime] Failed to cancel orders for grid ${gridId}`, e);
        return { ok: false, reason: cancelFailure };
      }
      // A venue cancels asynchronously: close only once every order is gone,
      // or a resting leg could fill against the position being closed.
      const settled = await env.settleCancels?.(grid.id);
      if (settled !== undefined && settled.failed > 0) {
        logger.error(
          "alerts",
          `[GridRuntime] ${settled.failed} order(s) of grid ${gridId} were not withdrawn; nothing closed`,
        );
        return { ok: false, reason: cancelFailure };
      }

      if (ordersOnly) return { ok: true };

      // Step 3: Close owned positions SECOND via OrderGate — both of a neutral
      // grid (ADR-0027 point 14), each only for the grid's share.
      const owned = env
        .positions()
        .filter((p) => p.origin === "bot" && p.botId === grid.id && gridOwnedAmount(p).gt(0));
      // The unprotected position goes first, in case the other close fails.
      const first = owned.findIndex((p) => p.positionId === closeFirst);
      if (first > 0) owned.unshift(...owned.splice(first, 1));
      for (const position of owned) {
        // The cancel and each close await the venue: an account switched
        // meanwhile ends the stop here, still `stopping`.
        const switched = elsewhere();
        if (switched !== null) return switched;
        try {
          await this.callOwnOrderOp(env, position.positionId, () =>
            env.closePosition({
              symbol: position.symbol,
              positionSide: position.side,
              // Only the grid's share. A permitted manual add stays open.
              amount: gridOwnedAmount(position),
              // Stamped like the ladder's close legs: a paper toggle that races this
              // close is refused by the bot-provenance checks instead of going live.
              origin: "bot",
              attribution: {
                botId: grid.id,
                ruleId: grid.id,
                strategyHash: ruleSchema.gridContentHash(grid),
              },
              // A live close is named, or its fill — the stop-out's loss —
              // never reaches the journal and the daily-loss count (C5).
              ...(isLiveGrid(grid) ? { clientId: gridExitClientId(grid.id, position.side) } : {}),
            }),
          );
          this.runOwnSync(() => env.syncBook?.());
        } catch (e) {
          logger.error("alerts", `[GridRuntime] Failed to close position for grid ${gridId}`, e);
          return { ok: false, reason: "close-refused" };
        }
        // A manual stop is still the bot's exit; without this the track record
        // drops the PnL of the very close the trader requested. Recorded per
        // close, so a neutral grid whose second close fails keeps the first.
        const stillOwned = env
          .positions()
          .some(
            (p) =>
              p.positionId === position.positionId &&
              p.origin === "bot" &&
              p.botId === grid.id &&
              gridOwnedAmount(p).gt(0),
          );
        if (!stillOwned) env.recordBotExit(position.positionId);
      }
      if (owned.length > 0) {
        const leftover = env
          .positions()
          .find((p) => p.origin === "bot" && p.botId === grid.id && gridOwnedAmount(p).gt(0));
        if (leftover) {
          return { ok: false, reason: "position-remaining" };
        }
      }

      const switchedClosing = elsewhere();
      if (switchedClosing !== null) return switchedClosing;

      // Step 4: Only mark closed once both orders and position are clear.
      patchGridState(gridId, { status: "closed", stopReason: reason, openSlots: [] });
      this.pendingMarkAnchors.delete(gridId);
      this.heldBack.delete(gridId);
      this.priceStops.delete(gridId);
      this.droppedTrendFilters.delete(gridId);
      env.syncSubscriptions?.();
      return { ok: true };
    });
  }

  public async reconcileGrid(gridId: string): Promise<GridActionResult> {
    const capturedGen = this.generation;
    return this.withGridLock(gridId, async () => {
      const env = this.env;
      if (!env || this.generation !== capturedGen) {
        return { ok: false, reason: "not-configured" };
      }
      const grid = getGrid(gridId);
      if (!grid) return { ok: false, reason: "grid-not-found" };
      return this.reconcileGridUnlocked(grid, env);
    });
  }

  private async reconcileGridUnlocked(
    grid: GridDocument,
    env: GridRuntimeEnvironment,
  ): Promise<GridActionResult> {
    if (env.bookUnreadable()) return { ok: false, reason: "book-unreadable" };
    let canonical: GridDocument;
    try {
      canonical = ruleSchema.validateGrid(grid);
    } catch (e) {
      logger.error("alerts", `[GridRuntime] Stored grid ${grid.id} failed validation`, e);
      // A refused document says which rule; anything else only that the check failed.
      const rule = isRuleRefusedError(e) ? ruleRefusalOf(e) : undefined;
      this.notePlacement(
        grid.id,
        rule ? (rule.refusal ?? { reason: rule.reason }) : { reason: "reconcile-validation-failed" },
        undefined,
      );
      return { ok: false, reason: "reconcile-validation-failed" };
    }
    const accountErr = this.checkGridAccount(canonical, env);
    if (accountErr) return accountErr;

    let runtime: GridRuntimeRecord | undefined;
    try {
      runtime = readGridState(grid.id);
    } catch {
      return { ok: false, reason: "state-unreadable" };
    }
    const liveErr = this.checkLiveRun(canonical, env, runtime);
    if (liveErr) return liveErr;
    if (runtime?.status === "stopping") {
      return this.stopGridInternal(grid.id, runtime.stopReason ?? "manual");
    }
    if (
      runtime === undefined ||
      runtime.status === "closed" ||
      runtime.status === "armed" ||
      runtime.status === "waiting"
    ) {
      this.heldBack.delete(grid.id);
      this.priceStops.delete(grid.id);
      return { ok: true };
    }

    // FEAT-0876: an opening order of a run stored before every grid stated
    // its leverage carries none and would fill at the account's; it goes.
    if (canonical.leverage === undefined) {
      await this.runSelfMutation(() => {
        this.runOwnSync(() => {
          env.cancelOpeningOrdersOwnedBy(canonical.id);
          env.syncBook?.();
        });
      });
    }

    await env.ensureSymbolMeta?.(canonical.symbol);
    const slotsRes = this.computeSlots(
      canonical,
      env,
      runtime,
      this.slotsInUse(canonical.id, runtime, env),
    );
    if (!slotsRes.ok) {
      this.notePlacement(canonical.id, { reason: slotsRes.reason }, undefined);
      await this.retryBlockedWithdrawal(canonical, env);
      return slotsRes;
    }

    const strategyHash = ruleSchema.gridContentHash(canonical);
    const placement = await this.placeMissingOrders(
      canonical,
      slotsRes.slots,
      runtime,
      strategyHash,
      env,
      { retired: slotsRes.retired },
    );
    if (placement.aborted === true) return { ok: false, reason: GRID_INTERRUPTED };
    if (placement.failed > 0) {
      return {
        ok: false,
        reason: placement.firstError ?? "reconcile-order-refused",
        ...(placement.refusal !== undefined ? { refusal: placement.refusal } : {}),
      };
    }
    return { ok: true };
  }

  /**
   * BUG-1034 — keep what the last pass could not place, for the trader to read.
   * For display only: failing to store it must not end the pass or undo a start.
   */
  private notePlacement(
    gridId: string,
    refused: GridPlacementRefusal | undefined,
    wait: GridRuntimeRecord["openingsWait"],
  ): void {
    try {
      const state = readGridState(gridId);
      if (state?.status !== "active" && state?.status !== "paused") return;
      if (
        state.openingsWait === wait &&
        JSON.stringify(state.placementRefused) === JSON.stringify(refused)
      ) {
        return;
      }
      patchGridState(gridId, { placementRefused: refused, openingsWait: wait });
    } catch (e) {
      logger.warn("alerts", `[GridRuntime] The placement outcome of ${gridId} was not stored`, e);
    }
  }

  /**
   * FEAT-0872 — the slot indices a run still has something on: open per its
   * record, an order resting, or a fill this run. A trailed window rebuilds
   * only these of the slots it moved past.
   */
  private slotsInUse(
    gridId: string,
    runtime: GridRuntimeRecord,
    env: GridRuntimeEnvironment,
  ): Set<number> {
    const inUse = new Set<number>(runtime.openSlots ?? []);
    const note = (clientOrderId: string | undefined | null): void => {
      const parsed = parseGridOrderClientId(clientOrderId);
      if (parsed !== null && parsed.gridId === gridId) inUse.add(parsed.slotIndex);
    };
    for (const order of env.orders()) {
      if (order.origin === "bot" && order.botId === gridId) note(order.clientOrderId);
    }
    for (const fill of runFillsSince(env.fills(), runtime.startedAt, runtime.startedAfterFillId)) {
      note(fill.clientOrderId);
    }
    return inUse;
  }

  private async placeMissingOrders(
    grid: GridDocument,
    slots: readonly GridSlot[],
    runtime: GridRuntimeRecord | undefined,
    strategyHash: string,
    env: GridRuntimeEnvironment,
    options: { openThroughPrice?: boolean; retired?: readonly GridSlot[] } = {},
  ): Promise<{
    placed: number;
    failed: number;
    firstError?: string;
    refusal?: GridPlacementRefusal;
    aborted?: boolean;
  }> {
    // Taken before any await, so a reset meanwhile still ends this pass.
    const placementGen = this.generation;
    const placementEpoch = this.bookEpoch;
    // BUG-0911: openings need the filter's answer on the last closed candle.
    // Read first: a "false" withdraws orders the plan below must not count.
    let trendUnread = false;
    if (grid.trend_filter !== undefined && runtime?.status === "active") {
      trendUnread = !(await this.renewTrendAnswer(grid, runtime, env));
      runtime = readGridState(grid.id) ?? runtime;
      if ((runtime.trendUnread === true) !== trendUnread && readGridState(grid.id) !== undefined) {
        runtime = patchGridState(grid.id, { trendUnread: trendUnread || undefined });
      }
    }
    // FEAT-0872: slots a trailing window moved past never open again, but one
    // still holding a position keeps (or regains) its closing order.
    const retired = options.retired ?? [];
    const retiredIndices = new Set(retired.map((slot) => slot.index));
    const allSlots = retired.length === 0 ? slots : [...retired, ...slots];
    const ownedOrders = env
      .orders()
      .filter((o) => o.origin === "bot" && o.botId === grid.id);
    const restingByClientId = new Map<string, PaperOrder>();
    // FEAT-0871: counter-orders and positions are kept per direction, because
    // a neutral grid closes a long and a short position from one ladder.
    const allocatedCloseQty = new Map<GridDirection, Decimal>();
    let cumulativeOpeningNotional = new Decimal(0);
    for (const order of ownedOrders) {
      if (order.clientOrderId) restingByClientId.set(order.clientOrderId, order);
      if (isCounterOrder(order)) {
        const direction = orderDirection(order);
        allocatedCloseQty.set(
          direction,
          (allocatedCloseQty.get(direction) ?? new Decimal(0)).plus(new Decimal(order.qty)),
        );
      } else if (!isClosingOrder(order) && order.price && order.qty) {
        cumulativeOpeningNotional = cumulativeOpeningNotional.plus(
          new Decimal(order.price).times(new Decimal(order.qty)),
        );
      }
    }

    const ownedPositions = ownedPositionsOf(grid.id, env.positions());
    let totalPositionAmount = new Decimal(0);
    let cumulativeGridNotional = cumulativeOpeningNotional;
    const remainingCloseQty = new Map<GridDirection, Decimal>();
    for (const [direction, position] of ownedPositions) {
      const amount = new Decimal(position.amount);
      totalPositionAmount = totalPositionAmount.plus(amount);
      // BUG-1037: an unknown entry counts at the ladder's highest price, so the
      // risk limits see too much rather than nothing.
      const entry = new Decimal(position.entryPrice);
      const counted = entry.gt(0)
        ? entry
        : Decimal.max(0, ...allSlots.flatMap((slot) => [slot.openPrice, slot.closePrice]));
      cumulativeGridNotional = cumulativeGridNotional.plus(amount.times(counted));
      remainingCloseQty.set(
        direction,
        Decimal.max(0, amount.minus(allocatedCloseQty.get(direction) ?? new Decimal(0))),
      );
    }

    const runFills = runFillsSince(
      env.fills(),
      runtime?.startedAt,
      runtime?.startedAfterFillId,
    );
    // One pass over the run's fills, oldest first, so each slot keeps its latest leg.
    const latestSlotFill = new Map<number, "open" | "close">();
    let lastOwnFill: OwnFill | null = null;
    for (const fill of runFills) {
      const parsed = parseGridOrderClientId(fill.clientOrderId);
      if (parsed !== null && parsed.gridId === grid.id) {
        latestSlotFill.set(parsed.slotIndex, parsed.leg);
        lastOwnFill = { fillId: fill.fillId, slotIndex: parsed.slotIndex, leg: parsed.leg };
      }
    }
    const lastTouched = lastTouchedLine(allSlots, lastOwnFill, runtime);

    // Reconcile durable open-slot inventory so fill eviction past MAX_FILLS
    // cannot revert an open un-countered slot into a fresh opening order.
    const prevOpenSlots = runtime?.openSlots ?? [];
    const openSlotSet = new Set<number>(prevOpenSlots);
    const hasCounterOrders = ownedOrders.some(isCounterOrder);
    if (totalPositionAmount.lte(0) && !hasCounterOrders) {
      openSlotSet.clear();
    } else {
      for (const slot of allSlots) {
        const openId = gridSlotOpenClientId(grid.id, slot.index);
        const closeId = gridSlotCloseClientId(grid.id, slot.index);
        const fill = latestSlotFill.get(slot.index);
        if (restingByClientId.has(closeId) || fill === "open") {
          openSlotSet.add(slot.index);
        } else if (restingByClientId.has(openId) || fill === "close") {
          openSlotSet.delete(slot.index);
        }
      }
    }

    const nextOpenSlots = [...openSlotSet].sort((a, b) => a - b);
    const openSlotsChanged =
      nextOpenSlots.length !== prevOpenSlots.length ||
      nextOpenSlots.some((val, i) => val !== prevOpenSlots[i]);
    if (openSlotsChanged && runtime !== undefined) {
      patchGridState(grid.id, { openSlots: nextOpenSlots });
    }

    const range = this.resolveRange(grid, runtime?.rangeAnchor);
    if (!range.ok) {
      this.notePlacement(grid.id, { reason: range.reason }, undefined);
      await this.retryBlockedWithdrawal(grid, env);
      return { placed: 0, failed: 1, firstError: range.reason };
    }
    // A trailed ladder reaches past the start range (FEAT-0872); its bounds
    // are the outer lines of every slot it still places, retired ones included.
    let lowerBound = range.lower;
    let upperBound = range.upper;
    for (const slot of allSlots) {
      lowerBound = Decimal.min(lowerBound, slot.openPrice, slot.closePrice);
      upperBound = Decimal.max(upperBound, slot.openPrice, slot.closePrice);
    }
    // The relative range's stop moves with the window; `stop_out` does not.
    const stopRange = trailedRunRange(grid, range, runtime?.trailShifts ?? 0);
    // FEAT-0873: a running grid (paused included: its stop stays armed) is
    // watched for its pure price stops from here on.
    if (
      (runtime?.status === "active" || runtime?.status === "paused") &&
      !this.firingPriceStops.has(grid.id)
    ) {
      const stops = gridPriceStops(
        grid,
        stopRange.ok ? stopRange.stop : undefined,
        stopRange.ok ? stopRange.upperStop : undefined,
      );
      if (stops.length > 0) {
        this.priceStops.set(grid.id, { symbol: grid.symbol.trim().toUpperCase(), stops });
      } else {
        this.priceStops.delete(grid.id);
      }
    }
    // FEAT-0876: a run stored before every grid stated its leverage keeps
    // closing, but opens nothing at a leverage the gate never checked.
    const openLeverage = grid.leverage !== undefined ? new Decimal(grid.leverage) : null;
    const canPlaceOpen =
      runtime?.status === "active" &&
      !trendUnread &&
      runtime.lastTrendFilter !== false &&
      openLeverage !== null;

    let placed = 0;
    let failed = 0;
    let firstError: string | undefined;
    let refusal: GridPlacementRefusal | undefined;
    // BUG-0875: read once per pass, from the price the paper book fills against.
    const referencePrice = env.referencePrice(grid.symbol);
    let heldBackLong: Decimal | null = null;
    let heldBackShort: Decimal | null = null;
    let heldBackAny = false;
    let aborted = false;

    await this.runSelfMutation(async () => {
      for (const slot of allSlots) {
        const openId = gridSlotOpenClientId(grid.id, slot.index);
        const closeId = gridSlotCloseClientId(grid.id, slot.index);
        if (restingByClientId.has(openId) || restingByClientId.has(closeId)) continue;
        // BUG-0862: every order is awaited; a book reset or a delete in between
        // ends this pass, whose plan was made for a book that is gone.
        if (!this.placementStillValid(grid.id, placementGen, placementEpoch)) {
          aborted = true;
          break;
        }

        const lastFill = latestSlotFill.get(slot.index);
        const slotIsOpen = lastFill === "open" || openSlotSet.has(slot.index);
        const ownedPosition = ownedPositions.get(slot.side);
        if (slotIsOpen) {
          const remaining = remainingCloseQty.get(slot.side) ?? new Decimal(0);
          if (ownedPosition && remaining.gt(0)) {
            const counter = counterOrderOf(slot, "open");
            if (counter.price.gte(lowerBound) && counter.price.lte(upperBound)) {
              const closeQty = Decimal.min(slot.quantity, remaining);
              const positionAmount = new Decimal(ownedPosition.amount);
              try {
                await this.callOwnOrderOp(env, ownedPosition.positionId, () =>
                  env.placeGridOrder({
                    symbol: grid.symbol,
                    gridSide: slot.side,
                    leg: "close",
                    price: counter.price,
                    qty: closeQty,
                    clientId: closeId,
                    attribution: {
                      botId: grid.id,
                      ruleId: grid.id,
                      strategyHash,
                    },
                    positionId: ownedPosition.positionId,
                    positionAmount,
                  }),
                );
                remainingCloseQty.set(slot.side, remaining.minus(closeQty));
                placed += 1;
              } catch (e) {
                failed += 1;
                if (firstError === undefined) {
                  firstError = e instanceof Error ? e.message : String(e);
                  refusal = placementRefusalOf(e);
                }
                logger.warn(
                  "alerts",
                  `[GridRuntime] Counter-order placement failed for ${grid.id} slot ${slot.index}`,
                  e,
                );
              }
            }
          }
          // Never fall through to placing a duplicate opening order on an open slot.
          continue;
        }

        if (!canPlaceOpen || retiredIndices.has(slot.index)) continue;

        const openTarget = counterOrderOf(slot, "close");
        if (openTarget.price.lt(lowerBound) || openTarget.price.gt(upperBound)) continue;
        // The line it would close on: reaching it is what lets the level rest.
        const releaseLine = counterOrderOf(slot, "open").price;

        // BUG-0875: an opening order on the wrong side of the price is not a
        // grid level, it is a market order at a taker fee. Hold it back until
        // the price has passed its line, so every level enters as a maker.
        // A grid started with `open_on_start` takes those levels at once instead:
        // its opening order is placed at the level's own line, so it fills at the
        // price or better and never beyond the level it stands for.
        const opensThroughPrice = options.openThroughPrice === true && referencePrice !== null;
        if (
          !opensThroughPrice &&
          (referencePrice === null ||
            !restsAsMaker(slot.side, openTarget.price, referencePrice) ||
            !clearsLastTouched(slot.side, openTarget.price, lastTouched))
        ) {
          heldBackAny = true;
          if (referencePrice !== null) {
            if (slot.side === "long") {
              heldBackLong = heldBackLong === null ? releaseLine : Decimal.min(heldBackLong, releaseLine);
            } else {
              heldBackShort = heldBackShort === null ? releaseLine : Decimal.max(heldBackShort, releaseLine);
            }
          }
          continue;
        }

        try {
          await this.callOwnOrderOp(env, ownedPosition?.positionId, () =>
            env.placeGridOrder({
              symbol: grid.symbol,
              gridSide: slot.side,
              leg: "open",
              price: openTarget.price,
              qty: slot.quantity,
              clientId: openId,
              attribution: {
                botId: grid.id,
                ruleId: grid.id,
                strategyHash,
              },
              pendingGridNotional: cumulativeGridNotional,
              ...(openLeverage !== null ? { leverage: openLeverage } : {}),
            }),
          );
          cumulativeGridNotional = cumulativeGridNotional.plus(openTarget.price.times(slot.quantity));
          placed += 1;
        } catch (e) {
          failed += 1;
          if (firstError === undefined) {
            firstError = e instanceof Error ? e.message : String(e);
            refusal = placementRefusalOf(e);
          }
          logger.warn(
            "alerts",
            `[GridRuntime] Opening order placement failed for ${grid.id} slot ${slot.index}`,
            e,
          );
        }
      }
      if (placed > 0) {
        this.runOwnSync(() => env.syncBook?.());
      }
    });
    // A reset after the last placement still ends this run (BUG-0862).
    if (!aborted && !this.placementStillValid(grid.id, placementGen, placementEpoch)) {
      aborted = true;
    }

    if (aborted) {
      this.heldBack.delete(grid.id);
      return { placed, failed, firstError, aborted: true };
    }
    if (trendUnread && openLeverage !== null) {
      // The lines watched before stay watched, so a crossing is still recorded.
      const before = this.heldBack.get(grid.id);
      this.heldBack.set(grid.id, {
        symbol: grid.symbol.trim().toUpperCase(),
        longThreshold: before?.longThreshold ?? null,
        shortThreshold: before?.shortThreshold ?? null,
        unpriced: false,
        retry: true,
        notBefore: (env.now ? env.now() : Date.now()) + TREND_RETRY_MS,
      });
    } else if (heldBackAny && canPlaceOpen) {
      this.heldBack.set(grid.id, {
        symbol: grid.symbol.trim().toUpperCase(),
        longThreshold: heldBackLong,
        shortThreshold: heldBackShort,
        unpriced: referencePrice === null,
      });
    } else {
      this.heldBack.delete(grid.id);
    }
    this.notePlacement(
      grid.id,
      refusal,
      heldBackAny && canPlaceOpen ? (referencePrice === null ? "no-price" : "price") : undefined,
    );
    // BUG-0912: after the closes, because a refused cancel holds placements.
    await this.retryBlockedWithdrawal(grid, env);

    return { placed, failed, firstError, refusal };
  }

  /**
   * Withdraws the openings a blocking trend filter forbids and waits for the
   * venue, so a refusal is read here and not by the next stop (BUG-0912).
   */
  private async withdrawBlockedOpenings(gridId: string, env: GridRuntimeEnvironment): Promise<void> {
    const attempts = (this.trendWithdrawals.get(gridId)?.attempts ?? 0) + 1;
    this.trendWithdrawals.set(gridId, { at: env.now ? env.now() : Date.now(), attempts });
    await this.runSelfMutation(() => {
      this.runOwnSync(() => {
        env.cancelOpeningOrdersOwnedBy(gridId);
        env.syncBook?.();
      });
    });
    const settled = env.settleCancels?.(gridId);
    if (settled === undefined) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unanswered = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), TREND_SETTLE_MS);
    });
    const answer = await Promise.race([settled, unanswered]).finally(() => clearTimeout(timer));
    // The back-off counts from here, or a timed-out wait would be asked again at once.
    this.trendWithdrawals.set(gridId, { at: env.now ? env.now() : Date.now(), attempts });
    if (answer === null || answer.failed > 0) {
      logger.warn("alerts", `[GridRuntime] Openings of ${gridId} not confirmed withdrawn; retried`);
    }
  }

  /**
   * BUG-0912 — while the filter blocks, an opening still resting was not
   * withdrawn: asked for again with a back-off, and watched on price ticks.
   */
  private async retryBlockedWithdrawal(grid: GridDocument, env: GridRuntimeEnvironment): Promise<void> {
    const stillResting = () => {
      const state = readGridState(grid.id);
      return (
        grid.trend_filter !== undefined &&
        (state?.status === "active" || state?.status === "paused") &&
        state.lastTrendFilter === false &&
        env
          .orders()
          .some(
            (o) =>
              o.origin === "bot" &&
              o.botId === grid.id &&
              parseGridOrderClientId(o.clientOrderId)?.leg === "open",
          )
      );
    };
    if (!stillResting()) {
      this.trendWithdrawals.delete(grid.id);
      return;
    }
    const nowMs = () => (env.now ? env.now() : Date.now());
    const last = this.trendWithdrawals.get(grid.id);
    const wait =
      last === undefined ? 0 : Math.min(TREND_RETRY_MS * 2 ** (last.attempts - 1), TREND_WITHDRAW_MAX_MS);
    if (last === undefined || nowMs() - last.at >= wait) {
      // A throw must not end the pass: the retry is armed below.
      try {
        await this.withdrawBlockedOpenings(grid.id, env);
      } catch (e) {
        logger.error("alerts", `[GridRuntime] Openings of ${grid.id} could not be withdrawn`, e);
      }
    }
    if (!stillResting()) return;
    const held = this.heldBack.get(grid.id);
    this.heldBack.set(grid.id, {
      symbol: grid.symbol.trim().toUpperCase(),
      longThreshold: held?.longThreshold ?? null,
      shortThreshold: held?.shortThreshold ?? null,
      unpriced: false,
      retry: true,
      notBefore: nowMs() + TREND_RETRY_MS,
    });
  }

  /**
   * BUG-0911 — makes sure the stored trend answer is the one of the last closed
   * candle, reading the filter now when it is older. False when it cannot be
   * read: the stored answer stays, and nothing opens on it.
   */
  private async renewTrendAnswer(
    grid: GridDocument,
    runtime: GridRuntimeRecord,
    env: GridRuntimeEnvironment,
  ): Promise<boolean> {
    // A throw must not stop the pass: counter-orders and price stops follow it.
    try {
      const candle = this.lastClosedCandle(grid, env);
      if (candle === undefined) return false;
      const anchorMs = candle.open_time_ms;
      if (runtime.trendAnchorMs === anchorMs) return true;

      // No deferred anchor: a mark update must not replay a stop on a candle
      // this read only asked about the filter.
      const ctx = this.buildEvaluationContext(grid, anchorMs, env, false);
      if (!ctx || !this.seriesCurrent(grid, ctx, anchorMs)) return false;
      // A feed missing here may just not be polled yet (a fresh load). Dropping
      // the filter for an outage (ADR-0029) stays with the candle close.
      if (feedsNamedBy(grid.trend_filter).some((f) => !(ctx.feeds && f in ctx.feeds))) return false;
      const status = ruleSchema.evaluateGrid(grid, ctx, runtime.rangeAnchor).trend_filter?.status;
      if (status !== "true" && status !== "false") return false;
      const passes = status === "true";

      // Cancelled before the answer is recorded: a withdrawal that throws is
      // retried by the next read, a refused one by the pass (BUG-0912).
      if (!passes) await this.withdrawBlockedOpenings(grid.id, env);
      patchGridState(grid.id, {
        lastTrendFilter: passes,
        trendAnchorMs: anchorMs,
        ...(passes && runtime.lastTrendFilter === false ? this.restartTouch(grid.symbol, env) : {}),
      });
      return true;
    } catch (e) {
      logger.error("alerts", `[GridRuntime] Trend filter of ${grid.id} could not be read`, e);
      return false;
    }
  }

  /**
   * BUG-0911 — whether every series of `ctx` reaches the candle that had closed
   * last when the anchor closed. A lagging one answers from the past.
   */
  private seriesCurrent(grid: GridDocument, ctx: EvaluationContext, anchorMs: number): boolean {
    const closeMs = anchorMs + safeTfToMs(grid.evaluation_timeframe);
    return Object.entries(ctx.candles).every(([tf, series]) => {
      const last = series.at(-1);
      return last !== undefined && last.open_time_ms + 2 * safeTfToMs(tf) > closeMs;
    });
  }

  private reportDroppedTrendFilter(
    grid: GridDocument,
    feeds: readonly string[],
    env: GridRuntimeEnvironment,
  ): void {
    const sorted = [...feeds].sort();
    const outageKey = sorted.join(",");
    if (this.droppedTrendFilters.get(grid.id) === outageKey) return;
    this.droppedTrendFilters.set(grid.id, outageKey);
    try {
      env.onDroppedTrendFilter?.({
        ruleId: grid.id,
        name: grid.name,
        symbol: grid.symbol,
        feeds: sorted,
      });
    } catch (e) {
      logger.error("alerts", `[GridRuntime] onDroppedTrendFilter failed for ${grid.id}`, e);
    }
  }

  /**
   * Re-evaluate any grids on `symbol` that deferred a candle anchor while
   * awaiting mark-candle cache hydration.
   */
  public async notifyMarkCandlesUpdated(symbol: string, _timeframe: string): Promise<void> {
    const env = this.env;
    if (!env || !this.runtimeExecuting(env) || env.bookUnreadable()) return;
    if (this.pendingMarkAnchors.size === 0) return;

    let grids: GridDocument[];
    try {
      grids = readGrids();
    } catch {
      return;
    }

    const normSym = symbol.trim().toUpperCase();
    for (const grid of grids) {
      if (grid.symbol.trim().toUpperCase() !== normSym) continue;
      const pendingAnchor = this.pendingMarkAnchors.get(grid.id);
      if (pendingAnchor === undefined) continue;
      this.pendingMarkAnchors.delete(grid.id);
      await this.onGridCandleClose(grid.symbol, grid.evaluation_timeframe, pendingAnchor);
    }
  }

  public async onGridCandleClose(
    symbol: string,
    timeframe: string,
    anchorMs: number,
  ): Promise<void> {
    const env = this.env;
    if (!env || !this.runtimeExecuting(env) || env.bookUnreadable()) return;

    let grids: GridDocument[];
    let allStates: Record<string, GridRuntimeRecord>;
    try {
      grids = readGrids();
      allStates = readGridStates();
    } catch {
      return;
    }

    const normSym = symbol.trim().toUpperCase();
    const tasks: Array<Promise<void>> = [];
    for (const grid of grids) {
      if (
        grid.symbol.trim().toUpperCase() !== normSym ||
        grid.evaluation_timeframe !== timeframe
      ) {
        continue;
      }

      const current = allStates[grid.id];
      if (current === undefined || !isGridWatchingMarket(current.status)) {
        continue;
      }
      if (
        current.lastEvaluatedAnchorMs !== undefined &&
        anchorMs <= current.lastEvaluatedAnchorMs
      ) {
        continue;
      }

      const capturedGen = this.generation;
      tasks.push(
        // A waiting live grid's trigger starts it here (H9).
        this.withLiveLock(grid.id, async () => {
          if (this.env !== env || this.generation !== capturedGen) return;
          if (!this.runtimeExecuting(env) || env.bookUnreadable()) return;
          let freshState: GridRuntimeRecord | undefined;
          try {
            freshState = readGridState(grid.id);
          } catch {
            return;
          }
          if (freshState === undefined || !isGridWatchingMarket(freshState.status)) {
            return;
          }
          if (
            freshState.lastEvaluatedAnchorMs !== undefined &&
            anchorMs <= freshState.lastEvaluatedAnchorMs
          ) {
            return;
          }

          const ctx = this.buildEvaluationContext(grid, anchorMs, env);
          if (!ctx) return;

          if (freshState.status === "waiting") {
            await this.readStartTrigger(grid, freshState, ctx, anchorMs, env);
            return;
          }
          // BUG-0910: a live run on another account is not evaluated. Its stop
          // would be refused and its window would move with no orders behind
          // it. The close stays unread.
          if (this.checkLiveRun(grid, env, freshState) !== null) {
            // Unread, a trend filter may have turned: no opening is laid on its
            // old answer until a close on the grid's account reads it again.
            if (grid.trend_filter !== undefined && freshState.lastTrendFilter !== false) {
              patchGridState(grid.id, { lastTrendFilter: false, trendAnchorMs: undefined });
            }
            return;
          }

          // ADR-0029 fail-open: drop unavailable trend_filter feeds and signal once per outage.
          const namedFeeds = grid.trend_filter ? feedsNamedBy(grid.trend_filter) : [];
          const unavailableFeeds = namedFeeds.filter((f) => !(ctx.feeds && f in ctx.feeds));
          const evalGridDoc =
            unavailableFeeds.length > 0 ? { ...grid, trend_filter: undefined } : grid;

          let verdict;
          try {
            verdict = ruleSchema.evaluateGrid(evalGridDoc, ctx, freshState.rangeAnchor);
          } catch (e) {
            logger.error("alerts", `[GridRuntime] evaluateGrid failed for ${grid.id}`, e);
            return;
          }

          if (unavailableFeeds.length === 0) {
            this.droppedTrendFilters.delete(grid.id);
          } else {
            this.reportDroppedTrendFilter(grid, unavailableFeeds, env);
          }

          const hasIndeterminate =
            verdict.trend_filter?.status === "indeterminate" ||
            verdict.range_stop?.status === "indeterminate" ||
            verdict.stop_out_verdicts.some((c) => c.status === "indeterminate");
          if (verdict.stop_out_triggered) {
            const stopped = await this.stopGridInternal(grid.id, "stop_out");
            // Refused for the account, the stop did not finish: the close is not
            // marked as read.
            if (stopped.ok || stopped.reason !== "account_unavailable") {
              patchGridState(grid.id, { lastEvaluatedAnchorMs: anchorMs });
            }
            return;
          }
          if (!hasIndeterminate) patchGridState(grid.id, { lastEvaluatedAnchorMs: anchorMs });

          // FEAT-0872 (ADR-0027 point 15): a trailing grid reads its moved stop
          // and its next step on the close the core has just evaluated.
          if (
            grid.trailing !== undefined &&
            freshState.status === "active" &&
            verdict.anchor_close !== null &&
            (await this.trailOnClose(
              grid,
              freshState,
              new Decimal(verdict.anchor_close),
              anchorMs,
              env,
            )) === "stopped"
          ) {
            return;
          }

          // BUG-0911: a replayed older close does not overrule a newer answer.
          const answeredAt = readGridState(grid.id)?.trendAnchorMs;
          if (answeredAt !== undefined && anchorMs < answeredAt) return;
          // Recorded as this candle's answer only when no series lags behind it.
          const current = this.seriesCurrent(grid, ctx, anchorMs);
          const answered = current
            ? { trendAnchorMs: anchorMs, trendUnread: undefined }
            : { trendAnchorMs: undefined };

          if (unavailableFeeds.length > 0) {
            patchGridState(grid.id, {
              lastTrendFilter: true,
              // A dropped filter reads no series, so a lagging one does not matter.
              trendAnchorMs: anchorMs,
              trendUnread: undefined,
              ...(freshState.lastTrendFilter !== true ? this.restartTouch(grid.symbol, env) : {}),
            });
            // Every dropped close, not only the first: an immediate read waits
            // for the feed, so openings may still be missing.
            if (freshState.status === "active") {
              await this.reconcileGridUnlocked(grid, env);
            }
            return;
          }

          if (verdict.trend_filter?.status === "false") {
            patchGridState(grid.id, { lastTrendFilter: false, trendAnchorMs: undefined });
            await this.withdrawBlockedOpenings(grid.id, env);
            patchGridState(grid.id, answered);
            // As with a "true": a lagging answer is read again at once.
            try {
              if (freshState.status === "active" && !current) {
                await this.reconcileGridUnlocked(grid, env);
              }
            } finally {
              // Armed even when that pass returned early or threw.
              await this.retryBlockedWithdrawal(grid, env);
            }
            return;
          }

          if (verdict.trend_filter?.status === "true") {
            patchGridState(grid.id, answered);
            const wasBlocked = freshState.lastTrendFilter === false;
            if (
              wasBlocked ||
              freshState.lastTrendFilter === null ||
              freshState.lastTrendFilter === undefined
            ) {
              patchGridState(grid.id, {
                lastTrendFilter: true,
                ...this.restartTouch(grid.symbol, env),
              });
            }
            if (freshState.status === "active" && (wasBlocked || !current)) {
              await this.reconcileGridUnlocked(grid, env);
            }
          }
        }),
      );
    }

    await Promise.all(tasks);
  }

  /**
   * FEAT-0872 — one closed candle of a trailing grid (ADR-0027 point 15).
   *
   * Once the window has moved, the relative range's stop has moved with it;
   * the core still reads the stop where the run started, which lies further
   * away, so the moved stop is read here on the same close. Then the window
   * moves one step if the close lies beyond the line past its outer edge,
   * within `max_shifts` and `limit_price`. Never on a tick: only this close
   * moves it, and by one step however far the candle went.
   *
   * A shift withdraws the opening orders and places the new window. The slot
   * it moved past never opens again; if it holds a position, its closing
   * order stays. Runs under the grid's lock.
   */
  private async trailOnClose(
    grid: GridDocument,
    state: GridRuntimeRecord,
    close: Decimal,
    anchorMs: number,
    env: GridRuntimeEnvironment,
  ): Promise<"stopped" | "shifted" | "held"> {
    const trailing = grid.trailing;
    if (trailing === undefined || grid.side === "neutral") return "held";
    const shifts = state.trailShifts ?? 0;
    if (shifts > 0) {
      const moved = trailedRunRange(grid, this.resolveRange(grid, state.rangeAnchor), shifts);
      if (moved.ok && moved.stop !== undefined) {
        const reached = grid.side === "long" ? close.lte(moved.stop) : close.gte(moved.stop);
        if (reached) {
          await this.stopGridInternal(grid.id, "stop_out");
          return "stopped";
        }
      }
    }

    // A close is evaluated again when its verdict was indeterminate (mark
    // candles still loading); it may read the stop again, never move twice.
    if (state.lastTrailAnchorMs !== undefined && anchorMs <= state.lastTrailAnchorMs) {
      return "held";
    }
    const ladder = this.ladderOf(grid, env, state);
    if (!ladder.ok) return "held";
    const due = gridTrailShiftDue(
      grid.side,
      ladder.range,
      ladder.lines,
      shifts,
      close,
      { maxShifts: trailing.max_shifts, limitPrice: new Decimal(trailing.limit_price) },
      ladder.priceStep,
    );
    if (!due) return "held";
    // A window that cannot be built (a short grid reaching zero, or two lines
    // rounding onto one price) stays put.
    const next = this.ladderOf(grid, env, { ...state, trailShifts: shifts + 1 });
    if (!next.ok) {
      logger.log(
        "alerts",
        `[GridRuntime] Grid ${grid.id} holds at shift ${shifts}: the next window is not buildable (${next.reason})`,
      );
      patchGridState(grid.id, { lastTrailAnchorMs: anchorMs });
      return "held";
    }

    // BUG-0897: a shifted window passes the gate a start and a resume pass
    // (ADR-0027 point 17). A window the venue's leverage tiers would liquidate
    // before its stop, or one with a risk the trader never accepted, stays put.
    const gate = this.liquidationGateOf(grid, next.slots, state.rangeAnchor, env, shifts + 1);
    const accepted = state.liquidationRisksAccepted ?? [];
    const refused =
      "refusal" in gate
        ? gate.refusal
        : gate.risks.every((risk) => accepted.includes(risk))
          ? null
          : liquidationUnconfirmedReason(gate.risks);
    if (refused !== null) {
      logger.warn(
        "alerts",
        `[GridRuntime] Grid ${grid.id} holds at shift ${shifts}: the next window fails the liquidation gate (${refused})`,
      );
      patchGridState(grid.id, { lastTrailAnchorMs: anchorMs });
      return "held";
    }

    patchGridState(grid.id, { trailShifts: shifts + 1, lastTrailAnchorMs: anchorMs });
    logger.log("alerts", `[GridRuntime] Grid ${grid.id} trailed to shift ${shifts + 1}`);
    await this.runSelfMutation(() => {
      this.runOwnSync(() => {
        env.cancelOpeningOrdersOwnedBy(grid.id);
        env.syncBook?.();
      });
    });
    const placed = await this.reconcileGridUnlocked(grid, env);
    if (!placed.ok) {
      logger.warn("alerts", `[GridRuntime] Trailed window of ${grid.id} not placed: ${placed.reason}`);
    }
    return "shifted";
  }

  /**
   * FEAT-0851 — read a waiting grid's start trigger on one close (ADR-0027
   * point 11). Fires once, on the latest close after arming; an indeterminate
   * reading neither fires nor consumes it; a refused start closes the grid
   * with `start_refused` and is not retried. Runs under the grid's lock.
   */
  private async readStartTrigger(
    grid: GridDocument,
    state: GridRuntimeRecord,
    ctx: EvaluationContext,
    anchorMs: number,
    env: GridRuntimeEnvironment,
  ): Promise<void> {
    if (grid.start_trigger === undefined) {
      // Nothing to wait for: the document lost its trigger. Back to armed.
      patchGridState(grid.id, { status: "armed", armedAt: undefined });
      env.syncSubscriptions?.();
      return;
    }
    const stepMs = safeTfToMs(grid.evaluation_timeframe);
    const closeMs = anchorMs + stepMs;
    const nowMs = env.now ? env.now() : Date.now();
    // Only a close after arming, and only the latest one: a backfilled or
    // replayed close would start the run at a time nobody chose.
    const beforeArming = state.armedAt !== undefined && closeMs <= state.armedAt;
    const stale = closeMs + stepMs <= nowMs;
    if (beforeArming || stale) {
      patchGridState(grid.id, { lastEvaluatedAnchorMs: anchorMs });
      return;
    }

    let verdict;
    try {
      verdict = ruleSchema.evaluateGrid(grid, ctx);
    } catch (e) {
      logger.error("alerts", `[GridRuntime] Start trigger of ${grid.id} could not be read`, e);
      return;
    }
    const answer = verdict.start_trigger;
    if (answer === undefined || answer.status === "indeterminate") return;
    patchGridState(grid.id, { lastEvaluatedAnchorMs: anchorMs });
    if (answer.status === "false" || verdict.anchor_close === null) return;

    const result = await this.startGridInternal(grid.id, { anchor: verdict.anchor_close });
    if (result.ok) {
      logger.log("alerts", `[GridRuntime] Grid ${grid.id} started on its trigger at ${verdict.anchor_close}`);
      return;
    }
    // The venue book may be readable again on the next close: keep the
    // trigger instead of ending the run with a refusal it did not decide.
    if (RETRYABLE_START_REFUSALS.has(result.reason)) {
      logger.warn(
        "alerts",
        `[GridRuntime] Grid ${grid.id} trigger fired; start deferred (${result.reason}), retried on the next close`,
      );
      return;
    }
    patchGridState(grid.id, {
      status: "closed",
      stopReason: "start_refused",
      startRefusedReason: result.reason,
      placementRefused: result.refusal,
      openingsWait: undefined,
      armedAt: undefined,
      rangeAnchor: undefined,
      openSlots: [],
    });
    logger.warn(
      "alerts",
      `[GridRuntime] Grid ${grid.id} trigger fired; start refused (${result.reason}), not retried`,
    );
    env.syncSubscriptions?.();
  }

  private buildEvaluationContext(
    grid: GridDocument,
    anchorMs: number,
    env: GridRuntimeEnvironment,
    deferMarkAnchor = true,
  ): EvaluationContext | undefined {
    const evalStepMs = safeTfToMs(grid.evaluation_timeframe);
    const anchorCloseMs = anchorMs + evalStepMs;

    const readTruncated = (
      reader: (s: string, tf: string) => EvaluationCandle[],
      tf: string,
    ): EvaluationCandle[] => {
      const stepMs = safeTfToMs(tf);
      return reader(grid.symbol, tf).filter((c) => c.open_time_ms + stepMs <= anchorCloseMs);
    };

    const candles: Record<string, EvaluationCandle[]> = {};
    for (const tf of ruleSchema.gridTimeframes(grid)) {
      candles[tf] = readTruncated(env.readCandles, tf);
    }
    if ((candles[grid.evaluation_timeframe]?.length ?? 0) === 0) {
      return undefined;
    }

    const markTfs = ruleSchema.gridMarkTimeframes(grid);
    const markCandles: Record<string, EvaluationCandle[]> | undefined =
      markTfs.length > 0 ? {} : undefined;
    if (markCandles) {
      for (const tf of markTfs) {
        const markStepMs = safeTfToMs(tf);
        const expectedOpenMs =
          Math.floor(anchorCloseMs / markStepMs) * markStepMs - markStepMs;
        const truncated = readTruncated(env.readMarkCandles, tf);
        if (
          expectedOpenMs >= 0 &&
          (truncated.length === 0 || truncated[truncated.length - 1].open_time_ms < expectedOpenMs)
        ) {
          // Withhold stale prior-bucket mark candles so Rust evaluates to Indeterminate
          // and retries once MarkCandleCache hydrates the closing bucket.
          markCandles[tf] = [];
          const prevPending = this.pendingMarkAnchors.get(grid.id);
          if (deferMarkAnchor && (prevPending === undefined || anchorMs > prevPending)) {
            this.pendingMarkAnchors.set(grid.id, anchorMs);
          }
          void env.ensureMarkCandles?.(grid.symbol, tf, expectedOpenMs);
        } else {
          markCandles[tf] = truncated;
        }
      }
    }

    const indicators: EvaluationIndicatorSeries[] = [];
    for (const req of collectGridIndicators(grid)) {
      const series = computeIndicatorSeries(req, candles[req.timeframe] ?? []);
      if (!series.supported) {
        logger.warn(
          "alerts",
          `[GridRuntime] Unsupported indicator in grid ${grid.id}: ${series.reason}`,
        );
        return undefined;
      }
      indicators.push({
        indicator: req.indicator,
        timeframe: req.timeframe,
        values: series.values,
      });
    }

    // FEAT-0871: a neutral grid can hold a long and a short position at once;
    // its account conditions read both together.
    const ownedPositions = env
      .positions()
      .filter((p) => p.origin === "bot" && p.botId === grid.id && new Decimal(p.amount).gt(0));
    const snapshotOf = (position: PaperPosition | undefined): AccountSnapshot =>
      env.accountSnapshot
        ? env.accountSnapshot(grid, position)
        : defaultAccountSnapshot(
            grid,
            position,
            env.availableBalance(),
            candles[grid.evaluation_timeframe] ?? [],
          );
    const account =
      ownedPositions.length <= 1
        ? snapshotOf(ownedPositions[0])
        : combineAccountSnapshots(ownedPositions.map(snapshotOf));

    const feedNames = feedsNamedBy(grid.trend_filter);
    let feeds: Record<string, string> | undefined;
    if (feedNames.length > 0 && env.readFeeds) {
      const nowMs = env.now ? env.now() : Date.now();
      const fresh = freshReadings(env.readFeeds(grid.symbol), nowMs).filter((r) =>
        feedNames.includes(r.feed),
      );
      if (fresh.length > 0) {
        feeds = {};
        for (const r of fresh) feeds[r.feed] = r.value;
      }
    }

    return {
      candles,
      ...(markCandles ? { mark_candles: markCandles } : {}),
      ...(indicators.length > 0 ? { indicators } : {}),
      ...(feeds ? { feeds } : {}),
      account,
    };
  }

  public async reconcileAllGrids(options?: { includeStopping?: boolean }): Promise<void> {
    const includeStopping = options?.includeStopping ?? true;
    const env = this.env;
    const capturedGen = this.generation;
    if (!env || !this.runtimeExecuting(env) || env.bookUnreadable()) return;

    let grids: GridDocument[];
    let allStates: Record<string, GridRuntimeRecord>;
    try {
      grids = readGrids();
      allStates = readGridStates();
    } catch {
      return;
    }

    for (const grid of grids) {
      if (
        this.env !== env ||
        this.generation !== capturedGen ||
        !this.runtimeExecuting(env) ||
        env.bookUnreadable()
      ) {
        return;
      }
      const runtime = allStates[grid.id];
      if (!runtime) continue;
      try {
        if (runtime.status === "stopping") {
          if (includeStopping) {
            await this.stopGrid(grid.id, runtime.stopReason ?? "manual");
          }
        } else if (runtime.status === "active" || runtime.status === "paused") {
          await this.reconcileGrid(grid.id);
        }
      } catch (e) {
        // One corrupt or unavailable grid must not abort the rest of the book.
        logger.error("alerts", `[GridRuntime] Reconcile failed for grid ${grid.id}`, e);
      }
    }
  }
}

export const gridRuntime = new GridRuntime();
