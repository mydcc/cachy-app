/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as
 * published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version.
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
 * Model-based property tests (fast-check `fc.commands`) for OMS and Account
 * state synchronization.
 *
 * Covers historically fixed bugs and architectural invariants:
 * - BUG-0003: Ring buffer boundedness and PRESERVE_LATEST protection window.
 * - BUG-0058: Partial WS position pushes without `qty` must never close an open position; explicit `qty: "0"` closes it.
 * - BUG-0064: Partial WS position pushes without `positionId`/`positionMode` must preserve known values.
 * - FEAT-0057: REST balance hydration preserves WS-only margin fields; WS updates preserve REST-only position fields.
 * - BUG-0565: Live WS pushes must never contaminate a paper-mode snapshot.
 * - FEAT-0025: Transition observer deduplication and exception isolation.
 * - FEAT-0327: Explicit position removal drops stale metadata cleanly.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fc from "fast-check";
import Decimal from "decimal.js";
import { omsService, registerOrderTransitionObserver } from "./omsService";
import type { OMSOrder, OMSOrderStatus, OMSPosition } from "./omsTypes";
import { accountState, type RawWsPosition } from "../stores/account.svelte";

type RawWsBalance = Parameters<typeof accountState.updateBalanceFromWs>[0];

vi.mock("./logger", () => ({
  logger: {
    log: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

const SYMBOLS = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "DOGEUSDT"] as const;
const SIDES = ["long", "short"] as const;
const ORDER_SIDES = ["buy", "sell"] as const;
const ORDER_STATUSES: readonly OMSOrderStatus[] = [
  "pending",
  "filled",
  "cancelled",
  "rejected",
  "expired",
];
const FINALIZED_STATUSES = new Set<OMSOrderStatus>([
  "filled",
  "cancelled",
  "rejected",
  "expired",
]);

const decimalStrArb = (min: number, max: number) =>
  fc
    .integer({ min: Math.round(min * 10000), max: Math.round(max * 10000) })
    .map((n) => new Decimal(n).div(10000).toFixed());

const positiveDecimalArb = (min = 0.0001, max = 100000) =>
  decimalStrArb(min, max).map((s) => new Decimal(s));

const nonNegativeDecimalArb = (max = 100000) =>
  decimalStrArb(0, max).map((s) => new Decimal(s));

// ---------------------------------------------------------------------------
// 1. OrderManagementSystem State-Machine Model
// ---------------------------------------------------------------------------

interface OmsModelState {
  orders: Map<string, { status: OMSOrderStatus; isOptimistic: boolean; timestamp: number }>;
  positions: Map<
    string,
    {
      positionId?: string;
      positionMode?: "one_way" | "hedge";
      amount: Decimal;
    }
  >;
  observerThrows: boolean;
}

interface OmsRealState {
  oms: typeof omsService;
  transitions: OMSOrder[];
}

function makeOrder(
  id: string,
  status: OMSOrderStatus,
  timestamp: number,
  symbol: string = "BTCUSDT",
  side: "buy" | "sell" = "buy",
): OMSOrder {
  return {
    id,
    symbol,
    side,
    type: "limit",
    status,
    price: new Decimal("50000"),
    amount: new Decimal("1"),
    filledAmount: status === "filled" ? new Decimal("1") : new Decimal("0"),
    timestamp,
  };
}

class UpdateOrderCmd implements fc.Command<OmsModelState, OmsRealState> {
  constructor(
    readonly id: string,
    readonly status: OMSOrderStatus,
    readonly ageOffsetMs: number,
    readonly symbol: string,
    readonly side: "buy" | "sell",
  ) {}

  check(): boolean {
    return true;
  }

  run(m: OmsModelState, r: OmsRealState): void {
    const prev = m.orders.get(this.id);
    const transitionsBefore = r.transitions.length;
    const timestamp = Date.now() - this.ageOffsetMs;

    r.oms.updateOrder(makeOrder(this.id, this.status, timestamp, this.symbol, this.side));

    // Transition observer fires iff previous?.status !== new status (and doesn't throw)
    const expectedTransition = prev?.status !== this.status;
    if (expectedTransition && !m.observerThrows) {
      expect(r.transitions.length).toBe(transitionsBefore + 1);
      expect(r.transitions[r.transitions.length - 1].id).toBe(this.id);
      expect(r.transitions[r.transitions.length - 1].status).toBe(this.status);
    } else if (!expectedTransition || m.observerThrows) {
      expect(r.transitions.length).toBe(transitionsBefore);
    }

    // Order must always be stored immediately after updateOrder (never rejected or evicted on insert)
    const stored = r.oms.getOrder(this.id);
    expect(stored).toBeDefined();
    expect(stored?.status).toBe(this.status);

    m.orders.set(this.id, {
      status: this.status,
      isOptimistic: false,
      timestamp,
    });

    // Exact capacity bound for the bounded ID set (never exceeds MAX_ORDERS)
    expect(r.oms.getAllOrders().length).toBeLessThanOrEqual(m.orders.size);
    expect(r.oms.getAllOrders().length).toBeLessThanOrEqual(2000);
  }

  toString(): string {
    return `UpdateOrder(${this.id}, ${this.status})`;
  }
}

class AddOptimisticOrderCmd implements fc.Command<OmsModelState, OmsRealState> {
  constructor(
    readonly id: string,
    readonly ageOffsetMs: number,
  ) {}

  check(m: Readonly<OmsModelState>): boolean {
    return !m.orders.has(this.id);
  }

  run(m: OmsModelState, r: OmsRealState): void {
    const timestamp = Date.now() - this.ageOffsetMs;
    const order = makeOrder(this.id, "pending", timestamp);
    r.oms.addOptimisticOrder(order);

    const stored = r.oms.getOrder(this.id);
    expect(stored).toBeDefined();
    expect(stored?._isOptimistic).toBe(true);

    m.orders.set(this.id, {
      status: "pending",
      isOptimistic: true,
      timestamp,
    });
  }

  toString(): string {
    return `AddOptimisticOrder(${this.id}, age=${this.ageOffsetMs})`;
  }
}

class RemoveOrphanedOptimisticCmd implements fc.Command<OmsModelState, OmsRealState> {
  constructor(readonly thresholdMs: number) {}

  check(): boolean {
    return true;
  }

  run(m: OmsModelState, r: OmsRealState): void {
    const beforeNow = Date.now();
    r.oms.removeOrphanedOptimistic(this.thresholdMs);
    const afterNow = Date.now();

    for (const [id, entry] of Array.from(m.orders.entries())) {
      if (!entry.isOptimistic) {
        // Confirmed orders must NEVER be removed by removeOrphanedOptimistic
        expect(r.oms.getOrder(id)).toBeDefined();
      } else if (beforeNow - entry.timestamp > this.thresholdMs) {
        // Definitely older than threshold -> must have been removed
        expect(r.oms.getOrder(id)).toBeUndefined();
        m.orders.delete(id);
      } else if (afterNow - entry.timestamp <= this.thresholdMs) {
        // Definitely within threshold -> must survive
        expect(r.oms.getOrder(id)).toBeDefined();
      } else {
        // Boundary clock tick: sync model with actual
        if (!r.oms.getOrder(id)) {
          m.orders.delete(id);
        }
      }
    }
  }

  toString(): string {
    return `RemoveOrphanedOptimistic(${this.thresholdMs})`;
  }
}

class RemoveOrderCmd implements fc.Command<OmsModelState, OmsRealState> {
  constructor(readonly id: string) {}

  check(): boolean {
    return true;
  }

  run(m: OmsModelState, r: OmsRealState): void {
    r.oms.removeOrder(this.id);
    m.orders.delete(this.id);
    expect(r.oms.getOrder(this.id)).toBeUndefined();
  }

  toString(): string {
    return `RemoveOrder(${this.id})`;
  }
}

class UpdatePositionCmd implements fc.Command<OmsModelState, OmsRealState> {
  constructor(
    readonly symbol: string,
    readonly side: "long" | "short",
    readonly amount: Decimal,
    readonly positionId: string | undefined,
    readonly positionMode: "one_way" | "hedge" | undefined,
  ) {}

  check(): boolean {
    return true;
  }

  run(m: OmsModelState, r: OmsRealState): void {
    const key = `${this.symbol}:${this.side}`;
    const prev = m.positions.get(key);

    const pos: OMSPosition = {
      symbol: this.symbol,
      side: this.side,
      amount: this.amount,
      entryPrice: new Decimal("50000"),
      unrealizedPnl: new Decimal("10"),
      leverage: new Decimal("10"),
      marginMode: "isolated",
      positionId: this.positionId,
      positionMode: this.positionMode,
      lastUpdated: Date.now(),
    };

    r.oms.updatePosition(pos);

    const expectedPositionId = this.positionId ?? prev?.positionId;
    const expectedPositionMode = this.positionMode ?? prev?.positionMode;
    m.positions.set(key, {
      positionId: expectedPositionId,
      positionMode: expectedPositionMode,
      amount: this.amount,
    });

    const actual = r.oms
      .getPositions()
      .find((p) => p.symbol === this.symbol && p.side === this.side);
    expect(actual).toBeDefined();
    // BUG-0064 invariant: known positionId/positionMode is never wiped by undefined
    expect(actual?.positionId).toBe(expectedPositionId);
    expect(actual?.positionMode).toBe(expectedPositionMode);
    expect(actual?.amount.eq(this.amount)).toBe(true);
  }

  toString(): string {
    return `UpdatePosition(${this.symbol}:${this.side}, id=${this.positionId ?? "undef"}, mode=${this.positionMode ?? "undef"})`;
  }
}

class RemovePositionCmd implements fc.Command<OmsModelState, OmsRealState> {
  constructor(
    readonly symbol: string,
    readonly side: "long" | "short",
  ) {}

  check(): boolean {
    return true;
  }

  run(m: OmsModelState, r: OmsRealState): void {
    const key = `${this.symbol}:${this.side}`;
    r.oms.removePosition(this.symbol, this.side);
    m.positions.delete(key);

    const actual = r.oms
      .getPositions()
      .find((p) => p.symbol === this.symbol && p.side === this.side);
    expect(actual).toBeUndefined();
  }

  toString(): string {
    return `RemovePosition(${this.symbol}:${this.side})`;
  }
}

class ToggleObserverThrowCmd implements fc.Command<OmsModelState, OmsRealState> {
  constructor(readonly shouldThrow: boolean) {}

  check(): boolean {
    return true;
  }

  run(m: OmsModelState, r: OmsRealState): void {
    m.observerThrows = this.shouldThrow;
    registerOrderTransitionObserver((order) => {
      if (this.shouldThrow) {
        throw new Error("simulated observer crash");
      }
      r.transitions.push(order);
    });
  }

  toString(): string {
    return `ToggleObserverThrow(${this.shouldThrow})`;
  }
}

class ResetOmsCmd implements fc.Command<OmsModelState, OmsRealState> {
  check(): boolean {
    return true;
  }

  run(m: OmsModelState, r: OmsRealState): void {
    r.oms.reset();
    m.orders.clear();
    m.positions.clear();
    expect(r.oms.getAllOrders()).toHaveLength(0);
    expect(r.oms.getPositions()).toHaveLength(0);
  }

  toString(): string {
    return "ResetOms()";
  }
}

const FIXED_BASE_TIME = 1_700_000_000_000;

describe("OrderManagementSystem state-machine properties", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(FIXED_BASE_TIME);
    omsService.reset();
    registerOrderTransitionObserver(null);
  });

  afterEach(() => {
    omsService.reset();
    registerOrderTransitionObserver(null);
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("maintains order, optimistic-cleanup, observer, and position-merge invariants across arbitrary interleavings", () => {
    // Scope: this model cannot reach MAX_ORDERS (six ids against a 2000-entry
    // buffer), so the eviction branch of `insertOrder` — including that an
    // optimistic add may now evict a confirmed pending entry — is never
    // exercised here. Leave the capacity path unreachable and the assertions
    // below stay sound; the eviction itself is pinned by the example tests in
    // `omsService.test.ts` (BUG-0859).
    const orderIdArb = fc.constantFrom("ord-1", "ord-2", "ord-3", "ord-4", "ord-5", "ord-6");
    const statusArb = fc.constantFrom(...ORDER_STATUSES);
    const symbolArb = fc.constantFrom(...SYMBOLS);
    const sideArb = fc.constantFrom(...SIDES);
    const positionIdArb = fc.option(fc.constantFrom("pos-A", "pos-B", "pos-C"), {
      nil: undefined,
    });
    const positionModeArb = fc.option(fc.constantFrom("one_way" as const, "hedge" as const), {
      nil: undefined,
    });

    const commandsArb = fc.commands(
      [
        fc
          .tuple(
            orderIdArb,
            statusArb,
            fc.integer({ min: 0, max: 60000 }),
            symbolArb,
            fc.constantFrom(...ORDER_SIDES),
          )
          .map(
            ([id, status, ageOffset, sym, side]) =>
              new UpdateOrderCmd(id, status, ageOffset, sym, side),
          ),
        fc
          .tuple(orderIdArb, fc.constantFrom(0, 500, 50000))
          .map(([id, age]) => new AddOptimisticOrderCmd(id, age)),
        fc.constantFrom(1000, 30000).map((t) => new RemoveOrphanedOptimisticCmd(t)),
        orderIdArb.map((id) => new RemoveOrderCmd(id)),
        fc
          .tuple(symbolArb, sideArb, nonNegativeDecimalArb(100), positionIdArb, positionModeArb)
          .map(
            ([sym, side, amt, pid, pmode]) =>
              new UpdatePositionCmd(sym, side, amt, pid, pmode),
          ),
        fc.tuple(symbolArb, sideArb).map(([sym, side]) => new RemovePositionCmd(sym, side)),
        fc.boolean().map((b) => new ToggleObserverThrowCmd(b)),
        fc.constant(new ResetOmsCmd()),
      ],
      { maxCommands: 40 },
    );

    fc.assert(
      fc.property(commandsArb, (cmds) => {
        vi.setSystemTime(FIXED_BASE_TIME);
        omsService.reset();
        const real: OmsRealState = { oms: omsService, transitions: [] };
        registerOrderTransitionObserver((order) => {
          real.transitions.push(order);
        });
        const model: OmsModelState = {
          orders: new Map(),
          positions: new Map(),
          observerThrows: false,
        };
        fc.modelRun(() => ({ model, real }), cmds);
      }),
      { numRuns: 100 },
    );
  });

  it("BUG-0003: never exceeds MAX_ORDERS and always preserves the latest 20 inserted orders under overflow", () => {
    const omsInternal = omsService as unknown as { MAX_ORDERS: number };
    const maxOrders = omsInternal.MAX_ORDERS;
    const preserveLatest = 20;

    fc.assert(
      fc.property(
        fc.array(fc.constantFrom(...ORDER_STATUSES), { minLength: 5, maxLength: 60 }),
        (overflowStatuses) => {
          omsService.reset();
          const now = Date.now();

          // Seed exactly MAX_ORDERS pending orders
          for (let i = 0; i < maxOrders; i++) {
            omsService.updateOrder(makeOrder(`seed-${i}`, "pending", now - 10000 + i));
          }

          // Insert overflow batch and verify capacity + preservation window after every insert
          const insertedIds: string[] = [];
          for (let i = 0; i < overflowStatuses.length; i++) {
            const id = `ovf-${i}`;
            insertedIds.push(id);
            omsService.updateOrder(makeOrder(id, overflowStatuses[i], now + i));

            expect(omsService.getAllOrders().length).toBeLessThanOrEqual(maxOrders);
            expect(omsService.getOrder(id)).toBeDefined();

            // Every pending order among the latest PRESERVE_LATEST must remain present
            const recentWindow = insertedIds.slice(-preserveLatest);
            for (const recentId of recentWindow) {
              const idx = Number(recentId.slice(4));
              if (!FINALIZED_STATUSES.has(overflowStatuses[idx])) {
                expect(omsService.getOrder(recentId)).toBeDefined();
              }
            }
          }
        },
      ),
      { numRuns: 10 },
    );
  });

  it("prunes only zero-amount positions when exceeding MAX_POSITIONS, never active non-zero positions", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 20 }),
        fc.integer({ min: 35, max: 55 }),
        (closedCount, activeCount) => {
          omsService.reset();

          for (let i = 0; i < closedCount; i++) {
            omsService.updatePosition({
              symbol: `CLOSED${i}USDT`,
              side: "long",
              amount: new Decimal(0),
              entryPrice: new Decimal(100),
              unrealizedPnl: new Decimal(0),
              leverage: new Decimal(5),
              marginMode: "cross",
              lastUpdated: Date.now(),
            });
          }

          for (let i = 0; i < activeCount; i++) {
            omsService.updatePosition({
              symbol: `ACTIVE${i}USDT`,
              side: "long",
              amount: new Decimal("1.25"),
              entryPrice: new Decimal(100),
              unrealizedPnl: new Decimal(0),
              leverage: new Decimal(5),
              marginMode: "cross",
              lastUpdated: Date.now(),
            });
          }

          const remaining = omsService.getPositions();
          // Every active position must survive
          for (let i = 0; i < activeCount; i++) {
            expect(remaining.some((p) => p.symbol === `ACTIVE${i}USDT`)).toBe(true);
          }
          // Exact surviving count: closed positions are pruned down to MAX_POSITIONS (50),
          // while activeCount > 50 keeps all active positions and 0 closed positions.
          const expectedTotal = Math.max(Math.min(50, closedCount + activeCount), activeCount);
          expect(remaining.length).toBe(expectedTotal);
          const remainingClosed = remaining.filter((p) => p.amount.isZero()).length;
          expect(remainingClosed).toBe(expectedTotal - activeCount);
        },
      ),
      { numRuns: 30 },
    );
  });
});

// ---------------------------------------------------------------------------
// 2. AccountManager State-Machine Model (BUG-0058, BUG-0565, FEAT-0057)
// ---------------------------------------------------------------------------

interface AccountPosModel {
  symbol: string;
  side: "long" | "short";
  size: Decimal;
  liquidationPrice: Decimal;
  markPrice: Decimal;
  marginRate: Decimal;
}

interface AccountModelState {
  snapshotMode: "live" | "paper" | undefined;
  hasPaperBalance: boolean;
  paperBalanceAvailable: string | null;
  paperPositionIds: string[];
  livePositions: Map<string, AccountPosModel>;
  wsOnlyMarginFields: {
    isolationMargin?: Decimal;
    crossMargin?: Decimal;
    isolationFrozen?: Decimal;
    crossFrozen?: Decimal;
    expMoney?: Decimal;
  };
}

interface AccountRealState {
  store: typeof accountState;
}

class HydratePaperSnapshotCmd implements fc.Command<AccountModelState, AccountRealState> {
  constructor(
    readonly available: string,
    readonly margin: string,
    readonly frozen: string,
    readonly posIds: string[],
  ) {}

  check(): boolean {
    return true;
  }

  run(m: AccountModelState, r: AccountRealState): void {
    r.store.hydrateBalance(
      { available: this.available, margin: this.margin, frozen: this.frozen },
      "paper",
    );
    r.store.hydratePositions(
      this.posIds.map((pid) => ({
        positionId: pid,
        symbol: "BTCUSDT",
        side: "long",
        size: "1.5",
        entryPrice: "50000",
        leverage: "10",
        unrealizedPnL: "25",
        margin: "7500",
        marginMode: "isolated",
        liquidationPrice: "45000",
        markPrice: "50016",
        marginRate: "0.05",
        realizedPnl: "0",
      })),
      "paper",
    );

    m.snapshotMode = "paper";
    m.hasPaperBalance = true;
    m.paperBalanceAvailable = this.available;
    m.paperPositionIds = [...this.posIds];
    m.livePositions.clear();

    expect(r.store.snapshotMode).toBe("paper");
    expect(r.store.readUsdtBalance("live")).toBeUndefined();
    const paperBal = r.store.readUsdtBalance("paper");
    expect(paperBal).toBeDefined();
    expect(paperBal!.available.eq(new Decimal(this.available))).toBe(true);
    expect(
      paperBal!.total.eq(
        new Decimal(this.available).plus(this.margin).plus(this.frozen),
      ),
    ).toBe(true);

    expect(r.store.positions.map((p) => p.positionId)).toEqual(this.posIds);
    for (const pid of this.posIds) {
      const pos = r.store.positions.find((p) => p.positionId === pid);
      expect(pos).toBeDefined();
      expect(pos!.size.eq(new Decimal("1.5"))).toBe(true);
      expect(pos!.liquidationPrice.eq(new Decimal("45000"))).toBe(true);
      expect(pos!.markPrice.eq(new Decimal("50016"))).toBe(true);
      expect(pos!.marginRate.eq(new Decimal("0.05"))).toBe(true);
    }
  }

  toString(): string {
    return `HydratePaperSnapshot(avail=${this.available}, pos=${this.posIds.length})`;
  }
}

class HydrateLiveSnapshotCmd implements fc.Command<AccountModelState, AccountRealState> {
  constructor(
    readonly available: string,
    readonly margin: string,
    readonly frozen: string,
    readonly posIds: string[],
  ) {}

  check(): boolean {
    return true;
  }

  run(m: AccountModelState, r: AccountRealState): void {
    r.store.hydrateBalance(
      { available: this.available, margin: this.margin, frozen: this.frozen },
      "live",
    );
    r.store.hydratePositions(
      this.posIds.map((pid) => ({
        positionId: pid,
        symbol: "ETHUSDT",
        side: "short",
        size: "2",
        entryPrice: "3000",
        leverage: "5",
        unrealizedPnL: "10",
        margin: "1200",
        marginMode: "cross",
        liquidationPrice: "3500",
        markPrice: "2995",
        marginRate: "0.04",
        realizedPnl: "0",
      })),
      "live",
    );

    m.snapshotMode = "live";
    m.hasPaperBalance = false;
    m.paperBalanceAvailable = null;
    m.paperPositionIds = [];
    m.livePositions.clear();
    for (const pid of this.posIds) {
      m.livePositions.set(pid, {
        symbol: "ETHUSDT",
        side: "short",
        size: new Decimal("2"),
        liquidationPrice: new Decimal("3500"),
        markPrice: new Decimal("2995"),
        marginRate: new Decimal("0.04"),
      });
    }

    expect(r.store.snapshotMode).toBe("live");
    expect(r.store.readUsdtBalance("paper")).toBeUndefined();

    expect(r.store.positions.map((p) => p.positionId)).toEqual(this.posIds);
    for (const pid of this.posIds) {
      const pos = r.store.positions.find((p) => p.positionId === pid);
      expect(pos).toBeDefined();
      expect(pos!.size.eq(new Decimal("2"))).toBe(true);
      expect(pos!.liquidationPrice.eq(new Decimal("3500"))).toBe(true);
      expect(pos!.markPrice.eq(new Decimal("2995"))).toBe(true);
      expect(pos!.marginRate.eq(new Decimal("0.04"))).toBe(true);
    }

    const usdt = r.store.assets.find((a) => a.currency === "USDT");
    expect(usdt).toBeDefined();
    expect(usdt!.total.eq(usdt!.available.plus(usdt!.margin).plus(usdt!.frozen))).toBe(true);

    // FEAT-0057: REST hydration must preserve WS-only wallet fields when previously set
    if (m.wsOnlyMarginFields.isolationMargin !== undefined) {
      expect(usdt!.isolationMargin?.eq(m.wsOnlyMarginFields.isolationMargin)).toBe(true);
    }
    if (m.wsOnlyMarginFields.crossMargin !== undefined) {
      expect(usdt!.crossMargin?.eq(m.wsOnlyMarginFields.crossMargin)).toBe(true);
    }
    if (m.wsOnlyMarginFields.isolationFrozen !== undefined) {
      expect(usdt!.isolationFrozen?.eq(m.wsOnlyMarginFields.isolationFrozen)).toBe(true);
    }
    if (m.wsOnlyMarginFields.crossFrozen !== undefined) {
      expect(usdt!.crossFrozen?.eq(m.wsOnlyMarginFields.crossFrozen)).toBe(true);
    }
    if (m.wsOnlyMarginFields.expMoney !== undefined) {
      expect(usdt!.expMoney?.eq(m.wsOnlyMarginFields.expMoney)).toBe(true);
    }
  }

  toString(): string {
    return `HydrateLiveSnapshot(avail=${this.available}, pos=${this.posIds.length})`;
  }
}

type WsPosQtyVariant = "omit" | "update" | "closeEvent" | "closeZero";

class WsPartialPositionUpdateCmd implements fc.Command<AccountModelState, AccountRealState> {
  constructor(
    readonly positionId: string,
    readonly unrealizedPNL: string,
    readonly variant: WsPosQtyVariant,
  ) {}

  check(): boolean {
    return true;
  }

  run(m: AccountModelState, r: AccountRealState): void {
    const existingBefore = m.livePositions.get(this.positionId);
    const snapshotPositionsBefore = r.store.positions.map((p) => ({
      positionId: p.positionId,
      size: p.size.toString(),
      liquidationPrice: p.liquidationPrice.toString(),
      markPrice: p.markPrice.toString(),
      marginRate: p.marginRate.toString(),
    }));

    const payload: RawWsPosition = {
      positionId: this.positionId,
      symbol: existingBefore?.symbol ?? "ETHUSDT",
      side: existingBefore?.side ?? "short",
      unrealizedPNL: this.unrealizedPNL,
      ...(this.variant === "closeEvent"
        ? { event: "CLOSE" }
        : this.variant === "closeZero"
          ? { qty: "0" }
          : this.variant === "omit"
            ? {}
            : { qty: "2.5" }),
    };

    r.store.updatePositionFromWs(payload);

    if (m.snapshotMode === "paper") {
      // BUG-0565: Live WS push must NOT touch paper positions or flip mode
      expect(r.store.snapshotMode).toBe("paper");
      expect(r.store.positions.map((p) => p.positionId)).toEqual(m.paperPositionIds);
      expect(
        r.store.positions.map((p) => ({
          positionId: p.positionId,
          size: p.size.toString(),
          liquidationPrice: p.liquidationPrice.toString(),
          markPrice: p.markPrice.toString(),
          marginRate: p.marginRate.toString(),
        })),
      ).toEqual(snapshotPositionsBefore);
      return;
    }

    m.snapshotMode = "live";
    const after = r.store.positions.find((p) => p.positionId === this.positionId);

    if (this.variant === "closeEvent" || this.variant === "closeZero") {
      m.livePositions.delete(this.positionId);
      expect(after).toBeUndefined();
    } else if (existingBefore && this.variant === "omit") {
      // BUG-0058: omitting qty must NEVER close the position or zero out size,
      // and must preserve REST-only fields (liquidationPrice, markPrice, marginRate).
      expect(after).toBeDefined();
      expect(after!.size.eq(existingBefore.size)).toBe(true);
      expect(after!.liquidationPrice.eq(existingBefore.liquidationPrice)).toBe(true);
      expect(after!.markPrice.eq(existingBefore.markPrice)).toBe(true);
      expect(after!.marginRate.eq(existingBefore.marginRate)).toBe(true);
      expect(after!.unrealizedPnl.eq(new Decimal(this.unrealizedPNL))).toBe(true);
    } else if (this.variant === "update") {
      const nextSize = new Decimal("2.5");
      expect(after).toBeDefined();
      expect(after!.size.eq(nextSize)).toBe(true);
      expect(after!.unrealizedPnl.eq(new Decimal(this.unrealizedPNL))).toBe(true);
      if (existingBefore) {
        expect(after!.liquidationPrice.eq(existingBefore.liquidationPrice)).toBe(true);
        expect(after!.markPrice.eq(existingBefore.markPrice)).toBe(true);
        expect(after!.marginRate.eq(existingBefore.marginRate)).toBe(true);
      }
      m.livePositions.set(this.positionId, {
        symbol: existingBefore?.symbol ?? "ETHUSDT",
        side: existingBefore?.side ?? "short",
        size: nextSize,
        liquidationPrice: after!.liquidationPrice,
        markPrice: after!.markPrice,
        marginRate: after!.marginRate,
      });
    } else {
      // Newly created position via partial WS push with omitted qty
      expect(after).toBeDefined();
      m.livePositions.set(this.positionId, {
        symbol: "ETHUSDT",
        side: "short",
        size: after!.size,
        liquidationPrice: after!.liquidationPrice,
        markPrice: after!.markPrice,
        marginRate: after!.marginRate,
      });
    }
  }

  toString(): string {
    return `WsPartialPositionUpdate(${this.positionId}, variant=${this.variant})`;
  }
}

class WsBalanceUpdateCmd implements fc.Command<AccountModelState, AccountRealState> {
  constructor(
    readonly available: string,
    readonly margin: string,
    readonly frozen: string,
    readonly isolationMargin: string,
    readonly crossMargin: string,
    readonly isolationFrozen: string,
    readonly crossFrozen: string,
    readonly expMoney: string,
  ) {}

  check(): boolean {
    return true;
  }

  run(m: AccountModelState, r: AccountRealState): void {
    const payload: RawWsBalance = {
      coin: "USDT",
      available: this.available,
      margin: this.margin,
      frozen: this.frozen,
      isolationMargin: this.isolationMargin,
      crossMargin: this.crossMargin,
      isolationFrozen: this.isolationFrozen,
      crossFrozen: this.crossFrozen,
      expMoney: this.expMoney,
    };

    r.store.updateBalanceFromWs(payload);

    if (m.snapshotMode === "paper") {
      // BUG-0565: Live balance push refused in paper mode
      expect(r.store.snapshotMode).toBe("paper");
      expect(r.store.readUsdtBalance("live")).toBeUndefined();
      if (m.hasPaperBalance && m.paperBalanceAvailable !== null) {
        expect(
          r.store.readUsdtBalance("paper")?.available.eq(new Decimal(m.paperBalanceAvailable)),
        ).toBe(true);
      }
      return;
    }

    m.snapshotMode = "live";
    m.wsOnlyMarginFields = {
      isolationMargin: new Decimal(this.isolationMargin),
      crossMargin: new Decimal(this.crossMargin),
      isolationFrozen: new Decimal(this.isolationFrozen),
      crossFrozen: new Decimal(this.crossFrozen),
      expMoney: new Decimal(this.expMoney),
    };

    const usdt = r.store.assets.find((a) => a.currency === "USDT");
    expect(usdt).toBeDefined();
    expect(usdt!.total.eq(usdt!.available.plus(usdt!.margin).plus(usdt!.frozen))).toBe(true);
    expect(r.store.readUsdtBalance("live")).toBeDefined();
  }

  toString(): string {
    return `WsBalanceUpdate(avail=${this.available})`;
  }
}

class MarkBalanceUnmeasuredCmd implements fc.Command<AccountModelState, AccountRealState> {
  check(): boolean {
    return true;
  }

  run(m: AccountModelState, r: AccountRealState): void {
    r.store.markBalanceUnmeasured();
    if (m.snapshotMode === "live") {
      m.snapshotMode = undefined;
      expect(r.store.snapshotMode).toBeUndefined();
      expect(r.store.readUsdtBalance("live")).toBeUndefined();
    } else if (m.snapshotMode === "paper" && m.hasPaperBalance) {
      // Demoting live measurement must never invalidate a paper snapshot
      expect(r.store.snapshotMode).toBe("paper");
      expect(r.store.readUsdtBalance("paper")).toBeDefined();
    }
  }

  toString(): string {
    return "MarkBalanceUnmeasured()";
  }
}

class ResetAccountCmd implements fc.Command<AccountModelState, AccountRealState> {
  check(): boolean {
    return true;
  }

  run(m: AccountModelState, r: AccountRealState): void {
    r.store.reset();
    m.snapshotMode = undefined;
    m.hasPaperBalance = false;
    m.paperBalanceAvailable = null;
    m.paperPositionIds = [];
    m.livePositions.clear();
    m.wsOnlyMarginFields = {};

    expect(r.store.positions).toHaveLength(0);
    expect(r.store.openOrders).toHaveLength(0);
    expect(r.store.assets).toHaveLength(0);
    expect(r.store.snapshotMode).toBeUndefined();
  }

  toString(): string {
    return "ResetAccount()";
  }
}

describe("AccountManager state-machine properties (BUG-0058, BUG-0565, FEAT-0057)", () => {
  beforeEach(() => {
    accountState.reset();
  });

  afterEach(() => {
    accountState.reset();
  });

  it("enforces paper/live isolation, partial-WS safety, WS-field preservation, and Decimal balance totals", () => {
    const posIdArb = fc.constantFrom("p-1", "p-2", "p-3");
    const posIdListArb = fc.uniqueArray(posIdArb, { minLength: 0, maxLength: 3 });

    const commandsArb = fc.commands(
      [
        fc
          .tuple(
            decimalStrArb(0, 50000),
            decimalStrArb(0, 10000),
            decimalStrArb(0, 5000),
            posIdListArb,
          )
          .map(([a, m, f, pids]) => new HydratePaperSnapshotCmd(a, m, f, pids)),
        fc
          .tuple(
            decimalStrArb(0, 50000),
            decimalStrArb(0, 10000),
            decimalStrArb(0, 5000),
            posIdListArb,
          )
          .map(([a, m, f, pids]) => new HydrateLiveSnapshotCmd(a, m, f, pids)),
        fc
          .tuple(
            posIdArb,
            decimalStrArb(-5000, 5000),
            fc.constantFrom<WsPosQtyVariant>("omit", "update", "closeEvent", "closeZero"),
          )
          .map(([pid, pnl, variant]) => new WsPartialPositionUpdateCmd(pid, pnl, variant)),
        fc
          .tuple(
            decimalStrArb(0, 50000),
            decimalStrArb(0, 10000),
            decimalStrArb(0, 5000),
            decimalStrArb(0, 2000),
            decimalStrArb(0, 2000),
            decimalStrArb(0, 1000),
            decimalStrArb(0, 1000),
            decimalStrArb(0, 1000),
          )
          .map(
            ([a, m, f, iso, cross, isoF, crossF, exp]) =>
              new WsBalanceUpdateCmd(a, m, f, iso, cross, isoF, crossF, exp),
          ),
        fc.constant(new MarkBalanceUnmeasuredCmd()),
        fc.constant(new ResetAccountCmd()),
      ],
      { maxCommands: 35 },
    );

    fc.assert(
      fc.property(commandsArb, (cmds) => {
        accountState.reset();
        const model: AccountModelState = {
          snapshotMode: undefined,
          hasPaperBalance: false,
          paperBalanceAvailable: null,
          paperPositionIds: [],
          livePositions: new Map(),
          wsOnlyMarginFields: {},
        };
        const real: AccountRealState = { store: accountState };
        fc.modelRun(() => ({ model, real }), cmds);
      }),
      { numRuns: 100 },
    );
  });

  it("refuses live WS order pushes in paper mode and removes closed orders in live mode", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...ORDER_SIDES),
        fc.constantFrom("FILLED", "CANCELED", "PART_FILLED_CANCELED"),
        positiveDecimalArb(1, 50000),
        positiveDecimalArb(0.01, 100),
        (side, closedStatus, price, qty) => {
          accountState.reset();
          // Hydrate paper mode first -> live WS order push must be ignored (BUG-0565)
          accountState.hydrateOpenOrders([], "paper");
          accountState.updateOrderFromWs({
            orderId: "ord-paper-guard",
            symbol: "BTCUSDT",
            side,
            type: "limit",
            price: price.toFixed(),
            qty: qty.toFixed(),
            orderStatus: "NEW",
          });
          expect(accountState.openOrders).toHaveLength(0);
          expect(accountState.snapshotMode).toBe("paper");

          // Switch to live mode -> NEW adds order, terminal status removes it
          accountState.hydrateOpenOrders([], "live");
          accountState.updateOrderFromWs({
            orderId: "ord-live-1",
            symbol: "BTCUSDT",
            side,
            type: "limit",
            price: price.toFixed(),
            qty: qty.toFixed(),
            orderStatus: "NEW",
          });
          expect(accountState.openOrders).toHaveLength(1);
          expect(accountState.openOrders[0].price.eq(price)).toBe(true);

          accountState.updateOrderFromWs({
            orderId: "ord-live-1",
            symbol: "BTCUSDT",
            side,
            orderStatus: closedStatus,
          });
          expect(accountState.openOrders).toHaveLength(0);
        },
      ),
      { numRuns: 50 },
    );
  });
});
