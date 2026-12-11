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
 * FEAT-0879 stage 3 — ADR-0031 decision 8, the venue's side of the runtime.
 *
 * The venue is the book and the runtime's view is a cache, so three small
 * pieces keep the cache honest: placements go out throttled below the venue's
 * limit and never before a reconcile, and fills are read off the order
 * channel by their deterministic `clientId`, so a partial fill books exactly
 * its own size and an order nobody accounts for stops the grid.
 */

import { parseGridOrderClientId } from "../../lib/calculators/gridEditorPreview";
import { Decimal } from "decimal.js";
import { logger } from "../logger";

import type { GridDocument } from "../../lib/rules/types";
import { gridPriceStops, protectiveStopPrices } from "./gridPriceStop";

/** The venue allows 10 requests a second per uid; stay below it. */
export const LIVE_GRID_PLACEMENT_INTERVAL_MS = 150;

export interface PlacementClock {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

/**
 * Runs placements one at a time, at most one per interval. Concurrent callers
 * queue behind each other: two placements from one pass must not leave the
 * device back to back.
 */
export function createPlacementThrottle(
  clock: PlacementClock,
  intervalMs: number = LIVE_GRID_PLACEMENT_INTERVAL_MS,
): { place: <T>(run: () => Promise<T>) => Promise<T> } {
  let lastAt: number | null = null;
  let tail: Promise<unknown> = Promise.resolve();

  const runOne = async <T>(run: () => Promise<T>): Promise<T> => {
    if (lastAt !== null) {
      const wait = lastAt + intervalMs - clock.now();
      if (wait > 0) await clock.sleep(wait);
    }
    try {
      return await run();
    } finally {
      // A failed placement still spent the request.
      lastAt = clock.now();
    }
  };

  return {
    place<T>(run: () => Promise<T>): Promise<T> {
      const next = tail.then(() => runOne(run));
      // The queue must survive a rejection: a refused order is not a reason to
      // strand every later placement.
      tail = next.catch(() => undefined);
      return next;
    },
  };
}

/** The slot an order belongs to, read off its deterministic `clientId`. */
export interface GridClientId {
  gridId: string;
  slotIndex: number;
  leg: "open" | "close";
}

/**
 * The slot a stop-out's close is booked under. The ladder's slots count from
 * zero, so the two sides of a neutral grid take the indices below it: each
 * close is named on its own and its fill is journalled against its side.
 */
export function gridExitSlot(side: "long" | "short"): number {
  return side === "long" ? -1 : -2;
}

/** The side a stop-out slot closes, or `null` for one of the ladder's slots. */
export function gridExitSide(slotIndex: number): "long" | "short" | null {
  if (slotIndex === -1) return "long";
  if (slotIndex === -2) return "short";
  return null;
}

/** C5 — the clientId of a stop-out's close, read back by the fill intake. */
export function gridExitClientId(gridId: string, side: "long" | "short"): string {
  return `grid:${gridId}:s${gridExitSlot(side)}:close`;
}

/** `grid:<id>:s<n>:open|close`, the id every grid order carries, with `:c<n>` from its second cycle on. */
export const gridClientIdOf: (clientId: string) => GridClientId | null = parseGridOrderClientId;

/** One message off the private `order` channel, reduced to what is read here. */
export interface VenueOrderEvent {
  clientId: string;
  /** The venue side; an opening BUY fills a long, an opening SELL a short. */
  side?: "BUY" | "SELL";
  orderId?: string;
  status: "NEW" | "PARTIALLY_FILLED" | "FILLED" | "CANCELED" | "REJECTED";
  /** Cumulative quantity filled so far, not the last trade's size. */
  filledQty: string | Decimal;
  avgPrice?: string | Decimal;
  /** The order's fee so far, as cumulative as its filled size. */
  fee?: string | Decimal;
  at: number;
  /** BUG-0884 — the account it was observed under. */
  account?: string;
}

/** A fill the runtime may book: a slot's leg, its size and its price. */
export interface LiveSlotFill {
  gridId: string;
  slotIndex: number;
  leg: "open" | "close";
  /** The side the order was placed at; an open BUY fills a long side. */
  side?: "BUY" | "SELL";
  orderId?: string;
  qty: Decimal;
  price: Decimal;
  at: number;
  /** This fill's share of the order's venue fee; absent when none was named. */
  fee?: Decimal;
  /** The order's filled size after this fill: with the order id, the fill's identity. */
  cumulative?: Decimal;
  /** BUG-0885 — the runtime had this fill before a reload; only the journal still lacks it. */
  delivered?: true;
}

export type FillIntakeResult =
  | { kind: "fill"; fill: LiveSlotFill }
  | { kind: "ignored" }
  /** An order the runtime cannot account for: placements halt until it is read. */
  | { kind: "unaccounted" }
  /** BUG-0889 — the order's mark cannot be read: only its grid is halted. */
  | { kind: "unreadable" };

export interface LiveFillBook {
  apply(event: VenueOrderEvent): FillIntakeResult;
  /**
   * Takes the grid's queued fills. With an `account`, only those observed
   * under it (or under none) are taken; the rest stay queued.
   */
  drain(gridId: string, account?: string): LiveSlotFill[];
  /**
   * BUG-0888 — the unsettled fills a grid bound to `bound` must not keep, each
   * with the account to journal it under: the one the grid leaves, or for a
   * grid never bound the one the fill was seen under. A read: each stays
   * queued until it is settled.
   */
  takeRebound(gridId: string, previous: string | undefined, bound: string): ReboundFill[];
  /**
   * BUG-0885 — the fill is journalled on the device: drop the copy a reload
   * would otherwise hand out again.
   */
  settle(fill: LiveSlotFill): void;
  /** BUG-0885 — the runtime has the fill; a replay must not hand it over again. */
  markDelivered(fill: LiveSlotFill): void;
  /** Whether `drain` with the same arguments would hand out a fill. */
  hasQueued(gridId: string, account?: string): boolean;
  /** The grid's fills this page remembers as unsettled, drained or not. */
  queued(gridId: string): LiveSlotFill[];
  /** The cumulative size already booked for an order; zero when none was. */
  booked(orderId: string): Decimal;
  /** BUG-0889 — whether an order of the grid cannot be booked: its mark is unreadable. */
  unreadableFor(gridId: string): boolean;
}

/** What one order has booked so far: its filled size, value and fee. */
interface OrderMark {
  cum: Decimal;
  /** Size × price booked so far; a later part is priced off the difference (N8). */
  notional: Decimal;
  /** The venue's own cumulative fee as last stated. */
  fee: Decimal;
  /** The filled size up to which the booked fee is the venue's own (N9). */
  feeThrough: Decimal;
  /** BUG-0885 — this order's fills not yet journalled. */
  queued: QueuedFill[];
}

/** A booked fill and the account it was observed under. */
/** A fill to be journalled under an account its grid is leaving. */
export interface ReboundFill {
  fill: LiveSlotFill;
  account: string;
}

interface QueuedFill {
  fill: LiveSlotFill;
  account: string | undefined;
}

interface StoredFill {
  gridId: string;
  slotIndex: number;
  leg: "open" | "close";
  side?: "BUY" | "SELL";
  orderId?: string;
  qty: string;
  price: string;
  at: number;
  fee?: string;
  cumulative?: string;
  account?: string;
  delivered?: true;
}

interface StoredMark {
  cum: string;
  notional: string;
  fee: string;
  feeThrough: string;
  queued?: StoredFill[];
}

/** Where the marks are kept on the device, so a reload books only what is new (N2). */
export interface FillMarksStore {
  read: () => Readonly<Record<string, unknown>>;
  write: (all: Record<string, StoredMark>) => void;
  /** BUG-0889 — whether something stored, or set aside, names the grid and cannot be read. */
  holdsUnreadable?(gridId: string): boolean;
  /** ADR-0032 — whether the trader still has to answer for this fill; the engine hands out none. */
  held?(fillId: string): boolean;
}

function storedFill({ fill, account }: QueuedFill): StoredFill {
  const { qty, price, fee, cumulative, delivered, ...rest } = fill;
  return {
    ...rest,
    qty: qty.toString(),
    price: price.toString(),
    ...(fee !== undefined ? { fee: fee.toString() } : {}),
    ...(cumulative !== undefined ? { cumulative: cumulative.toString() } : {}),
    ...(account !== undefined ? { account } : {}),
    ...(delivered ? { delivered } : {}),
  };
}

/** What tells one queued fill from another, across reloads. */
function fillKey(fill: LiveSlotFill): string {
  const { gridId, slotIndex, leg, orderId, cumulative, at } = fill;
  return [gridId, slotIndex, leg, orderId ?? "", cumulative?.toString() ?? "", at].join(":");
}

/** A stored fill read back, or `null`: an unreadable one is never guessed. */
function queuedFill(raw: unknown): QueuedFill | null {
  const v = raw as Partial<StoredFill> | null;
  if (v === null || typeof v !== "object") return null;
  const { gridId, slotIndex, leg, at, account } = v;
  if (typeof gridId !== "string" || !Number.isInteger(slotIndex) || !Number.isFinite(at)) return null;
  if (leg !== "open" && leg !== "close") return null;
  if (v.side !== undefined && v.side !== "BUY" && v.side !== "SELL") return null;
  try {
    const qty = new Decimal(String(v.qty));
    const price = new Decimal(String(v.price));
    const fee = v.fee === undefined ? undefined : new Decimal(v.fee);
    // Every stored fill names one: without it nothing matches it in the journal.
    if (v.cumulative === undefined) return null;
    const cumulative = new Decimal(v.cumulative);
    if (!qty.isFinite() || !qty.gt(0) || !price.isFinite() || !price.gt(0)) return null;
    if (fee?.isFinite() === false || !cumulative.isFinite()) return null;
    // A negative share would lower the day's loss: dropped, so it is estimated.
    const stated = fee?.isNegative() ? undefined : fee;
    return {
      account,
      fill: {
        gridId,
        slotIndex: slotIndex as number,
        leg,
        side: v.side,
        orderId: v.orderId,
        qty,
        price,
        at: at as number,
        ...(stated !== undefined ? { fee: stated } : {}),
        ...(cumulative !== undefined ? { cumulative } : {}),
        ...(v.delivered === true ? { delivered: true as const } : {}),
      },
    };
  } catch {
    return null;
  }
}

/** The journal id of a fill; `null` for one that names no filled size. */
export function liveFillId(fill: LiveSlotFill): string | null {
  if (fill.cumulative === undefined) return null;
  // Without the venue's order id the slot and the message time stand in.
  const order = fill.orderId ?? `${fill.gridId}:${fill.slotIndex}:${fill.leg}:${fill.at}`;
  return `live:${order}:${fill.cumulative.toString()}`;
}

/** One queued fill read back from the store, or `null` when it cannot be. */
export function readStoredFill(raw: unknown): LiveSlotFill | null {
  return queuedFill(raw)?.fill ?? null;
}

/** An order mark's amounts, or `null` when the engine drops the whole mark. */
export function readMarkAmounts(value: unknown): Pick<OrderMark, "cum" | "notional" | "fee" | "feeThrough"> | null {
  const v = value as Partial<Record<keyof OrderMark, unknown>> | null;
  if (v === null || typeof v !== "object") return null;
  try {
    const amounts = {
      cum: new Decimal(String(v.cum)),
      notional: new Decimal(String(v.notional)),
      fee: new Decimal(String(v.fee)),
      feeThrough: new Decimal(String(v.feeThrough)),
    };
    return Object.values(amounts).every((d) => d.isFinite() && !d.isNegative()) ? amounts : null;
  } catch {
    return null;
  }
}

/** As many orders as the marks remember; an older one's fills were long since booked. */
const MAX_FILL_MARKS = 2000;

function unreadable(key: string): void {
  logger.error("alerts", `[LiveGrid] The stored fills of order ${key} could not be read in full`);
}

function readMarks(
  store: FillMarksStore | undefined,
): { marks: Map<string, OrderMark>; lost: Map<string, string | null> } {
  const out = new Map<string, OrderMark>();
  /**
   * BUG-0889 — orders whose booked amount cannot be read, so nothing of them is
   * booked; each with the grid it is known to belong to.
   */
  const lost = new Map<string, string | null>();
  let raw: Readonly<Record<string, unknown>>;
  try {
    raw = store?.read() ?? {};
  } catch {
    return { marks: out, lost };
  }
  for (const [key, value] of Object.entries(raw)) {
    const amounts = readMarkAmounts(value);
    if (amounts === null) {
      const queued = (value as { queued?: unknown } | null)?.queued;
      const owner = Array.isArray(queued) ? (queued[0] as { gridId?: unknown } | null)?.gridId : undefined;
      lost.set(key, typeof owner === "string" ? owner : null);
      unreadable(key);
      continue;
    }
    const v = value as { queued?: unknown };
    const stored: unknown[] = Array.isArray(v.queued) ? v.queued : [];
    const queued = stored.map(queuedFill).filter((entry) => entry !== null);
    if (queued.length < stored.length) unreadable(key);
    out.set(key, { ...amounts, queued });
  }
  return { marks: out, lost };
}

/**
 * The fee this fill added. The venue states a cumulative per order, as a
 * cost or as a deduction; either way it is a cost (N9). When an earlier fill
 * of the order was booked without one (and estimated), only this fill's
 * share of the cumulative is new: the whole of it would count that part twice.
 */
function feeOf(
  mark: OrderMark,
  raw: string | Decimal | undefined,
  cum: Decimal,
): { delta: Decimal; total: Decimal } | undefined {
  if (raw === undefined || raw === "") return undefined;
  let total: Decimal;
  try {
    total = new Decimal(raw).abs();
  } catch {
    return undefined;
  }
  if (!total.isFinite()) return undefined;
  const delta = mark.feeThrough.eq(mark.cum)
    ? total.minus(mark.fee)
    : total.times(cum.minus(mark.cum)).div(cum);
  return { delta, total };
}

/**
 * Books the delta between two order-channel messages, by `clientId`, per
 * grid. A fill without a price is unaccounted rather than guessed: the
 * journal and the PnL would otherwise invent one.
 */
export function createLiveFillBook(store?: FillMarksStore): LiveFillBook {
  const { marks, lost } = readMarks(store);
  const pending = new Map<string, QueuedFill[]>();
  /** Whether the order's mark is still unreadable; a discarded one no longer is. */
  const stillLost = (key: string): boolean => {
    if (!lost.has(key)) return false;
    try {
      if (store === undefined || key in store.read()) return true;
    } catch {
      return true;
    }
    lost.delete(key);
    return false;
  };
  /** Whether a queued fill is the account's to take; unnamed on either side, it is. */
  const ofAccount = (entry: QueuedFill, account: string | undefined) =>
    account === undefined || entry.account === undefined || entry.account === account;
  /** ADR-0032 — a fill the trader has not answered for is neither handed out nor rebound. */
  const withheld = (entry: QueuedFill): boolean => {
    const id = liveFillId(entry.fill);
    return id !== null && (store?.held?.(id) ?? false);
  };
  const enqueue = (entry: QueuedFill) => {
    const queue = pending.get(entry.fill.gridId) ?? [];
    queue.push(entry);
    pending.set(entry.fill.gridId, queue);
  };
  // BUG-0885: what no page journalled yet is handed out again, oldest first.
  [...marks.values()]
    .flatMap((mark) => mark.queued)
    .sort((a, b) => a.fill.at - b.fill.at)
    .forEach(enqueue);
  /** Where a fill's stored copy sits. */
  const queuedAt = (fill: LiveSlotFill) => {
    const key = fillKey(fill);
    for (const mark of marks.values()) {
      const index = mark.queued.findIndex((entry) => fillKey(entry.fill) === key);
      if (index !== -1) return { queued: mark.queued, index };
    }
    return undefined;
  };
  /** Drops a fill's stored copy; false when there was none. */
  const forget = (fill: LiveSlotFill): boolean => {
    const at = queuedAt(fill);
    at?.queued.splice(at.index, 1);
    return at !== undefined;
  };
  let overCap = false;
  const persist = () => {
    if (store === undefined) return;
    // A mark with a fill still queued is that fill's only copy: never evicted.
    for (const [key, mark] of marks) {
      if (marks.size <= MAX_FILL_MARKS) break;
      if (mark.queued.length === 0) marks.delete(key);
    }
    if (marks.size > MAX_FILL_MARKS && !overCap) {
      logger.warn("alerts", `[LiveGrid] More than ${MAX_FILL_MARKS} orders still wait for the journal`);
    }
    overCap = marks.size > MAX_FILL_MARKS;
    const all: Record<string, StoredMark> = {};
    for (const [key, m] of marks) {
      all[key] = {
        cum: m.cum.toString(),
        notional: m.notional.toString(),
        fee: m.fee.toString(),
        feeThrough: m.feeThrough.toString(),
        ...(m.queued.length > 0 ? { queued: m.queued.map(storedFill) } : {}),
      };
    }
    try {
      store.write(all);
    } catch {
      // Kept in memory; a reload then leans on the journal's own dedupe.
    }
  };

  return {
    apply(event) {
      const order = gridClientIdOf(event.clientId);
      if (order === null) return { kind: "unaccounted" };
      let cumulative: Decimal;
      try {
        cumulative = new Decimal(event.filledQty);
      } catch {
        return { kind: "unaccounted" };
      }
      if (!cumulative.isFinite() || cumulative.isNegative()) return { kind: "unaccounted" };
      // Keyed by the venue's order: a slot's clientId is the same in every
      // cycle, so keying by it would read the next cycle's fill as a replay
      // of the last one and never book it.
      const key = event.orderId ?? event.clientId;
      // Without the mark the whole cumulative would be booked a second time.
      if (stillLost(key)) {
        lost.set(key, order.gridId);
        return { kind: "unreadable" };
      }
      const zero = new Decimal(0);
      const mark = marks.get(key) ?? { cum: zero, notional: zero, fee: zero, feeThrough: zero, queued: [] };
      if (cumulative.lte(mark.cum)) {
        // A replay (or an order the venue reports twice) books nothing new.
        return { kind: "ignored" };
      }
      let average: Decimal;
      try {
        average = new Decimal(event.avgPrice ?? Number.NaN);
      } catch {
        return { kind: "unaccounted" };
      }
      if (!average.isFinite() || !average.gt(0)) return { kind: "unaccounted" };

      const qty = cumulative.minus(mark.cum);
      const notional = average.times(cumulative);
      // The venue states the order's average; this part's own price is what
      // the average moved by. A rounding that makes it meaningless falls
      // back to the average rather than inventing a price.
      const own = notional.minus(mark.notional).div(qty);
      const price = mark.cum.gt(0) && own.isFinite() && own.gt(0) ? own : average;
      const stated = feeOf(mark, event.fee, cumulative);
      const fee = stated?.delta;
      const fill: LiveSlotFill = {
        ...order,
        side: event.side,
        orderId: event.orderId,
        qty,
        cumulative,
        price,
        at: event.at,
        ...(fee !== undefined ? { fee } : {}),
      };
      const entry: QueuedFill = { fill, account: event.account };
      marks.delete(key);
      marks.set(key, {
        cum: cumulative,
        notional,
        fee: stated === undefined ? mark.fee : stated.total,
        feeThrough: stated === undefined ? mark.feeThrough : cumulative,
        // BUG-0885: stored with the mark in one write, so neither exists alone.
        queued: [...mark.queued, entry],
      });
      persist();
      enqueue(entry);
      return { kind: "fill", fill };
    },
    booked: (orderId) => marks.get(orderId)?.cum ?? new Decimal(0),
    unreadableFor(gridId) {
      if ([...lost].some(([key, owner]) => owner === gridId && stillLost(key))) return true;
      // One unreadable fill in a readable mark loses no order, but it is owed.
      try {
        return store?.holdsUnreadable?.(gridId) ?? false;
      } catch {
        return true;
      }
    },
    drain(gridId, account) {
      const queue = pending.get(gridId) ?? [];
      const mine = (entry: QueuedFill) => ofAccount(entry, account) && !withheld(entry);
      pending.set(gridId, queue.filter((entry) => !mine(entry)));
      return queue.filter(mine).map((entry) => entry.fill);
    },
    takeRebound(gridId, previous, bound) {
      const taken: ReboundFill[] = [];
      for (const mark of marks.values()) {
        for (const entry of mark.queued) {
          const account = previous ?? entry.account;
          if (entry.fill.gridId !== gridId || account === undefined || account === bound) continue;
          if (withheld(entry)) continue;
          taken.push({ fill: entry.fill, account });
        }
      }
      return taken.sort((a, b) => a.fill.at - b.fill.at);
    },
    settle(fill) {
      // BUG-0888: a rebinding journals a fill that was never drained.
      const key = fillKey(fill);
      const queue = pending.get(fill.gridId) ?? [];
      pending.set(fill.gridId, queue.filter((entry) => fillKey(entry.fill) !== key));
      if (forget(fill)) persist();
    },
    markDelivered(fill) {
      const at = queuedAt(fill);
      if (at === undefined) return;
      const entry = at.queued[at.index];
      at.queued[at.index] = { ...entry, fill: { ...entry.fill, delivered: true } };
      persist();
    },
    queued: (gridId) =>
      [...marks.values()].flatMap((mark) =>
        mark.queued.map((entry) => entry.fill).filter((fill) => fill.gridId === gridId),
      ),
    hasQueued: (gridId, account) =>
      (pending.get(gridId) ?? []).some((entry) => ofAccount(entry, account) && !withheld(entry)),
  };
}

/** A stop the venue holds for one direction of a live grid's position. */
export interface LiveVenueStop {
  side: "long" | "short";
  price: Decimal;
}

/**
 * Decision 5 — the stops a live grid's position carries at the venue: at the
 * grid's own price stop, one per direction it opens. A grid whose stop-out
 * reads no price has none; the core refuses such a live grid, so an empty
 * list here means the document was edited past validation.
 */
export function liveGridVenueStops(
  grid: GridDocument,
  rangeStop?: Decimal,
  upperRangeStop?: Decimal,
): LiveVenueStop[] {
  // A relative range carries its stop in the range (ADR-0027 point 12), and a
  // trailing run's stop has moved: without these the ADR's preferred shape —
  // a triggered start on a relative range — would have no venue stop at all.
  const stops = protectiveStopPrices(gridPriceStops(grid, rangeStop, upperRangeStop));
  const out: LiveVenueStop[] = [];
  if ((grid.side === "long" || grid.side === "neutral") && stops.long !== null) {
    out.push({ side: "long", price: stops.long });
  }
  if ((grid.side === "short" || grid.side === "neutral") && stops.short !== null) {
    out.push({ side: "short", price: stops.short });
  }
  return out;
}

/**
 * Decision 5 — what still has to be placed for the directions this run has
 * filled in. A direction whose stop is missing halts its openings; the run
 * does not wait for one that never fills.
 */
export function missingVenueStops(
  grid: GridDocument,
  placed: ReadonlySet<"long" | "short">,
  rangeStop?: Decimal,
  upperRangeStop?: Decimal,
): LiveVenueStop[] {
  return liveGridVenueStops(grid, rangeStop, upperRangeStop).filter(
    (stop) => !placed.has(stop.side),
  );
}
