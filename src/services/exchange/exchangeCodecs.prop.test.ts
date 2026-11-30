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
 * Property-based tests for exchange codecs, wire body builders, mappers,
 * adapter channel vocabularies, and SubscriptionLedger state transitions.
 *
 * Covers historically fixed bugs and architectural invariants:
 * - BUG-0001: Bitget channel vocabulary never claims unsupported/private channels.
 * - BUG-0062 / BUG-0063: Hedge-mode close fields and non-null wire contracts.
 * - BUG-0597: Bitget UTA place/cancel/modify fail-closed payload validation.
 * - ADR-0008 / FEAT-0229: Unsupported verbs refuse loudly on writes, resolve empty on reads.
 * - FEAT-0227: SubscriptionLedger reconcile/forgetIssued/clear state-machine invariants.
 * - FEAT-0405: No scientific notation, no `undefined` keys, deterministic key order.
 */

import { describe, it, expect, vi } from "vitest";
import fc from "fast-check";
import Decimal from "decimal.js";
import {
  buildBitunixOrderPayload,
  buildBitunixClosePositionPayload,
  buildBitunixPlaceOrderBody,
  buildBitunixModifyOrderBody,
  buildBitunixCancelOrderBody,
  buildBitunixCancelAllBody,
  buildBitunixCloseAllPositionsBody,
  buildBitunixFlashCloseBody,
  buildBitunixAccountSettingBody,
} from "../../utils/exchange/bitunixBodies";
import {
  buildBitgetOrderPayload,
  buildBitgetPlaceOrderBody,
  buildBitgetClosePositionPayload,
  buildBitgetCancelOrderBody,
  buildBitgetModifyOrderBody,
  BITGET_UNSUPPORTED_PROTECTION_FIELDS,
  BITGET_PRESET_PROTECTION_FIELDS,
} from "../../utils/exchange/bitgetBodies";
import { ORDER_ERRORS, type ExchangeError } from "../../utils/exchange/orderErrors";
import {
  mapToOMSPosition,
  mapToOMSOrder,
  calculateLiveUnrealizedPnl,
} from "../mappers";
import {
  SubscriptionLedger,
  subscriptionKey,
  type SubscriptionTarget,
} from "./subscriptionLedger";
import { ExchangeUnsupportedError } from "./errors";

vi.mock("../logger", () => ({
  logger: {
    log: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock("../bitunixWs", () => ({
  bitunixWs: {
    connect: vi.fn(),
    destroy: vi.fn(),
    subscribe: vi.fn(),
    unsubscribe: vi.fn(),
    subscribeTrade: vi.fn(() => vi.fn()),
  },
}));

vi.mock("../bitgetWs", () => ({
  bitgetWs: {
    connect: vi.fn(),
    destroy: vi.fn(),
    subscribe: vi.fn(),
    unsubscribe: vi.fn(),
  },
  bitgetWsPrivate: {
    connect: vi.fn(),
    destroy: vi.fn(),
  },
}));

vi.mock("../apiService", () => ({
  apiService: {
    fetchTicker24h: vi.fn(),
    fetchMarketSnapshot: vi.fn(async () => []),
    fetchBitunixKlines: vi.fn(async () => []),
    fetchBitgetKlines: vi.fn(async () => []),
    fetchBitunixFundingRateHistory: vi.fn(async () => []),
  },
}));

vi.mock("../tradeService", () => ({
  tradeService: {
    paperMode: false,
    placeOrder: vi.fn(),
    addToPosition: vi.fn(),
    closePosition: vi.fn(),
    flashClosePosition: vi.fn(),
    cancelOrder: vi.fn(),
    cancelAllOrders: vi.fn(),
    closeAllPositions: vi.fn(),
    modifyOrder: vi.fn(),
    fetchTpSlOrders: vi.fn(async () => []),
    cancelTpSlOrder: vi.fn(),
    modifyTpSlOrder: vi.fn(),
    placePositionTpSl: vi.fn(),
    modifyPositionTpSl: vi.fn(),
    placeTpSlOrder: vi.fn(),
    fetchLeverageMarginMode: vi.fn(),
    fetchTradingPairInfo: vi.fn(),
    fetchPositionMode: vi.fn(),
    changeLeverage: vi.fn(),
    changeMarginMode: vi.fn(),
    changePositionMode: vi.fn(),
    adjustPositionMargin: vi.fn(),
  },
}));

import { bitunixAdapter } from "./bitunixAdapter";
import { bitgetAdapter } from "./bitgetAdapter";

// Arbitraries
const symbolArb = fc.constantFrom("BTCUSDT", "ETHUSDT", "PEPEUSDT", "SHIBUSDT", "SOLUSDT");

// Includes ultra-small meme-coin prices (e.g. 1.23e-9) that JS `.toString()`
// turns into scientific notation while staying within formatApiNum's 20-decimal precision.
const positiveNumStrArb = fc.oneof(
  fc
    .double({ min: 1e-9, max: 1e-5, noNaN: true, noDefaultInfinity: true })
    .map((n) => new Decimal(n).toSignificantDigits(8).toString()),
  fc
    .double({ min: 0.0001, max: 100000, noNaN: true, noDefaultInfinity: true })
    .map((n) => new Decimal(n).toSignificantDigits(8).toFixed()),
);

const nonPositiveNumStrArb = fc.oneof(
  fc.constant("0"),
  fc.constant("-0"),
  fc.constant(""),
  fc.constant("NaN"),
  fc.constant("Infinity"),
  fc
    .double({ min: -100000, max: -1e-9, noNaN: true, noDefaultInfinity: true })
    .map((n) => n.toString()),
);

const orderIdArb = fc
  .stringMatching(/^[A-Za-z0-9_-]{1,24}$/)
  .filter((s) => s.length > 0);

function assertNoUndefinedValues(obj: Record<string, unknown>): void {
  for (const [k, v] of Object.entries(obj)) {
    expect(v, `key "${k}" must not be undefined`).not.toBeUndefined();
  }
}

function assertNoScientificNotation(val: unknown, label: string): void {
  expect(typeof val, `${label} must be a string`).toBe("string");
  expect(String(val), `${label} must not use scientific notation`).not.toMatch(/[eE]/);
  expect(new Decimal(String(val)).gt(0), `${label} must be > 0`).toBe(true);
}

// ---------------------------------------------------------------------------
// 1. Bitunix Body Builders
// ---------------------------------------------------------------------------

describe("Bitunix wire body builders properties", () => {
  it("formats all positive numeric fields without scientific notation and strips all undefined keys", () => {
    fc.assert(
      fc.property(
        symbolArb,
        fc.constantFrom("BUY" as const, "SELL" as const),
        fc.constantFrom("MARKET" as const, "LIMIT" as const),
        positiveNumStrArb,
        positiveNumStrArb,
        fc.boolean(),
        fc.option(positiveNumStrArb, { nil: undefined }),
        fc.option(positiveNumStrArb, { nil: undefined }),
        (symbol, side, orderType, qty, price, reduceOnly, tpPrice, slPrice) => {
          const intermediate = buildBitunixOrderPayload({
            symbol,
            side,
            orderType,
            qty,
            price: orderType === "LIMIT" ? price : undefined,
            reduceOnly,
            effect: "GTC",
            tpPrice,
            slPrice,
          });

          const body = buildBitunixPlaceOrderBody(intermediate);
          assertNoUndefinedValues(body);
          assertNoScientificNotation(body.qty, "qty");
          expect(new Decimal(String(body.qty)).eq(new Decimal(qty))).toBe(true);

          if (orderType === "MARKET") {
            expect(body).not.toHaveProperty("effect");
          } else {
            assertNoScientificNotation(body.price, "price");
            expect(new Decimal(String(body.price)).eq(new Decimal(price))).toBe(true);
          }

          if (tpPrice !== undefined) {
            assertNoScientificNotation(body.tpPrice, "tpPrice");
          }
          if (slPrice !== undefined) {
            assertNoScientificNotation(body.slPrice, "slPrice");
          }
        },
      ),
      { numRuns: 150 },
    );
  });

  it("refuses non-positive qty, LIMIT orders without valid price, and LIMIT TP/SL without orderPrice", () => {
    fc.assert(
      fc.property(symbolArb, nonPositiveNumStrArb, positiveNumStrArb, (symbol, badNum, goodNum) => {
        // Non-positive qty
        expect(() =>
          buildBitunixPlaceOrderBody({
            symbol,
            side: "BUY",
            orderType: "MARKET",
            qty: badNum,
          }),
        ).toThrow(ORDER_ERRORS.INVALID_QTY);

        // LIMIT without positive price
        expect(() =>
          buildBitunixPlaceOrderBody({
            symbol,
            side: "BUY",
            orderType: "LIMIT",
            qty: goodNum,
            price: badNum,
          }),
        ).toThrow(ORDER_ERRORS.INVALID_PRICE);

        // LIMIT TP without tpOrderPrice
        expect(() =>
          buildBitunixPlaceOrderBody({
            symbol,
            side: "BUY",
            orderType: "MARKET",
            qty: goodNum,
            tpPrice: goodNum,
            tpOrderType: "LIMIT",
          }),
        ).toThrow(ORDER_ERRORS.INVALID_PRICE);

        // LIMIT SL without slOrderPrice
        expect(() =>
          buildBitunixPlaceOrderBody({
            symbol,
            side: "BUY",
            orderType: "MARKET",
            qty: goodNum,
            slPrice: goodNum,
            slOrderType: "LIMIT",
          }),
        ).toThrow(ORDER_ERRORS.INVALID_PRICE);
      }),
      { numRuns: 100 },
    );
  });

  it("buildBitunixClosePositionPayload always emits MARKET and reduceOnly=true", () => {
    fc.assert(
      fc.property(symbolArb, fc.constantFrom("BUY", "SELL"), positiveNumStrArb, (symbol, side, qty) => {
        const closePayload = buildBitunixClosePositionPayload({ symbol, side, qty });
        expect(closePayload.orderType).toBe("MARKET");
        expect(closePayload.reduceOnly).toBe(true);
        const body = buildBitunixPlaceOrderBody(closePayload);
        assertNoUndefinedValues(body);
        assertNoScientificNotation(body.qty, "close.qty");
      }),
      { numRuns: 100 },
    );
  });

  it("buildBitunixModifyOrderBody formats present numeric fields and refuses invalid qty/price/LIMIT legs", () => {
    fc.assert(
      fc.property(orderIdArb, symbolArb, positiveNumStrArb, positiveNumStrArb, (orderId, symbol, qty, price) => {
        const body = buildBitunixModifyOrderBody({
          orderId,
          symbol,
          qty,
          price,
        });
        assertNoUndefinedValues(body);
        assertNoScientificNotation(body.qty, "modify.qty");
        assertNoScientificNotation(body.price, "modify.price");

        expect(() =>
          buildBitunixModifyOrderBody({
            orderId,
            symbol,
            tpPrice: price,
            tpOrderType: "LIMIT",
          }),
        ).toThrow(ORDER_ERRORS.INVALID_PRICE);
      }),
      { numRuns: 100 },
    );
  });

  it("buildBitunixAccountSettingBody refuses unaddressed adjust-position-margin with code VALIDATION_ERROR", () => {
    fc.assert(
      fc.property(symbolArb, positiveNumStrArb, (symbol, amount) => {
        let caught: ExchangeError | undefined;
        try {
          buildBitunixAccountSettingBody({
            type: "adjust-position-margin",
            symbol,
            marginCoin: "USDT",
            amount,
          });
        } catch (err) {
          caught = err as ExchangeError;
        }
        expect(caught).toBeDefined();
        expect(caught?.message).toBe(ORDER_ERRORS.VALIDATION_ERROR);
        expect(caught?.code).toBe("VALIDATION_ERROR");

        // Addressing by side or positionId succeeds
        const bySide = buildBitunixAccountSettingBody({
          type: "adjust-position-margin",
          symbol,
          marginCoin: "USDT",
          amount,
          side: "LONG",
        });
        expect(bySide.side).toBe("LONG");
        expect(bySide).not.toHaveProperty("positionId");
      }),
      { numRuns: 60 },
    );
  });

  it("cancel/close-all/flash-close bodies preserve exact wire shape", () => {
    fc.assert(
      fc.property(symbolArb, orderIdArb, fc.option(symbolArb, { nil: undefined }), (symbol, id, optSym) => {
        expect(buildBitunixCancelOrderBody({ symbol, orderId: id })).toEqual({
          symbol,
          orderList: [{ orderId: id }],
        });
        expect(buildBitunixCancelAllBody({ symbol: optSym })).toEqual(
          optSym ? { symbol: optSym } : {},
        );
        expect(buildBitunixCloseAllPositionsBody({ symbol: optSym })).toEqual(
          optSym ? { symbol: optSym } : {},
        );
        expect(buildBitunixFlashCloseBody({ positionId: id })).toEqual({
          positionId: id,
        });
      }),
      { numRuns: 80 },
    );
  });
});

// ---------------------------------------------------------------------------
// 2. Bitget UTA Body Builders (BUG-0597)
// ---------------------------------------------------------------------------

describe("Bitget UTA wire body builders properties (BUG-0597)", () => {
  const validMarginModeArb = fc.constantFrom("cross", "crossed", "isolated", "isolation");

  it("emits valid UTA place-order bodies with no scientific notation, no undefined keys, and explicit marginMode", () => {
    fc.assert(
      fc.property(
        symbolArb,
        fc.constantFrom("BUY" as const, "SELL" as const),
        fc.constantFrom("MARKET" as const, "LIMIT" as const),
        positiveNumStrArb,
        positiveNumStrArb,
        validMarginModeArb,
        fc.oneof(
          fc.constant({ posSide: "long" as const, reduceOnly: false }),
          fc.constant({ posSide: "short" as const, reduceOnly: false }),
          fc.constant({ posSide: undefined, reduceOnly: true }),
          fc.constant({ posSide: undefined, reduceOnly: false }),
        ),
        (symbol, side, orderType, qty, price, marginMode, modeCombo) => {
          const intermediate = buildBitgetOrderPayload({
            symbol,
            side,
            orderType,
            qty,
            price: orderType === "LIMIT" ? price : undefined,
            marginMode,
            posSide: modeCombo.posSide,
            reduceOnly: modeCombo.reduceOnly,
          });
          const body = buildBitgetPlaceOrderBody(intermediate);

          assertNoUndefinedValues(body);
          expect(body.category).toBe("USDT-FUTURES");
          expect(body.side).toBe(side.toLowerCase());
          expect(body.orderType).toBe(orderType.toLowerCase());
          assertNoScientificNotation(body.qty, "bitget.qty");
          expect(["crossed", "isolated"]).toContain(body.marginMode);

          if (orderType === "MARKET") {
            expect(body).not.toHaveProperty("timeInForce");
            expect(body).not.toHaveProperty("price");
          } else {
            assertNoScientificNotation(body.price, "bitget.price");
            expect(body.timeInForce).toBe("gtc");
          }

          // posSide and reduceOnly are mutually exclusive in wire output
          expect(!(body.posSide !== undefined && body.reduceOnly !== undefined)).toBe(true);
        },
      ),
      { numRuns: 150 },
    );
  });

  it("refuses hedge/one-way contradiction (posSide + reduceOnly), missing marginMode, and unsupported trigger fields", () => {
    fc.assert(
      fc.property(
        symbolArb,
        positiveNumStrArb,
        fc.constantFrom("long", "short"),
        fc.constantFrom(...BITGET_UNSUPPORTED_PROTECTION_FIELDS),
        (symbol, qty, posSide, unsupportedField) => {
          // Contradictory posSide + reduceOnly
          expect(() =>
            buildBitgetPlaceOrderBody({
              symbol,
              side: "buy",
              orderType: "market",
              size: qty,
              posSide,
              reduceOnly: true,
              marginMode: "crossed",
            }),
          ).toThrow(ORDER_ERRORS.VALIDATION_ERROR);

          // Missing marginMode (must never default to crossed)
          expect(() =>
            buildBitgetPlaceOrderBody({
              symbol,
              side: "buy",
              orderType: "market",
              size: qty,
            }),
          ).toThrow(ORDER_ERRORS.VALIDATION_ERROR);

          // Unsupported triggerPrice/stopPrice in buildBitgetOrderPayload
          expect(() =>
            buildBitgetOrderPayload({
              symbol,
              side: "BUY",
              orderType: "MARKET",
              qty,
              marginMode: "crossed",
              [unsupportedField]: "50000",
            }),
          ).toThrow(ORDER_ERRORS.VALIDATION_ERROR);
        },
      ),
      { numRuns: 100 },
    );
  });

  it("refuses contradictory preset TP/SL legs (orphaned sub-fields, LIMIT without price, MARKET with price)", () => {
    fc.assert(
      fc.property(symbolArb, positiveNumStrArb, positiveNumStrArb, (symbol, qty, price) => {
        const base = {
          symbol,
          side: "buy",
          orderType: "market",
          size: qty,
          marginMode: "crossed",
        };

        // Orphaned tpStopType without tpPrice
        expect(() =>
          buildBitgetPlaceOrderBody({ ...base, tpStopType: "MARK_PRICE" }),
        ).toThrow(ORDER_ERRORS.VALIDATION_ERROR);

        // LIMIT preset without orderPrice
        expect(() =>
          buildBitgetPlaceOrderBody({ ...base, tpPrice: price, tpOrderType: "LIMIT" }),
        ).toThrow(ORDER_ERRORS.INVALID_PRICE);

        // MARKET preset carrying orderPrice
        expect(() =>
          buildBitgetPlaceOrderBody({
            ...base,
            slPrice: price,
            slOrderType: "MARKET",
            slOrderPrice: price,
          }),
        ).toThrow(ORDER_ERRORS.VALIDATION_ERROR);

        // Valid preset leg maps cleanly with no scientific notation
        const valid = buildBitgetPlaceOrderBody({
          ...base,
          tpPrice: price,
          tpStopType: "MARK_PRICE",
          tpOrderType: "LIMIT",
          tpOrderPrice: price,
        });
        assertNoUndefinedValues(valid);
        assertNoScientificNotation(valid.takeProfit, "takeProfit");
        assertNoScientificNotation(valid.tpLimitPrice, "tpLimitPrice");
        expect(valid.tpTriggerBy).toBe("mark");
        expect(valid.tpOrderType).toBe("limit");
      }),
      { numRuns: 100 },
    );
  });

  it("buildBitgetCancelOrderBody emits only { orderId, category } and buildBitgetModifyOrderBody refuses all protection fields", () => {
    fc.assert(
      fc.property(
        symbolArb,
        orderIdArb,
        positiveNumStrArb,
        fc.constantFrom(
          ...BITGET_UNSUPPORTED_PROTECTION_FIELDS,
          ...BITGET_PRESET_PROTECTION_FIELDS,
        ),
        (symbol, orderId, qty, protectionField) => {
          const cancelBody = buildBitgetCancelOrderBody({
            symbol,
            orderId,
            marginCoin: "USDT",
          });
          expect(cancelBody).toEqual({
            orderId,
            category: "USDT-FUTURES",
          });

          // Modify refuses any protection field
          expect(() =>
            buildBitgetModifyOrderBody({
              orderId,
              symbol,
              qty,
              [protectionField]: "100",
            }),
          ).toThrow(ORDER_ERRORS.VALIDATION_ERROR);

          // Modify refuses missing identifier or missing qty & price
          expect(() => buildBitgetModifyOrderBody({ symbol, qty })).toThrow(
            ORDER_ERRORS.VALIDATION_ERROR,
          );
          expect(() => buildBitgetModifyOrderBody({ orderId, symbol })).toThrow(
            ORDER_ERRORS.VALIDATION_ERROR,
          );

          // Valid modify succeeds with no scientific notation
          const validMod = buildBitgetModifyOrderBody({ orderId, symbol, qty });
          assertNoUndefinedValues(validMod);
          assertNoScientificNotation(validMod.qty, "bitget.modify.qty");
        },
      ),
      { numRuns: 100 },
    );
  });

  it("buildBitgetClosePositionPayload preserves posSide and sets reduceOnly=false for hedge closes", () => {
    fc.assert(
      fc.property(
        symbolArb,
        fc.constantFrom("BUY", "SELL"),
        positiveNumStrArb,
        fc.constantFrom("long", "short"),
        (symbol, side, amount, posSide) => {
          const close = buildBitgetClosePositionPayload({
            symbol,
            side,
            amount,
            posSide,
            marginMode: "isolated",
          });
          expect(close.orderType).toBe("market");
          expect(close.reduceOnly).toBe(false);
          expect(close.posSide).toBe(posSide);

          const body = buildBitgetPlaceOrderBody(close);
          assertNoUndefinedValues(body);
          expect(body.posSide).toBe(posSide);
          expect(body).not.toHaveProperty("reduceOnly");
        },
      ),
      { numRuns: 80 },
    );
  });
});

// ---------------------------------------------------------------------------
// 3. OMS Mappers & Live Unrealized PnL Properties
// ---------------------------------------------------------------------------

describe("OMS mappers and live PnL properties", () => {
  it("calculateLiveUnrealizedPnl is antisymmetric in side, zero at entry, and linear in size", () => {
    fc.assert(
      fc.property(
        positiveNumStrArb,
        positiveNumStrArb,
        positiveNumStrArb,
        (entryStr, markStr, sizeStr) => {
          const entry = new Decimal(entryStr);
          const mark = new Decimal(markStr);
          const size = new Decimal(sizeStr);

          const longPnl = calculateLiveUnrealizedPnl("long", entry, mark, size);
          const shortPnl = calculateLiveUnrealizedPnl("short", entry, mark, size);

          expect(longPnl.plus(shortPnl).isZero()).toBe(true);
          expect(calculateLiveUnrealizedPnl("long", entry, entry, size).isZero()).toBe(true);
          expect(calculateLiveUnrealizedPnl("short", entry, entry, size).isZero()).toBe(true);

          const doubled = calculateLiveUnrealizedPnl("long", entry, mark, size.times(2));
          const expectedDoubled = longPnl.times(2);
          // Decimal.js default precision is 20 significant digits; rounding before vs. after *2 can differ by 1 ULP.
          const tol = expectedDoubled.abs().times("1e-18");
          expect(doubled.minus(expectedDoubled).abs().lte(tol)).toBe(true);
        },
      ),
      { numRuns: 150 },
    );
  });

  it("mapToOMSPosition always produces zero amount on CLOSE event and never yields NaN Decimals", () => {
    fc.assert(
      fc.property(
        fc.record({
          event: fc.option(fc.constantFrom("OPEN", "UPDATE", "CLOSE"), { nil: undefined }),
          symbol: fc.option(symbolArb, { nil: undefined }),
          side: fc.option(fc.constantFrom("BUY", "SELL", "LONG", "SHORT", "buy", "sell", ""), {
            nil: undefined,
          }),
          qty: fc.option(fc.oneof(positiveNumStrArb, nonPositiveNumStrArb), { nil: undefined }),
          avgOpenPrice: fc.option(fc.oneof(positiveNumStrArb, nonPositiveNumStrArb), {
            nil: undefined,
          }),
          unrealizedPNL: fc.option(fc.oneof(positiveNumStrArb, nonPositiveNumStrArb), {
            nil: undefined,
          }),
          leverage: fc.option(fc.oneof(positiveNumStrArb, nonPositiveNumStrArb), {
            nil: undefined,
          }),
          positionId: fc.option(orderIdArb, { nil: undefined }),
        }),
        (raw) => {
          const pos = mapToOMSPosition(raw);
          expect(pos.amount.isNaN()).toBe(false);
          expect(pos.entryPrice.isNaN()).toBe(false);
          expect(pos.unrealizedPnl.isNaN()).toBe(false);
          expect(pos.leverage.isNaN()).toBe(false);
          expect(["long", "short"]).toContain(pos.side);

          if (raw.event === "CLOSE") {
            expect(pos.amount.isZero()).toBe(true);
          }
        },
      ),
      { numRuns: 150 },
    );
  });

  it("mapToOMSOrder always maps to a valid OMSOrderStatus and never yields NaN Decimals", () => {
    const validStatuses = new Set(["pending", "filled", "cancelled", "rejected", "expired"]);
    fc.assert(
      fc.property(
        fc.record({
          orderId: fc.option(orderIdArb, { nil: undefined }),
          symbol: fc.option(symbolArb, { nil: undefined }),
          side: fc.option(fc.constantFrom("BUY", "SELL", "LONG", "SHORT", ""), { nil: undefined }),
          orderStatus: fc.option(
            fc.constantFrom("NEW", "PARTIALLY_FILLED", "FILLED", "CANCELED", "CANCELLED", "REJECTED", "EXPIRED", "UNKNOWN"),
            { nil: undefined },
          ),
          price: fc.option(fc.oneof(positiveNumStrArb, nonPositiveNumStrArb), { nil: undefined }),
          qty: fc.option(fc.oneof(positiveNumStrArb, nonPositiveNumStrArb), { nil: undefined }),
          dealAmount: fc.option(fc.oneof(positiveNumStrArb, nonPositiveNumStrArb), {
            nil: undefined,
          }),
        }),
        (raw) => {
          const order = mapToOMSOrder(raw);
          expect(validStatuses.has(order.status)).toBe(true);
          expect(["buy", "sell"]).toContain(order.side);
          expect(order.price.isNaN()).toBe(false);
          expect(order.amount.isNaN()).toBe(false);
          expect(order.filledAmount.isNaN()).toBe(false);
        },
      ),
      { numRuns: 150 },
    );
  });
});

// ---------------------------------------------------------------------------
// 4. Adapter Channel Vocabulary & Unsupported Verbs (BUG-0001, ADR-0008)
// ---------------------------------------------------------------------------

describe("Exchange adapter channel vocabulary & capability guards (BUG-0001, ADR-0008)", () => {
  it("channelsForRequirement is immune to Object.prototype keys and arbitrary strings, and Bitget never claims price/positions/orders", () => {
    const reqArb = fc.oneof(
      fc.constantFrom(
        "ticker",
        "price",
        "depth",
        "positions",
        "orders",
        "kline_1m",
        "kline_15m",
        "toString",
        "constructor",
        "__proto__",
        "valueOf",
        "hasOwnProperty",
        "",
      ),
      fc.string({ maxLength: 30 }),
    );

    fc.assert(
      fc.property(reqArb, (req) => {
        const bx = bitunixAdapter.marketData.channelsForRequirement(req);
        const bg = bitgetAdapter.marketData.channelsForRequirement(req);

        expect(Array.isArray(bx)).toBe(true);
        expect(Array.isArray(bg)).toBe(true);

        if (req.startsWith("kline_")) {
          expect(bx).toEqual([req]);
          expect(bg).toEqual([req]);
        } else {
          // Neither adapter ever exposes private channels via public requirement mapping
          expect(bx).not.toContain("position");
          expect(bx).not.toContain("order");
          expect(bg).not.toContain("positions");
          expect(bg).not.toContain("orders");
          // BUG-0001: Bitget has no separate price channel
          if (req === "price") {
            expect(bg).toEqual([]);
          }
        }
      }),
      { numRuns: 150 },
    );
  });

  it("bitgetAdapter rejects all unsupported write verbs with ExchangeUnsupportedError", async () => {
    const unsupportedWrites: Array<() => Promise<unknown>> = [
      () => bitgetAdapter.account.changeLeverage("BTCUSDT", 10),
      () => bitgetAdapter.account.changeMarginMode("BTCUSDT", "ISOLATION"),
      () => bitgetAdapter.account.changePositionMode("HEDGE"),
      () =>
        bitgetAdapter.account.adjustPositionMargin({
          symbol: "BTCUSDT",
          amount: new Decimal("10"),
        }),
      () => bitgetAdapter.trading.cancelTpSlOrder({} as never),
      () => bitgetAdapter.trading.modifyTpSlOrder({} as never),
      () => bitgetAdapter.trading.placePositionTpSl({} as never),
      () => bitgetAdapter.trading.modifyPositionTpSl({} as never),
      () => bitgetAdapter.trading.placeTpSlOrder({} as never),
    ];

    for (const invoke of unsupportedWrites) {
      await expect(invoke()).rejects.toBeInstanceOf(ExchangeUnsupportedError);
    }

    // Unsupported reads resolve safely instead of throwing
    await expect(bitgetAdapter.account.fetchFundingRateHistory("BTCUSDT")).resolves.toEqual([]);
    await expect(bitgetAdapter.account.fetchLeverageMarginMode("BTCUSDT")).resolves.toBeUndefined();
    await expect(bitgetAdapter.account.fetchPositionMode()).resolves.toBeUndefined();
    await expect(bitgetAdapter.trading.fetchTpSlOrders()).resolves.toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// 5. SubscriptionLedger State-Machine Model (FEAT-0227)
// ---------------------------------------------------------------------------

interface LedgerModel {
  wanted: Map<string, number>;
  issued: Set<string>;
}

class ReconcileCmd implements fc.Command<LedgerModel, SubscriptionLedger> {
  constructor(readonly intended: SubscriptionTarget[]) {}

  check(): boolean {
    return true;
  }

  run(m: LedgerModel, r: SubscriptionLedger): void {
    const delta = r.reconcile(this.intended);

    const nextWanted = new Map<string, number>();
    for (const t of this.intended) {
      const k = subscriptionKey(t.symbol, t.channel);
      nextWanted.set(k, (nextWanted.get(k) ?? 0) + 1);
    }

    const subKeys = delta.subscribe.map((t) => subscriptionKey(t.symbol, t.channel));
    const unsubKeys = delta.unsubscribe.map((t) => subscriptionKey(t.symbol, t.channel));

    // No duplicate entries within subscribe or unsubscribe
    expect(new Set(subKeys).size).toBe(subKeys.length);
    expect(new Set(unsubKeys).size).toBe(unsubKeys.length);

    // Subscribe and unsubscribe deltas must be disjoint
    for (const k of subKeys) {
      expect(unsubKeys).not.toContain(k);
    }

    // Exact delta verification against reference model
    const expectedSub = new Set<string>();
    for (const k of nextWanted.keys()) {
      if (!m.issued.has(k)) expectedSub.add(k);
    }
    const expectedUnsub = new Set<string>();
    for (const k of m.issued) {
      if (!nextWanted.has(k)) expectedUnsub.add(k);
    }

    expect(new Set(subKeys)).toEqual(expectedSub);
    expect(new Set(unsubKeys)).toEqual(expectedUnsub);

    // Advance model
    m.wanted = nextWanted;
    m.issued = new Set(nextWanted.keys());

    // Post-reconcile invariants
    expect(r.wantedSize).toBe(m.wanted.size);
    expect(r.issuedSize).toBe(m.issued.size);
    expect(r.wantedSize).toBe(r.issuedSize);

    const issuedSet = new Set(
      r.issuedTargets().map((t) => subscriptionKey(t.symbol, t.channel)),
    );
    expect(issuedSet).toEqual(m.issued);

    for (const [k, count] of m.wanted) {
      const sep = k.indexOf(":");
      const channel = k.slice(0, sep);
      const symbol = k.slice(sep + 1);
      expect(r.count(symbol, channel)).toBe(count);
      expect(r.isIssued(symbol, channel)).toBe(true);
    }
  }

  toString(): string {
    return `Reconcile(${this.intended.length} targets)`;
  }
}

class ForgetIssuedCmd implements fc.Command<LedgerModel, SubscriptionLedger> {
  check(): boolean {
    return true;
  }

  run(m: LedgerModel, r: SubscriptionLedger): void {
    r.forgetIssued();
    m.issued.clear();
    expect(r.issuedSize).toBe(0);
    expect(r.wantedSize).toBe(m.wanted.size);
  }

  toString(): string {
    return "ForgetIssued()";
  }
}

class ClearLedgerCmd implements fc.Command<LedgerModel, SubscriptionLedger> {
  check(): boolean {
    return true;
  }

  run(m: LedgerModel, r: SubscriptionLedger): void {
    r.clear();
    m.wanted.clear();
    m.issued.clear();
    expect(r.wantedSize).toBe(0);
    expect(r.issuedSize).toBe(0);
  }

  toString(): string {
    return "ClearLedger()";
  }
}

describe("SubscriptionLedger state-machine properties (FEAT-0227)", () => {
  it("keeps wanted counts, issued set, and reconcile deltas exact across arbitrary reconnects", () => {
    const targetArb: fc.Arbitrary<SubscriptionTarget> = fc.record({
      symbol: fc.constantFrom("BTCUSDT", "ETHUSDT", "BTC:USDT", "SOLUSDT"),
      channel: fc.constantFrom("ticker", "books5", "depth_book5", "kline_1m"),
    });

    const commandsArb = fc.commands(
      [
        fc.array(targetArb, { maxLength: 10 }).map((targets) => new ReconcileCmd(targets)),
        fc.constant(new ForgetIssuedCmd()),
        fc.constant(new ClearLedgerCmd()),
      ],
      { maxCommands: 30 },
    );

    fc.assert(
      fc.property(commandsArb, (cmds) => {
        const model: LedgerModel = { wanted: new Map(), issued: new Set() };
        const real = new SubscriptionLedger();
        fc.modelRun(() => ({ model, real }), cmds);
      }),
      { numRuns: 100 },
    );
  });
});
