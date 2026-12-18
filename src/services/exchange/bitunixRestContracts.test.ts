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
 * FEAT-0989 — Bitunix REST contract conformance suite.
 *
 * Loads every committed fixture under
 * `src/services/exchange/__fixtures__/bitunix/rest/` from disk and exercises
 * it against its real production consumer rather than ad-hoc inline mocks.
 * Provenance (vendor-documented samples vs. synthetic Cachy proxy edge cases)
 * is tracked in that directory's `README.md`.
 */
import fs from "node:fs";
import path from "node:path";
import { Decimal } from "decimal.js";
import { afterEach, describe, expect, it, vi } from "vitest";

import { deriveFeeRatesFromFills, type RawFill } from "../../lib/fees/deriveFeeRates";
import {
  bitunixVenue,
  normalizeBitunixPendingOrders,
} from "../../utils/server/venues/bitunix";
import {
  liveBookOrderOf,
  positionStopPricesOf,
  venueTradesOf,
} from "../alertEngine/liveGridVenueReads";
import {
  normalizeTpSlRows,
  resolveTpSlOrderId,
  type VenueOrderId,
} from "../tpslNormalize";
import { BitunixApiError, venueEnvelopeFailure } from "../trade/tradeErrors";

const REST_FIXTURES_DIR = path.join(__dirname, "__fixtures__/bitunix/rest");

const EXPECTED_FIXTURES = [
  "pending-orders.json",
  "history-trades.json",
  "pending-tpsl-orders.json",
  "error-30019.json",
  "error-10002.json",
  "proxy-502-code-zero.json",
] as const;

function loadFixture<T = Record<string, unknown>>(filename: string): T {
  const filePath = path.join(REST_FIXTURES_DIR, filename);
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8")) as T;
  } catch (cause) {
    throw new Error(`could not load Bitunix REST fixture ${filePath}`, { cause });
  }
}

function collectObjectKeys(value: unknown, keys = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) collectObjectKeys(item, keys);
  } else if (value !== null && typeof value === "object") {
    for (const [key, nested] of Object.entries(value)) {
      keys.add(key);
      collectObjectKeys(nested, keys);
    }
  }
  return keys;
}

describe("FEAT-0989 — Bitunix REST fixture inventory and hygiene", () => {
  it("lists every fixture file in README.md and has every documented fixture on disk", () => {
    const readme = fs.readFileSync(path.join(REST_FIXTURES_DIR, "README.md"), "utf8");
    const diskJsonFiles = fs
      .readdirSync(REST_FIXTURES_DIR)
      .filter((entry) => entry.endsWith(".json"))
      .sort();

    expect(diskJsonFiles).toEqual([...EXPECTED_FIXTURES].sort());

    const readmeTableMatches = Array.from(readme.matchAll(/^\|\s*`([^`]+\.json)`\s*\|/gm), (m) => m[1]).sort();
    expect(readmeTableMatches).toEqual(diskJsonFiles);
  });

  it("contains zero credential-like keys in any committed fixture", () => {
    const forbiddenKeys = new Set([
      "apiKey",
      "api-key",
      "apiSecret",
      "secret",
      "signature",
      "sign",
      "passphrase",
      "nonce",
      "userId",
    ]);

    for (const filename of EXPECTED_FIXTURES) {
      const fixture = loadFixture(filename);
      const keys = collectObjectKeys(fixture);
      for (const forbidden of forbiddenKeys) {
        expect(keys.has(forbidden), `${filename} must not contain "${forbidden}"`).toBe(false);
      }
    }
  });

  it("does not invent undocumented tradeSide fields on pending-orders or history-trades", () => {
    for (const filename of ["pending-orders.json", "history-trades.json"] as const) {
      const keys = collectObjectKeys(loadFixture(filename));
      expect(keys.has("tradeSide"), `${filename} must not invent undocumented tradeSide`).toBe(
        false,
      );
    }
  });
});

describe("FEAT-0989 — venueEnvelopeFailure against error and proxy fixtures", () => {
  it("classifies vendor-documented 30019 envelope on both HTTP 200 and proxied HTTP 502", () => {
    const fixture = loadFixture<{ code: number; data: null; msg: string }>("error-30019.json");

    for (const [ok, status] of [
      [true, 200],
      [false, 502],
    ] as const) {
      const err = venueEnvelopeFailure({
        ok,
        status,
        code: fixture.code,
        msg: fixture.msg,
        error: undefined,
        venueLabel: "Bitunix",
      });

      expect(err).toBeInstanceOf(BitunixApiError);
      expect(err?.code).toBe(30019);
      expect(err?.message).toBe("apiErrors.generic");
      expect(err?.rawMessage).toBe(
        "Order failed. A [Reduce-only] order can not be in the same direction as the open position",
      );
    }
  });

  it("classifies vendor-documented 10002 envelope on both HTTP 200 and proxied HTTP 502", () => {
    const fixture = loadFixture<{ code: number; data: null; msg: string }>("error-10002.json");

    for (const [ok, status] of [
      [true, 200],
      [false, 502],
    ] as const) {
      const err = venueEnvelopeFailure({
        ok,
        status,
        code: fixture.code,
        msg: fixture.msg,
        error: undefined,
        venueLabel: "Bitunix",
      });

      expect(err).toBeInstanceOf(BitunixApiError);
      expect(err?.code).toBe(10002);
      expect(err?.message).toBe("apiErrors.generic");
      expect(err?.rawMessage).toBe("Parameter Error");
    }
  });

  it("preserves HTTP 502 on synthetic proxy-502-code-zero envelope instead of succeeding or losing status", () => {
    const fixture = loadFixture<{ code: string; data: null; msg: string }>(
      "proxy-502-code-zero.json",
    );

    const err = venueEnvelopeFailure({
      ok: false,
      status: 502,
      code: fixture.code,
      msg: fixture.msg,
      error: undefined,
      venueLabel: "Bitunix",
    });

    expect(err).toBeInstanceOf(BitunixApiError);
    expect(err?.code).toBe(502);
    expect(err?.message).toBe("apiErrors.generic");
    expect(err?.rawMessage).toBe("Bitunix Error: 502");
  });

  it("treats the documented success envelopes as valid on HTTP 200", () => {
    for (const filename of [
      "pending-orders.json",
      "history-trades.json",
      "pending-tpsl-orders.json",
    ] as const) {
      const fixture = loadFixture<{ code: number; msg: string }>(filename);
      const err = venueEnvelopeFailure({
        ok: true,
        status: 200,
        code: fixture.code,
        msg: fixture.msg,
        error: undefined,
        venueLabel: "Bitunix",
      });
      expect(err, `${filename} should pass venueEnvelopeFailure`).toBeNull();
    }
  });
});

describe("FEAT-0989 — normalizeTpSlRows and resolveTpSlOrderId against pending-tpsl-orders.json", () => {
  it("splits the documented paired TP/SL row into PROFIT and LOSS legs retaining sourceOrderId", () => {
    const fixture = loadFixture<{ code: number; data: unknown[]; msg: string }>(
      "pending-tpsl-orders.json",
    );

    const legs = normalizeTpSlRows(fixture.data);
    expect(legs).toHaveLength(2);

    const [tpLeg, slLeg] = legs;
    expect(tpLeg).toEqual({
      orderId: "123-tp",
      sourceOrderId: "123",
      symbol: "BTCUSDT",
      planType: "PROFIT",
      triggerPrice: "50000",
      status: "NEW",
      qty: "0.01",
      workingType: "LAST_PRICE",
      price: "50000",
      orderType: "LIMIT",
      positionId: "12345678",
      scopeGuess: "partial",
    });

    expect(slLeg).toEqual({
      orderId: "123-sl",
      sourceOrderId: "123",
      symbol: "BTCUSDT",
      planType: "LOSS",
      triggerPrice: "70000",
      status: "NEW",
      qty: "0.01",
      workingType: "LAST_PRICE",
      price: "70000",
      orderType: "LIMIT",
      positionId: "12345678",
      scopeGuess: "partial",
    });

    expect(positionStopPricesOf(fixture.data)).toEqual([new Decimal("70000")]);
  });

  it("resolves live numeric VenueOrderId via storedRow and stripLegSuffix, and refuses wrong-leg mismatches", () => {
    const fixture = loadFixture<{ code: number; data: unknown[]; msg: string }>(
      "pending-tpsl-orders.json",
    );
    const [tpLeg, slLeg] = normalizeTpSlRows(fixture.data);

    const tpFromStore = resolveTpSlOrderId(tpLeg.orderId, "tp", tpLeg.sourceOrderId, {
      requireNumeric: true,
    });
    expect(tpFromStore).toEqual({ ok: true, orderId: "123", source: "storedRow" });
    if (tpFromStore.ok) {
      const branded: VenueOrderId = tpFromStore.orderId;
      expect(branded).toBe("123");
    }

    const slFromStore = resolveTpSlOrderId(slLeg.orderId, "sl", slLeg.sourceOrderId, {
      requireNumeric: true,
    });
    expect(slFromStore).toEqual({ ok: true, orderId: "123", source: "storedRow" });

    // Without store row hydration, numeric-base stripping recovers the venue id.
    expect(resolveTpSlOrderId(tpLeg.orderId, "tp", undefined, { requireNumeric: true })).toEqual({
      ok: true,
      orderId: "123",
      source: "stripLegSuffix",
    });
    expect(resolveTpSlOrderId(slLeg.orderId, "sl", undefined, { requireNumeric: true })).toEqual({
      ok: true,
      orderId: "123",
      source: "stripLegSuffix",
    });

    // Wrong-leg suffix without storedSourceOrderId must fail closed.
    expect(resolveTpSlOrderId(tpLeg.orderId, "sl", undefined, { requireNumeric: true })).toEqual({
      ok: false,
      reason: "unresolvable-synthetic-leg-id",
    });
    expect(resolveTpSlOrderId(slLeg.orderId, "tp", undefined, { requireNumeric: true })).toEqual({
      ok: false,
      reason: "unresolvable-synthetic-leg-id",
    });
  });
});

describe("FEAT-0989 — normalizeBitunixPendingOrders -> liveBookOrderOf against pending-orders.json", () => {
  it("normalizes the raw documented get_pending_orders envelope including unwrap", () => {
    const fixture = loadFixture("pending-orders.json");

    const orders = normalizeBitunixPendingOrders(fixture);
    expect(orders).toHaveLength(1);
    expect(orders[0]).toEqual({
      id: "11111",
      orderId: "11111",
      clientId: "22222",
      symbol: "BTCUSDT",
      type: "LIMIT",
      side: undefined,
      price: "60000",
      amount: "1",
      filled: "0.5",
      status: "NEW",
      time: 1597026383085,
      mtime: 1597026383085,
      fee: "0.01",
      realizedPNL: "1.78",
      leverage: 15,
      marginMode: "ISOLATION",
      positionMode: "HEDGE",
      tpPrice: "61000",
      tpStopType: "MARK_PRICE",
      tpOrderType: "LIMIT",
      slPrice: "59000",
      slStopType: "MARK_PRICE",
      slOrderType: "LIMIT",
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("wires fetchBitunixPendingOrders through normalizeBitunixPendingOrders on executeOrder(pending)", async () => {
    const rawJson = fs.readFileSync(path.join(REST_FIXTURES_DIR, "pending-orders.json"), "utf8");
    const parsed = JSON.parse(rawJson);

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: async () => rawJson,
    } as Response);

    const result = (await bitunixVenue.executeOrder(
      {
        apiKey: "test-key",
        signature: "test-signature",
        timestamp: "1791034226097",
        nonce: "test-nonce",
        query: "",
      },
      { exchange: "bitunix", type: "pending" },
      "",
    )) as { orders: unknown[] };

    expect(result.orders).toEqual(normalizeBitunixPendingOrders(parsed));
  });

  it("handles bare data arrays and empty/non-object envelopes safely", () => {
    const fixture = loadFixture<{
      code: number;
      data: { orderList: unknown[] };
      msg: string;
    }>("pending-orders.json");

    const fromBareArray = normalizeBitunixPendingOrders({
      code: 0,
      msg: "Success",
      data: fixture.data.orderList,
    });
    expect(fromBareArray).toHaveLength(1);
    expect(fromBareArray[0].orderId).toBe("11111");

    expect(normalizeBitunixPendingOrders({ code: 0, msg: "Success", data: null })).toEqual([]);
    expect(normalizeBitunixPendingOrders(null)).toEqual([]);
    expect(normalizeBitunixPendingOrders(undefined)).toEqual([]);
    expect(normalizeBitunixPendingOrders("malformed")).toEqual([]);
  });

  it("feeds normalized pending orders into liveBookOrderOf without inventing tradeSide", () => {
    const fixture = loadFixture("pending-orders.json");
    const [normalized] = normalizeBitunixPendingOrders(fixture);

    // The verbatim Response Example in docs/bitunix-api/07_trade.md:507 omits
    // `side` (unlike the Response Parameters table at L308). Calling
    // `liveBookOrderOf` with an absent side fails closed instead of silently
    // misclassifying an unknown side.
    expect(() => liveBookOrderOf(normalized)).toThrow(TypeError);

    // With the table-documented `side` field present (`07_trade.md:308`),
    // `liveBookOrderOf` maps every field cleanly and leaves `tradeSide` unset
    // (non-grid `clientId` + `get_pending_orders` documents no `tradeSide`).
    const buyBook = liveBookOrderOf({ ...normalized, side: "BUY" });
    expect(buyBook).toEqual({
      orderId: "11111",
      clientId: "22222",
      symbol: "BTCUSDT",
      side: "BUY",
      reduceOnly: false,
      qty: "1",
      price: "60000",
      filledQty: "0.5",
      updatedAt: 1597026383085,
      fee: "0.01",
      status: "NEW",
    });
    expect("tradeSide" in buyBook).toBe(false);

    const sellBook = liveBookOrderOf({ ...normalized, side: "SELL" });
    expect(sellBook.side).toBe("SELL");
    expect(sellBook.reduceOnly).toBe(false);
    expect("tradeSide" in sellBook).toBe(false);
  });
});

describe("FEAT-0989 — venueTradesOf and deriveFeeRatesFromFills against history-trades.json", () => {
  interface HistoryTradesEnvelope {
    code: number;
    data: { tradeList: RawFill[]; total: number };
    msg: string;
  }

  it("preserves the vendor { data: { tradeList, total } } envelope shape and unwraps like /api/sync", () => {
    const fixture = loadFixture<HistoryTradesEnvelope>("history-trades.json");

    expect(fixture.code).toBe(0);
    expect(fixture.data.total).toBe(10);
    expect(Array.isArray(fixture.data.tradeList)).toBe(true);
    expect(fixture.data.tradeList).toHaveLength(1);
  });

  it("fails closed with trades-side-unknown under a positionSide hint and succeeds under an orderSide hint", () => {
    const fixture = loadFixture<HistoryTradesEnvelope>("history-trades.json");
    // Mirrors src/routes/api/sync/+server.ts (`return data.data?.tradeList || []`).
    const tradeList = fixture.data.tradeList;

    expect(() => venueTradesOf({ data: tradeList }, { positionSide: "long" })).toThrow(
      "trades-side-unknown",
    );
    expect(() => venueTradesOf({ data: tradeList }, { positionSide: "short" })).toThrow(
      "trades-side-unknown",
    );
    expect(() => venueTradesOf({ data: tradeList })).toThrow("trades-side-unknown");

    const trades = venueTradesOf({ data: tradeList }, { orderSide: "BUY" });
    expect(trades).toHaveLength(1);
    expect(trades[0]).toEqual({
      tradeId: "123",
      orderId: "11111",
      clientId: "22222",
      side: "BUY",
      qty: new Decimal("1"),
      price: new Decimal("60000"),
      fee: new Decimal("0.01"),
      at: 1597026383085,
      reduceOnly: false,
    });
  });

  it("derives taker fee rate cleanly from the documented roleType/fee/price/qty fields", () => {
    const fixture = loadFixture<HistoryTradesEnvelope>("history-trades.json");
    const tradeList = fixture.data.tradeList;

    const derived = deriveFeeRatesFromFills(tradeList);
    expect(derived.skipped).toBe(0);
    expect(derived.maker).toBeUndefined();
    expect(derived.taker).toBeDefined();
    expect(derived.taker?.sampleCount).toBe(1);
    // 0.01 / (60000 * 1) * 100 = 0.00001666... -> 0 at 4 decimal places.
    expect(derived.taker?.rate.toString()).toBe("0");
  });
});
