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
 * - BUG-0058: Partial WS position pushes without `qty` must never close an open position.
 * - BUG-0064: Partial WS position pushes without `positionId`/`positionMode` must preserve known values.
 * - BUG-0065: REST balance hydration preserves WS-only margin fields; WS updates preserve REST-only position fields.
 * - BUG-0565: Live WS pushes must never contaminate a paper-mode snapshot.
 * - FEAT-0025: Transition observer deduplication and exception isolation.
 * - FEAT-0327: Explicit position removal drops stale metadata cleanly.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fc from "fast-check";
import Decimal from "decimal.js";
import { omsService, registerOrderTransitionObserver } from "./omsService";
import type { OMSOrder, OMSOrderStatus, OMSPosition } from "./omsTypes";
import { accountState, type RawWsPosition, type RawWsBalance } from "../stores/account.svelte";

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
    .double({ min, max, noNaN: true, noDefaultInfinity: true })
    .map((n) => new Decimal(n).toSignificantDigits(8).toFixed());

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
  transitionCount: number;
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
    readonly timestamp: number,
    readonly symbol: string,
    readonly side: "buy" | "sell",
  ) {}

  check(): boolean {
    return true;
  }

  run(m: OmsModelState, r: OmsRealState): void {
    const prev = m.orders.get(this.id);
    const transitionsBefore = r.transitions.length;

    r.oms.updateOrder(makeOrder(this.id, this.status, this.timestamp, this.symbol, this.side));

    // Transition observer fires iff previous?.status !== new status
    const expectedTransition = prev?.status !== this.status;
    if (expectedTransition && !m.observerThrows) {
      expect(r.transitions.length).toBe(transitionsBefore + 1);
      expect(r.transitions[r.transitions.length - 1].id).toBe(this.id);
      expect(r.transitions[r.transitions.length - 1].status).toBe(this.status);
      m.transitionCount += 1;
    } else if (!expectedTransition) {
      expect(r.transitions.length).toBe(transitionsBefore);
    }

    // Order must always be stored immediately after updateOrder (never rejected or evicted on insert)
    const stored = r.oms.getOrder(this.id);
    expect(stored).toBeDefined();
    expect(stored?.status).toBe(this.status);

    m.orders.set(this.id, {
      status: this.status,
      isOptimistic: false,
      timestamp: this.timestamp,
    });

    // Bounded capacity invariant (assuming no optimistic orders pushed it past MAX_ORDERS)
    expect(r.oms.getAllOrders().length).toBeLessThanOrEqual(2000 + m.orders.size);
  }

  toString(): string {
    return `UpdateOrder(${this.id}, ${this.status})`;
  }
}

class AddOptimisticOrderCmd implements fc.Command<OmsModelState, OmsRealState> {
  constructor(
    readonly id: string,
    readonly timestamp: number,
  ) {}

  check(m: Readonly<OmsModelState>): boolean {
    return !m.orders.has(this.id);
  }

  run(m: OmsModelState, r: OmsRealState): void {
    const order = makeOrder(this.id, "pending", this.timestamp);
    r.oms.addOptimisticOrder(order);

    const stored = r.oms.getOrder(this.id);
    expect(stored).toBeDefined();
    expect(stored?._isOptimistic).toBe(true);

    m.orders.set(this.id, {
      status: "pending",
      isOptimistic: true,
      timestamp: this.timestamp,
    });
  }

  toString(): string {
    return `AddOptimisticOrder(${this.id}, ts=${this.timestamp})`;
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

describe("OrderManagementSystem state-machine properties", () => {
  beforeEach(() => {
    omsService.reset();
    registerOrderTransitionObserver(null);
  });

  afterEach(() => {
    omsService.reset();
    registerOrderTransitionObserver(null);
  });

  it("maintains order, optimistic-cleanup, observer, and position-merge invariants across arbitrary interleavings", () => {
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
              new UpdateOrderCmd(id, status, Date.now() - ageOffset, sym, side),
          ),
        fc
          .tuple(orderIdArb, fc.constantFrom(0, 500, 50000))
          .map(([id, age]) => new AddOptimisticOrderCmd(id, Date.now() - age)),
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
        omsService.reset();
        const real: OmsRealState = { oms: omsService, transitions: [] };
        registerOrderTransitionObserver((order) => {
          real.transitions.push(order);
        });
        const model: OmsModelState = {
          orders: new Map(),
          positions: new Map(),
          transitionCount: 0,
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
        fc.integer({ min: 35, max: 50 }),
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
          // When total <= 50 or after pruning closed positions, size never exceeds max(50, activeCount)
          expect(remaining.length).toBeLessThanOrEqual(Math.max(50, activeCount));
        },
      ),
      { numRuns: 30 },
    );
  });
});

// ---------------------------------------------------------------------------
// 2. AccountManager State-Machine Model (BUG-0058, BUG-0065, BUG-0565)
// ---------------------------------------------------------------------------

interface AccountModelState {
  snapshotMode: "live" | "paper" | undefined;
  balanceMeasured: boolean;
  hasPaperBalance: boolean;
  paperBalanceAvailable: string | null;
  paperPositionIds: string[];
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
    m.balanceMeasured = true;
    m.hasPaperBalance = true;
    m.paperBalanceAvailable = this.available;
    m.paperPositionIds = [...this.posIds];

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
    m.balanceMeasured = true;
    m.hasPaperBalance = false;
    m.paperBalanceAvailable = null;
    m.paperPositionIds = [];

    expect(r.store.snapshotMode).toBe("live");
    expect(r.store.readUsdtBalance("paper")).toBeUndefined();

    const usdt = r.store.assets.find((a) => a.currency === "USDT");
    expect(usdt).toBeDefined();
    expect(usdt!.total.eq(usdt!.available.plus(usdt!.margin).plus(usdt!.frozen))).toBe(true);

    // BUG-0065: REST hydration must preserve WS-only wallet fields when previously set
    if (m.wsOnlyMarginFields.isolationMargin !== undefined) {
      expect(usdt!.isolationMargin?.eq(m.wsOnlyMarginFields.isolationMargin)).toBe(true);
    }
    if (m.wsOnlyMarginFields.crossMargin !== undefined) {
      expect(usdt!.crossMargin?.eq(m.wsOnlyMarginFields.crossMargin)).toBe(true);
    }
  }

  toString(): string {
    return `HydrateLiveSnapshot(avail=${this.available}, pos=${this.posIds.length})`;
  }
}

class WsPartialPositionUpdateCmd implements fc.Command<AccountModelState, AccountRealState> {
  constructor(
    readonly positionId: string,
    readonly unrealizedPNL: string,
    readonly omitQty: boolean,
    readonly explicitClose: boolean,
  ) {}

  check(): boolean {
    return true;
  }

  run(m: AccountModelState, r: AccountRealState): void {
    const existingBefore = r.store.positions.find((p) => p.positionId === this.positionId);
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
      ...(this.explicitClose
        ? { event: "CLOSE" }
        : this.omitQty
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

    if (this.explicitClose) {
      expect(after).toBeUndefined();
    } else if (existingBefore && this.omitQty) {
      // BUG-0058: omitting qty must NEVER close the position or zero out size,
      // and must preserve REST-only fields (liquidationPrice, markPrice, marginRate).
      expect(after).toBeDefined();
      expect(after!.size.eq(existingBefore.size)).toBe(true);
      expect(after!.liquidationPrice.eq(existingBefore.liquidationPrice)).toBe(true);
      expect(after!.markPrice.eq(existingBefore.markPrice)).toBe(true);
      expect(after!.marginRate.eq(existingBefore.marginRate)).toBe(true);
      expect(after!.unrealizedPnl.eq(new Decimal(this.unrealizedPNL))).toBe(true);
    } else {
      expect(after).toBeDefined();
    }
  }

  toString(): string {
    return `WsPartialPositionUpdate(${this.positionId}, omitQty=${this.omitQty}, close=${this.explicitClose})`;
  }
}

class WsBalanceUpdateCmd implements fc.Command<AccountModelState, AccountRealState> {
  constructor(
    readonly available: string,
    readonly margin: string,
    readonly frozen: string,
    readonly isolationMargin: string,
    readonly crossMargin: string,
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
      isolationFrozen: "0",
      crossFrozen: "0",
      expMoney: "0",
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
    m.balanceMeasured = true;
    m.wsOnlyMarginFields = {
      isolationMargin: new Decimal(this.isolationMargin),
      crossMargin: new Decimal(this.crossMargin),
      isolationFrozen: new Decimal(0),
      crossFrozen: new Decimal(0),
      expMoney: new Decimal(0),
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
      m.balanceMeasured = false;
      expect(r.store.readUsdtBalance("live")).toBeUndefined();
    } else if (m.snapshotMode === "paper" && m.hasPaperBalance) {
      // Demoting live measurement must never invalidate a paper snapshot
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
    m.balanceMeasured = false;
    m.hasPaperBalance = false;
    m.paperBalanceAvailable = null;
    m.paperPositionIds = [];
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

describe("AccountManager state-machine properties (BUG-0058, BUG-0065, BUG-0565)", () => {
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
          .tuple(posIdArb, decimalStrArb(-5000, 5000), fc.boolean(), fc.boolean())
          .map(
            ([pid, pnl, omitQty, close]) =>
              new WsPartialPositionUpdateCmd(pid, pnl, omitQty, close),
          ),
        fc
          .tuple(
            decimalStrArb(0, 50000),
            decimalStrArb(0, 10000),
            decimalStrArb(0, 5000),
            decimalStrArb(0, 2000),
            decimalStrArb(0, 2000),
          )
          .map(([a, m, f, iso, cross]) => new WsBalanceUpdateCmd(a, m, f, iso, cross)),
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
          balanceMeasured: false,
          hasPaperBalance: false,
          paperBalanceAvailable: null,
          paperPositionIds: [],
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
