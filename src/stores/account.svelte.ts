/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import { Decimal } from "decimal.js";
import { parseTimestamp, parseDecimal } from "../utils/utils";
import { fundingFigure } from "../lib/calculators/gridRunFunding";
import { positionKey } from "../utils/exchange/positionKey";
import type { NormalizedPosition, NormalizedOrder } from "../types/exchange";
import { calculateBreakEvenPrice } from "../lib/calculators/core";
import { resolveFeeFallback } from "../lib/fees/feeProvenance";
import { tradeState } from "./trade.svelte";
import { accountEpoch, type AccountSession } from "../services/accountEpoch.svelte";

export interface Position {
  positionId: string;
  symbol: string;
  side: "long" | "short";
  size: Decimal;
  entryPrice: Decimal;
  leverage: Decimal;
  unrealizedPnl: Decimal;
  margin: Decimal;
  marginMode: string;
  /** BUG-1117: false when `marginMode` is the display default, not a venue read. */
  marginModeKnown?: boolean;
  liquidationPrice: Decimal;
  markPrice: Decimal;
  breakEvenPrice: Decimal;
  // Bitunix REST-only ("Get Pending Positions"); the WS position channel
  // never sends it, so it's preserved across WS updates like
  // liquidationPrice/markPrice — see updatePositionFromWs below.
  marginRate: Decimal;
  // Unlike marginRate, the WS position channel *does* send realizedPNL on
  // every push (docs/bitunix-api/08_websocket.md:287) — kept live there.
  realizedPnl: Decimal;
  // Cumulative funding the venue booked against this position, from REST and
  // the WS position channel. Absent means not read.
  // `realizedPnl` already includes it (BUG-1014).
  funding?: Decimal;
}

export interface OpenOrder {
  orderId: string;
  clientId?: string;
  symbol: string;
  side: "buy" | "sell";
  type: "limit" | "market";
  price: Decimal;
  amount: Decimal;
  filled: Decimal;
  status: string;
  timestamp: number;
  reduceOnly?: boolean;
  // Descriptive metadata, not live-price data — plain strings rather than
  // Decimal since nothing here needs arithmetic. Both REST (Get Pending
  // Orders) and the WS order channel send all of these on every push
  // (docs/bitunix-api/07_trade.md:294-325,
  // docs/bitunix-api/08_websocket.md:216-256) — they were previously
  // dropped at this exact type boundary, which is why the Orders tab's
  // tooltip showed them empty even after the server started sending them.
  mtime?: number;
  leverage?: string;
  marginMode?: string;
  positionMode?: string;
  tpPrice?: string;
  tpStopType?: string;
  tpOrderType?: string;
  slPrice?: string;
  slStopType?: string;
  slOrderType?: string;
}

export interface Asset {
  currency: string;
  available: Decimal;
  margin: Decimal;
  frozen: Decimal;
  total: Decimal;
  // Wallet-channel fields the WS payload carries but this store discarded
  // until now (08_websocket.md's Balance Channel) — read-only display only.
  isolationMargin?: Decimal;
  crossMargin?: Decimal;
  isolationFrozen?: Decimal;
  crossFrozen?: Decimal;
  expMoney?: Decimal;
}

// Raw WS position/order/balance payload fields as read below, named after
// Bitunix's wire format (qty, positionId, orderStatus, dealAmount, ctime).
// Bitget's WS handler (bitgetWs.ts) normalizes its differently-shaped
// payload to this format before calling these functions — see BUG-0001.
export interface RawWsPosition {
  positionId?: string | number;
  symbol?: string;
  event?: string;
  qty?: string | number;
  side?: string;
  averagePrice?: string | number;
  avgOpenPrice?: string | number;
  leverage?: string | number;
  unrealizedPNL?: string | number;
  realizedPNL?: string | number;
  funding?: string | number;
  margin?: string | number;
  marginMode?: string;
}

export interface RawWsOrder {
  orderId?: string | number;
  clientId?: string;
  symbol?: string;
  orderStatus?: string;
  side?: string;
  type?: string;
  price?: string | number;
  qty?: string | number;
  dealAmount?: string | number;
  ctime?: string | number;
  mtime?: string | number;
  leverage?: string | number;
  // The order channel names margin mode "positionType", not "marginMode"
  // (docs/bitunix-api/08_websocket.md:235) — unlike the position channel,
  // which does use "marginMode". Not a typo to "fix" into consistency.
  positionType?: string;
  positionMode?: string;
  tpPrice?: string;
  tpStopType?: string;
  tpOrderType?: string;
  slPrice?: string;
  slStopType?: string;
  slOrderType?: string;
}

interface RawWsBalance {
  coin?: string;
  available?: string | number;
  margin?: string | number;
  frozen?: string | number;
  isolationMargin?: string | number;
  crossMargin?: string | number;
  isolationFrozen?: string | number;
  crossFrozen?: string | number;
  expMoney?: string | number;
}

interface AccountSnapshot {
  positions: Position[];
  openOrders: OpenOrder[];
  assets: Asset[];
}

/**
 * Where the account snapshot the store holds came from (BUG-0565).
 *
 * "live" — the venue, via the WS wallet/position/order channels or a signed
 * REST read. "paper" — the simulator, via `paperTradingService.syncToStores`.
 * `undefined` — nothing has written since `reset()`, or the last live
 * measurement was demoted by `markBalanceUnmeasured`.
 *
 * Writers stamp, never readers: the writer knows its provenance, a reader
 * would have to import `paperState` here and guess.
 */
export type AccountSnapshotMode = "live" | "paper";

/**
 * `parseDecimal` already falls back to `Decimal(0)` on a missing or
 * unparseable value (`new Decimal()` throws on a non-numeric string instead
 * of returning NaN — a malformed field on a raw WS push would otherwise
 * crash this store outright). This wraps it with a caller-supplied fallback
 * for the "keep the existing value" update paths below.
 */
const safeDecimal = (val: Decimal.Value | null | undefined, fallback: Decimal) =>
  val === undefined || val === null ? fallback : parseDecimal(val as string | number | Decimal);

/**
 * BUG-0999 — the position store speaks the REST/hydrated vocabulary
 * (`"cross" | "isolated"`), not the venue's raw `ISOLATION`/`CROSS`. The WS
 * position channel sends the raw spelling just like the REST docs, so
 * lowercasing alone stored `isolation` and every push on an isolated position
 * disagreed with the REST snapshot the shadow reconciliation compares against.
 * The fallback goes through the same mapping: a position stored by an earlier
 * build may still carry `isolation` when a push omits the field.
 */
function storeMarginMode(value: string | undefined, fallback: string): string {
  return (value || fallback).toLowerCase().startsWith("isolat") ? "isolated" : "cross";
}

/** BUG-1117: only a spelling a venue actually sent counts as known. */
function marginModeIsNamed(value: string | undefined): boolean {
  return /^(cross|crossed|isolat)/i.test(value ?? "");
}

/** What a sync reads: only the open orders, or the account and positions too. */
export type SyncScope = "orders" | "all";

/** A read of the open orders under way, with the pushes that came meanwhile (BUG-1035). */
export interface OpenOrdersRead {
  pushes: RawWsOrder[];
}

export interface PositionsRead {
  pushes: RawWsPosition[];
}

// Only an explicit CLOSE or an explicit qty of zero closes: a push that omits
// `qty` (a margin or PnL update) says nothing about the size (BUG-0058).
const positionClosed = (data: RawWsPosition) =>
  data.event === "CLOSE" ||
  (data.qty !== undefined &&
    data.qty !== null &&
    safeDecimal(data.qty, new Decimal(0)).isZero());

/** `existing` with what the push says; `side` is the caller's resolved one. */
function updatedPosition(
  existing: Position,
  data: RawWsPosition,
  side: Position["side"],
): Position {
  return {
    positionId: String(data.positionId),
    symbol: data.symbol ?? "",
    side,
    size: safeDecimal(data.qty, existing.size),
    entryPrice: safeDecimal(
      data.averagePrice || data.avgOpenPrice,
      existing.entryPrice,
    ),
    leverage: safeDecimal(data.leverage, existing.leverage),
    unrealizedPnl: safeDecimal(data.unrealizedPNL, existing.unrealizedPnl),
    margin: safeDecimal(data.margin, existing.margin),
    marginMode: storeMarginMode(data.marginMode, existing.marginMode),
    marginModeKnown: marginModeIsNamed(data.marginMode) ? true : existing.marginModeKnown,
    realizedPnl: safeDecimal(data.realizedPNL, existing.realizedPnl),
    // Preserve existing rarely updated fields — the WS position channel never
    // sends liqPrice/markPrice/marginRate, only REST does.
    liquidationPrice: existing.liquidationPrice,
    markPrice: existing.markPrice,
    breakEvenPrice: existing.breakEvenPrice,
    marginRate: existing.marginRate,
    funding: fundingFigure(data.funding) ?? existing.funding,
  };
}

/** How long the venue's list or an older push may still name an order after the push that ended it. */
const ENDED_ORDER_LAG_MS = 10_000;

const ENDED_ORDER = ["FILLED", "CANCELED", "PART_FILLED_CANCELED", "EXPIRED", "REJECTED"];
const orderEnded = (data: RawWsOrder) => ENDED_ORDER.includes(data.orderStatus || "");

/**
 * `existing` with what the push says. An empty field says nothing, except for
 * TP/SL: there it can mean that none is set, and a line must not claim one.
 */
function updatedOrder(existing: OpenOrder, data: RawWsOrder): OpenOrder {
  return {
    orderId: String(data.orderId),
    // Empty where the venue names none.
    clientId: data.clientId || existing.clientId,
    symbol: data.symbol || existing.symbol,
    side: (data.side ? data.side.toLowerCase() : existing.side) as "buy" | "sell",
    type: (data.type ? data.type.toLowerCase() : existing.type) as "limit" | "market",
    price: safeDecimal(data.price || undefined, existing.price),
    amount: safeDecimal(data.qty || undefined, existing.amount),
    filled: safeDecimal(data.dealAmount || undefined, existing.filled),
    status: data.orderStatus || existing.status,
    timestamp: parseTimestamp(data.ctime) || existing.timestamp,
    reduceOnly: existing.reduceOnly,
    mtime: parseTimestamp(data.mtime) || existing.mtime,
    leverage: data.leverage ? String(data.leverage) : existing.leverage,
    marginMode: data.positionType || existing.marginMode,
    positionMode: data.positionMode || existing.positionMode,
    tpPrice: data.tpPrice ?? existing.tpPrice,
    tpStopType: data.tpStopType ?? existing.tpStopType,
    tpOrderType: data.tpOrderType ?? existing.tpOrderType,
    slPrice: data.slPrice ?? existing.slPrice,
    slStopType: data.slStopType ?? existing.slStopType,
    slOrderType: data.slOrderType ?? existing.slOrderType,
  };
}

function createdOrder(data: RawWsOrder): OpenOrder {
  return {
    orderId: String(data.orderId),
    clientId: data.clientId || undefined,
    symbol: data.symbol ?? "",
    side: (data.side ? data.side.toLowerCase() : "buy") as "buy" | "sell",
    type: (data.type ? data.type.toLowerCase() : "limit") as "limit" | "market",
    price: safeDecimal(data.price, new Decimal(0)),
    amount: safeDecimal(data.qty, new Decimal(0)),
    filled: safeDecimal(data.dealAmount, new Decimal(0)),
    status: data.orderStatus || "",
    timestamp: parseTimestamp(data.ctime) || Date.now(),
    mtime: parseTimestamp(data.mtime) || undefined,
    leverage: data.leverage !== undefined ? String(data.leverage) : undefined,
    marginMode: data.positionType,
    positionMode: data.positionMode,
    tpPrice: data.tpPrice,
    tpStopType: data.tpStopType,
    tpOrderType: data.tpOrderType,
    slPrice: data.slPrice,
    slStopType: data.slStopType,
    slOrderType: data.slOrderType,
  };
}

class AccountManager {
  positions = $state<Position[]>([]);
  openOrders = $state<OpenOrder[]>([]);
  assets = $state<Asset[]>([]);

  /**
   * The account's position mode ("ONE_WAY" / "HEDGE"), as the last
   * `/api/account` snapshot reported it (FEAT-0068).
   *
   * REST-only — no WebSocket channel carries it — and written by whoever
   * fetches that snapshot, so a second consumer (the trade panel, which lets
   * the trader change it) reads the value already on hand instead of asking
   * the exchange again.
   */
  #positionMode = $state<string | undefined>(undefined);

  /**
   * Read-only to the outside. The value and its stamp are written together by
   * `setPositionMode` or not at all — a private field is what makes that a
   * rule the compiler holds rather than one a reviewer has to notice. The CI
   * scan in FEAT-0417 catches the direct assignment; this catches the alias
   * form (`const s = accountState; s.positionMode = x`) that no text scan can.
   */
  get positionMode(): string | undefined {
    return this.#positionMode;
  }

  /**
   * When a read last confirmed `positionMode` (epoch ms), or undefined if
   * none ever has.
   *
   * The mode chip pairs this field with `tradeState.remoteMarginMode`, which
   * is refreshed by entirely different triggers and carries its own stamp
   * (`remoteAccountStateAt`). Without a stamp on this side there was no way
   * to tell that the two halves describe different moments — which is how the
   * chip came to display `Cross • Hedge`, a combination that had never
   * existed on any venue (BUG-0409).
   */
  #positionModeAt = $state<number | undefined>(undefined);

  /** Read-only to the outside, for the same reason as `positionMode`. */
  get positionModeAt(): number | undefined {
    return this.#positionModeAt;
  }

  /**
   * The account session `positionMode` was read under. An edited API key ends
   * the session but keeps the displayed mode, so an order has to compare
   * (BUG-1041).
   */
  #positionModeSession: AccountSession | undefined = undefined;

  /** Read-only to the outside, for the same reason as `positionMode`. */
  get positionModeSession(): AccountSession | undefined {
    return this.#positionModeSession;
  }

  /**
   * Which mode the current snapshot belongs to (BUG-0565), or undefined when
   * nothing has written yet — or when the live measurement was demoted (see
   * `markBalanceUnmeasured`).
   *
   * A live WS push arriving while a paper snapshot is on hand is *refused* by
   * the WS updaters below, not overwritten: the private channels stay
   * subscribed across a mode switch, and without this the last writer — of
   * either mode — would win regardless of what the trader is trading against.
   */
  #snapshotMode = $state<AccountSnapshotMode | undefined>(undefined);

  /** Read-only to the outside, for the same reason as `positionMode`. */
  get snapshotMode(): AccountSnapshotMode | undefined {
    return this.#snapshotMode;
  }

  /**
   * When the snapshot was last stamped (epoch ms), or undefined if none ever
   * has. Informational — nothing consumes it as a freshness gate (live has no
   * poll, so an age could be legitimately hours old; IDEA-0563's open
   * freshness question is answered by mode + connection liveness instead).
   */
  #snapshotAt = $state<number | undefined>(undefined);

  /** Read-only to the outside, for the same reason as `positionMode`. */
  get snapshotAt(): number | undefined {
    return this.#snapshotAt;
  }

  /**
   * A confirmed write is being read back and the displayed value is not yet
   * proven to be what the venue holds (BUG-0409).
   *
   * Both flags live here even though the margin mode's *value* lives in
   * `tradeState`: this store persists nothing, which is exactly what a
   * transient "checking" marker needs — restored from disk it would claim a
   * verification that is not running.
   */
  /*
   * Public on purpose, unlike the two fields above. These carry no truth
   * value and no stamp — only "a check is running right now" — so there is
   * no pair to break by writing one without the other, and `tradeService`
   * sets and unsets them around the read-back in a try/finally where an
   * extra setter would only add ceremony.
   */
  positionModeVerifying = $state(false);
  marginModeVerifying = $state(false);

  /**
   * FEAT-0967 — live writes per lane since `reset()`. 0 means untouched: an
   * empty lane then proves nothing (ADR-0037). Two readings that differ tell
   * a reader a write landed in between. Counters, like `balanceWsAt`.
   */
  positionsLiveRevision = 0;
  openOrdersLiveRevision = 0;

  /** The reads of the open orders under way; each collects the pushes it must not undo. */
  #orderReads = new Set<OpenOrdersRead>();
  #positionReads = new Set<PositionsRead>();

  /** Orders a push ended, with the time it came (BUG-1036). */
  #endedOrders = new Map<string, number>();

  private syncCallback: ((scope: SyncScope) => void) | null = null;
  // Fired when a WS push closes an open order (FILLED/CANCELED/...) — lets
  // the UI eagerly refresh the (REST-only, non-live) order history instead
  // of only picking up the fill on the next manual tab switch.
  private orderCloseCallback: (() => void) | null = null;

  /**
   * The mode with when it was read, for a caller that has to know how old it
   * is. A mode read with a previous API key says nothing about this account.
   */
  get positionModeReading(): { mode: string | undefined; at: number | undefined } {
    return {
      mode: this.#positionMode,
      at: accountEpoch.isCurrent(this.#positionModeSession) ? this.#positionModeAt : undefined,
    };
  }

  /**
   * Record a position mode that a read actually returned.
   *
   * The one way to write this field, so the stamp cannot be forgotten at a
   * call site — an unstamped write would look infinitely old to the chip's
   * skew check, or worse, infinitely fresh if the stamp defaulted to now.
   * A read that failed must not call this at all: leaving the previous value
   * *and* its previous stamp is what lets it age out honestly.
   */
  setPositionMode(value: string | undefined) {
    this.#positionMode = value || undefined;
    this.#positionModeAt = Date.now(); // audit: safe — epoch-ms timestamp, not a financial value
    this.#positionModeSession = accountEpoch.current();
  }

  reset() {
    this.positions = [];
    this.openOrders = [];
    this.assets = [];
    this.#positionMode = undefined;
    this.#positionModeAt = undefined;
    this.#positionModeSession = undefined;
    this.#snapshotMode = undefined;
    this.#snapshotAt = undefined;
    this.positionsLiveRevision = 0;
    this.openOrdersLiveRevision = 0;
    this.#orderReads.clear();
    this.#positionReads.clear();
    this.#endedOrders.clear();
    this.positionModeVerifying = false;
    this.marginModeVerifying = false;
    this.notifyListeners();
  }

  registerSyncCallback(fn: ((scope: SyncScope) => void) | null) {
    this.syncCallback = fn;
  }

  requestSync(scope: SyncScope = "all") {
    if (this.syncCallback) {
      this.syncCallback(scope);
    }
  }

  /** Call when a read of the open orders starts, and `endOrdersRead` when it is over. */
  beginOrdersRead(): OpenOrdersRead {
    const read: OpenOrdersRead = { pushes: [] };
    this.#orderReads.add(read);
    return read;
  }

  endOrdersRead(read: OpenOrdersRead) {
    this.#orderReads.delete(read);
  }

  registerOrderCloseCallback(fn: (() => void) | null) {
    this.orderCloseCallback = fn;
  }

  // --- WS Actions ---

  updatePositionFromWs(data: RawWsPosition) {
    // BUG-0565: the private channels stay subscribed across a mode switch,
    // so a live push must not land in the paper book. The snapshot holds one
    // mode at a time; refusing here is what keeps it that way.
    if (this.#snapshotMode === "paper") return;
    this.#snapshotMode = "live";
    this.#snapshotAt = Date.now(); // audit: safe — epoch-ms timestamp, not a financial value
    this.positionsLiveRevision += 1;
    for (const read of this.#positionReads) read.pushes.push(data);
    const index = this.positions.findIndex(
      (p) => String(p.positionId) === String(data.positionId),
    );

    if (positionClosed(data)) {
      if (index !== -1) {
        // Remove from array (reactive splice in Svelte 5 via reassignment or method)
        this.positions.splice(index, 1);
        this.notifyListeners();
      }
    } else {
      // OPEN or UPDATE
      const existing = index !== -1 ? this.positions[index] : null;

      // Safety check for side
      let side = data.side
        ? data.side.toLowerCase()
        : existing
          ? existing.side
          : null;

      if (!side) {
        console.warn(
          "Bitunix WS: Ignored position update due to missing side. Requesting full sync.",
          data,
        );
        // [FIX] Trigger sync callback if available to repair state
        if (this.syncCallback) {
            this.syncCallback("all");
        }
        return;
      }

      if (existing) {
        this.positions[index] = updatedPosition(existing, data, side as Position["side"]);
      } else {
        const newPos: Position = {
          positionId: String(data.positionId),
          symbol: data.symbol ?? "",
          side: side as "long" | "short",
          size: safeDecimal(data.qty, new Decimal(0)),
          entryPrice: safeDecimal(data.averagePrice || data.avgOpenPrice, new Decimal(0)),
          leverage: safeDecimal(data.leverage, new Decimal(0)),
          unrealizedPnl: safeDecimal(data.unrealizedPNL, new Decimal(0)),
          margin: safeDecimal(data.margin, new Decimal(0)),
          marginMode: storeMarginMode(data.marginMode, "cross"),
          marginModeKnown: marginModeIsNamed(data.marginMode),
          realizedPnl: safeDecimal(data.realizedPNL, new Decimal(0)),
          liquidationPrice: new Decimal(0),
          markPrice: new Decimal(0),
          breakEvenPrice: calculateBreakEvenPrice(
            safeDecimal(data.averagePrice || data.avgOpenPrice, new Decimal(0)),
            resolveFeeFallback(null, tradeState.remoteTakerFee),
            side,
          ),
          marginRate: new Decimal(0),
          funding: fundingFigure(data.funding),
        };
        this.positions.push(newPos);
        this.notifyListeners();

        // The WS position channel never carries entryPrice/liquidationPrice/
        // marginRate (docs/bitunix-api/08_websocket.md's Position Channel),
        // so a position that reaches Cachy via WS before the one-time REST
        // hydration on mount (e.g. opened directly on the exchange while
        // Cachy was already running) is stuck showing 0/"-" for those
        // forever — nothing else ever re-fetches REST for it. Re-use the
        // existing "state we can't trust, get the truth from REST" signal
        // (see the missing-`side` case above) to trigger a backfill.
        if (this.syncCallback) {
          this.syncCallback("all");
        }
      }
    }
  }

  #endedLately(orderId: string): boolean {
    const endedAt = this.#endedOrders.get(orderId);
    if (endedAt === undefined) return false;
    if (Date.now() - endedAt <= ENDED_ORDER_LAG_MS) return true; // audit: safe — epoch-ms age
    this.#endedOrders.delete(orderId);
    return false;
  }

  updateOrderFromWs(data: RawWsOrder) {
    // BUG-0565: same rule as updatePositionFromWs — a live push must not land
    // in the paper book.
    if (this.#snapshotMode === "paper") return;
    this.#snapshotMode = "live";
    this.#snapshotAt = Date.now(); // audit: safe — epoch-ms timestamp, not a financial value
    this.openOrdersLiveRevision += 1;
    for (const read of this.#orderReads) read.pushes.push(data);
    const index = this.openOrders.findIndex(
      (o) => String(o.orderId) === String(data.orderId),
    );

    if (orderEnded(data)) {
      this.#endedOrders.set(String(data.orderId), Date.now()); // audit: safe — epoch-ms timestamp, not a financial value
      if (index !== -1) {
        this.openOrders.splice(index, 1);
        this.orderCloseCallback?.();
      }
    } else if (this.#endedLately(String(data.orderId))) {
      return;
    } else if (index !== -1) {
      this.openOrders[index] = updatedOrder(this.openOrders[index], data);
    } else {
      this.openOrders.push(createdOrder(data));
    }
  }

  /** Counts wallet pushes, so a slower REST read can tell it was overtaken. */
  balanceWsAt = 0;

  updateBalanceFromWs(data: RawWsBalance) {
    if (data.coin === "USDT") {
      // BUG-0565: same rule as the position/order updaters — a live wallet
      // push must not overwrite the simulated balance.
      if (this.#snapshotMode === "paper") return;
      // Swarm #2 (PR #4944): never guess a balance. A frame without a
      // parseable `available` (sparse/renamed-field push) must not
      // manufacture a live "0" — keep the previous asset, demote the
      // measurement, and refuse the frame.
      let availableParsed: Decimal | null = null;
      if (data.available !== undefined && data.available !== null && data.available !== "") {
        try {
          const parsed = new Decimal(data.available);
          if (parsed.isFinite()) availableParsed = parsed;
        } catch {
          availableParsed = null;
        }
      }
      if (!availableParsed) {
        this.markBalanceUnmeasured();
        return;
      }
      this.#snapshotMode = "live";
      this.#snapshotAt = Date.now(); // audit: safe — epoch-ms timestamp, not a financial value
      this.balanceWsAt += 1;
      const idx = this.assets.findIndex((a) => a.currency === "USDT");

      const available = availableParsed;
      const margin = safeDecimal(data.margin, new Decimal(0));
      const frozen = safeDecimal(data.frozen, new Decimal(0));
      const newAsset = {
        currency: "USDT",
        available,
        margin,
        frozen,
        total: available.plus(margin).plus(frozen),
        isolationMargin: safeDecimal(data.isolationMargin, new Decimal(0)),
        crossMargin: safeDecimal(data.crossMargin, new Decimal(0)),
        isolationFrozen: safeDecimal(data.isolationFrozen, new Decimal(0)),
        crossFrozen: safeDecimal(data.crossFrozen, new Decimal(0)),
        expMoney: safeDecimal(data.expMoney, new Decimal(0)),
      };

      if (idx !== -1) {
        this.assets[idx] = newAsset;
      } else {
        this.assets.push(newAsset);
      }
    }
  }

  // --- Batch Updates ---

  updatePositionsBatch(dataList: RawWsPosition[]) {
    if (!Array.isArray(dataList) || dataList.length === 0) return;
    for (const data of dataList) {
      this.updatePositionFromWs(data);
    }
  }

  updateOrdersBatch(dataList: RawWsOrder[]) {
    if (!Array.isArray(dataList) || dataList.length === 0) return;
    for (const data of dataList) {
      this.updateOrderFromWs(data);
    }
  }

  updateBalanceBatch(dataList: RawWsBalance[]) {
    if (!Array.isArray(dataList) || dataList.length === 0) return;
    for (const data of dataList) {
      this.updateBalanceFromWs(data);
    }
  }

  // --- REST snapshot hydration ---
  //
  // REST is the authoritative full snapshot (replaces the array outright);
  // WS pushes then keep it live via the incremental updaters above. Routing
  // REST responses through the same Decimal-safe parsing as WS — rather than
  // assigning the raw (string-typed) API JSON straight into these
  // Decimal-typed arrays — is what actually makes this the single source of
  // truth: before this, `PositionsSidebar.svelte` wrote raw REST JSON here
  // directly, silently violating the `Position`/`OpenOrder` types (nothing
  // caught it because `response.json()` returns `any`) and leaving
  // `positionId` unset, which broke matching against subsequent WS updates.

  /** Applies a push that arrived during a read to the rows of its answer. */
  #replayPositionPush(rows: Position[], data: RawWsPosition) {
    // Exact id only: REST rows without an id of their own carry the key its
    // pushes use, and a push that names no side must not land on a row by
    // symbol alone — a close least of all.
    const id = String(data.positionId);
    const index = rows.findIndex((p) => String(p.positionId) === id);

    if (positionClosed(data)) {
      if (index !== -1) rows.splice(index, 1);
    } else if (index !== -1) {
      const row = rows[index];
      // An empty side says nothing, as on the live path.
      const side = data.side ? (data.side.toLowerCase() as Position["side"]) : row.side;
      rows[index] = {
        ...updatedPosition(row, data, side),
        positionId: row.positionId,
        symbol: row.symbol,
      };
    } else {
      // Opened after the venue answered: keep what the push itself built.
      const known = this.positions.find((p) => String(p.positionId) === id);
      if (known) rows.push(known);
    }
  }

  beginPositionsRead(): PositionsRead {
    const read: PositionsRead = { pushes: [] };
    this.#positionReads.add(read);
    return read;
  }

  endPositionsRead(read: PositionsRead) {
    this.#positionReads.delete(read);
  }

  /** `read`: from `beginPositionsRead`, so the answer does not undo what was pushed meanwhile. */
  hydratePositions(raw: NormalizedPosition[], mode: AccountSnapshotMode, read?: PositionsRead) {
    // BUG-0565: `mode` is required so no call site can omit it and silently
    // take the live path (the BUG-0494 `origin: "manual"` precedent).
    this.#snapshotMode = mode;
    this.#snapshotAt = Date.now(); // audit: safe — epoch-ms timestamp, not a financial value
    if (mode === "live") this.positionsLiveRevision += 1;
    const keys = new Set<string>();
    const rows: Position[] = raw.map((p, i) => {
      const side = (p.side || "long").toLowerCase() as "long" | "short";
      // Bitunix names every position; Bitget's REST answer does not, so its
      // rows get the key its WS pushes are matched by. A second row of the
      // same pair and side keeps a distinct id for the keyed lists.
      let positionId = p.positionId;
      if (positionId === undefined) {
        const key = positionKey(p.symbol, side);
        positionId = keys.has(key) ? `${key}-${i}` : key;
        keys.add(key);
      }
      const entryPrice = parseDecimal(p.entryPrice);
      return {
        positionId,
        symbol: p.symbol,
        side,
        size: parseDecimal(p.size),
        entryPrice,
        leverage: parseDecimal(p.leverage),
        unrealizedPnl: parseDecimal(p.unrealizedPnL),
        margin: parseDecimal(p.margin),
        marginMode: (p.marginMode || "cross").toLowerCase(),
        marginModeKnown: marginModeIsNamed(p.marginMode),
        liquidationPrice: parseDecimal(p.liquidationPrice),
        markPrice: parseDecimal(p.markPrice),
        breakEvenPrice: calculateBreakEvenPrice(
          entryPrice,
          resolveFeeFallback(null, tradeState.remoteTakerFee),
          side,
        ),
        marginRate: parseDecimal(p.marginRate),
        realizedPnl: parseDecimal(p.realizedPnl),
        funding: fundingFigure(p.funding),
      };
    });
    for (const data of read?.pushes ?? []) this.#replayPositionPush(rows, data);
    this.positions = rows;
    // BUG-0596: the positions lane is where Bitget's mode arrives — UTA puts
    // `holdMode` on positions and orders, not on the account. Only a spelling
    // the normaliser knows sets the store; anything else leaves the previous
    // value (and its stamp) alone, so an unverified mode never presents as
    // known. Empty lists set nothing: no position, no mode to report — which
    // also means a mode set while positions existed survives their closing
    // until the next mode-carrying read. That staleness is accepted: the
    // account lane carries no mode to correct it with, and clearing on empty
    // would fight the account lane's own reads on venues whose mode arrives
    // elsewhere. The order port reads `holdMode` off live positions, not off
    // this stamp, so a stale stamp cannot shape an order.
    const holdMode = raw.find((p) => p.holdMode)?.holdMode;
    if (holdMode) {
      const mode = holdMode.toLowerCase().replace(/_mode$/, "");
      if (mode === "hedge" || mode === "one_way") {
        this.setPositionMode(mode);
      }
    }
    this.notifyListeners();
  }

  /** `read`: from `beginOrdersRead`, so the answer does not undo what was pushed meanwhile. */
  hydrateOpenOrders(raw: NormalizedOrder[], mode: AccountSnapshotMode, read?: OpenOrdersRead) {
    // BUG-0565: `mode` is required — see hydratePositions.
    this.#snapshotMode = mode;
    this.#snapshotAt = Date.now(); // audit: safe — epoch-ms timestamp, not a financial value
    if (mode === "live") this.openOrdersLiveRevision += 1;
    const rows: OpenOrder[] = raw.map((o) => ({
      orderId: String(o.orderId ?? o.id ?? ""),
      clientId: o.clientId,
      symbol: o.symbol,
      side: (o.side || "buy").toLowerCase() as "buy" | "sell",
      type: (o.type || "limit").toLowerCase() as "limit" | "market",
      price: parseDecimal(o.price),
      amount: parseDecimal(o.amount),
      filled: parseDecimal(o.filled),
      status: o.status || "",
      timestamp: Number(o.time) || Date.now(), // audit: safe — epoch-ms timestamp, not a financial value
      reduceOnly: o.reduceOnly,
      mtime: o.mtime,
      leverage:
        typeof o.leverage === "string"
          ? o.leverage.trim() || undefined
          : typeof o.leverage === "number" && Number.isFinite(o.leverage)
            ? String(o.leverage)
            : undefined,
      marginMode: o.marginMode,
      positionMode: o.positionMode,
      tpPrice: o.tpPrice,
      tpStopType: o.tpStopType,
      tpOrderType: o.tpOrderType,
      slPrice: o.slPrice,
      slStopType: o.slStopType,
      slOrderType: o.slOrderType,
    }));
    const orders = new Map(rows.map((o) => [o.orderId, o]));
    for (const push of read?.pushes ?? []) {
      const orderId = String(push.orderId);
      const row = orders.get(orderId);
      if (orderEnded(push)) {
        orders.delete(orderId);
      } else if (row) {
        // A delayed push can be older than the answer. What is filled never shrinks.
        const delayed =
          (row.mtime ?? 0) > (parseTimestamp(push.mtime) || Infinity) ||
          safeDecimal(push.dealAmount || undefined, row.filled).lt(row.filled);
        if (!delayed) orders.set(orderId, updatedOrder(row, push));
      } else {
        const known = this.openOrders.find((o) => o.orderId === orderId);
        if (known) orders.set(orderId, known);
      }
    }
    for (const orderId of this.#endedOrders.keys()) {
      if (this.#endedLately(orderId)) orders.delete(orderId);
    }
    this.openOrders = [...orders.values()];
    this.notifyListeners();
  }

  hydrateBalance(raw: { available?: string; margin?: string; frozen?: string }, mode: AccountSnapshotMode) {
    // BUG-0565: `mode` is required — see hydratePositions.
    this.#snapshotMode = mode;
    this.#snapshotAt = Date.now(); // audit: safe — epoch-ms timestamp, not a financial value
    const available = parseDecimal(raw.available);
    const margin = parseDecimal(raw.margin);
    const frozen = parseDecimal(raw.frozen);
    const idx = this.assets.findIndex((a) => a.currency === "USDT");
    // REST /api/account has no isolationMargin/crossMargin/isolationFrozen/
    // crossFrozen/expMoney — only the WS wallet channel does. Without this,
    // a REST poll here would silently erase whatever the wallet channel had
    // last pushed (BUG found during dev.cachy.app testing: the AccountTooltip
    // rows for those fields never appeared because this REST hydration kept
    // winning the race against the WS push).
    const existing = idx !== -1 ? this.assets[idx] : null;
    const newAsset: Asset = {
      currency: "USDT",
      available,
      margin,
      frozen,
      total: available.plus(margin).plus(frozen),
      isolationMargin: existing?.isolationMargin,
      crossMargin: existing?.crossMargin,
      isolationFrozen: existing?.isolationFrozen,
      crossFrozen: existing?.crossFrozen,
      expMoney: existing?.expMoney,
    };
    if (idx !== -1) this.assets[idx] = newAsset;
    else this.assets.push(newAsset);
    this.notifyListeners();
  }

  /**
   * The USDT balance *for the given mode*, or undefined when the snapshot on
   * hand is not that mode's (BUG-0565) — a wrong-mode value is a correctness
   * bug the gate must never measure against, so callers take the existing
   * unmeasured path (IDEA-0563: recorded skip for an entry, refusal for an
   * add) instead of an ambient array find.
   */
  readUsdtBalance(mode: AccountSnapshotMode): { available: Decimal; total: Decimal; at: number } | undefined {
    if (this.#snapshotMode !== mode) return undefined;
    const asset = this.assets.find((a) => a.currency === "USDT");
    if (asset === undefined) return undefined;
    // Mode and stamp are always set and cleared together, so the fallback is
    // unreachable in practice — it only satisfies the return type.
    return { available: asset.available, total: asset.total, at: this.#snapshotAt ?? Date.now() };
  }

  /**
   * Demote the live measurement when the private WS connection loses auth
   * (socket close, heartbeat/watchdog failure, connection timeout) — called
   * from the WS services' private-teardown paths. The value stays for
   * display; the qualified read stops trusting it, so the IDEA-0563
   * unmeasured path engages until the next wallet push or REST poll
   * re-stamps it.
   *
   * Only demotes a live measurement: a paper snapshot is authoritative by
   * construction (the simulator ticks it every second) and must never be
   * talked round by a socket event.
   */
  markBalanceUnmeasured() {
    if (this.#snapshotMode !== "live") return;
    this.#snapshotMode = undefined;
    this.#snapshotAt = undefined;
  }

  /** Live sum of every open position's unrealized PnL — updates as the position channel pushes. */
  get totalUnrealizedPnl(): Decimal {
    return this.positions.reduce((sum, p) => sum.plus(p.unrealizedPnl), new Decimal(0));
  }

  // Compatibility
  private listeners = new Set<(value: AccountSnapshot) => void>();
  private notifyTimer: ReturnType<typeof setTimeout> | null = null;

  private notifyListeners() {
    if (this.notifyTimer) clearTimeout(this.notifyTimer);
    this.notifyTimer = setTimeout(() => {
      const snap = {
        positions: this.positions,
        openOrders: this.openOrders,
        assets: this.assets,
      };
      this.listeners.forEach((fn) => fn(snap));
      this.notifyTimer = null;
    }, 50);
  }

  subscribe(
    fn: (value: {
      positions: Position[];
      openOrders: OpenOrder[];
      assets: Asset[];
    }) => void,
  ): () => void {
    fn({
      positions: this.positions,
      openOrders: this.openOrders,
      assets: this.assets,
    });
    this.listeners.add(fn);

    // Auto-subscribe to changes if called within a component effect
    // but also manually notify via actions.
    return () => {
      this.listeners.delete(fn);
    };
  }
}

export const accountState = new AccountManager();
