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
import * as clientToken from "../../lib/server/clientToken";
import { POST as ordersPost } from "../../routes/api/orders/+server";
import { POST as syncPost } from "../../routes/api/sync/+server";
import { signedEnvelopeRequest } from "../../tests/helpers/signedEnvelopeRequest";
import { containsSensitiveErrorToken } from "../../utils/errorUtils";
import {
  buildPendingOrdersQueryParams,
  buildSyncQueryParams,
} from "../../utils/exchange/venueQueries";
import {
  bitunixVenue,
  normalizeBitunixPendingOrders,
} from "../../utils/server/venues/bitunix";
import {
  liveBookOrderOf,
  venueTradesOf,
} from "../alertEngine/liveGridVenueReads";
import { readPositionStopPlan } from "../trade/positionStopPlan";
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

type FixtureName = (typeof EXPECTED_FIXTURES)[number];

/**
 * Exact per-fixture documented key allowlists so no undocumented or invented
 * Bitunix field (e.g. `tradeSide`) can slip into any committed fixture.
 */
const EXPECTED_FIXTURE_KEYS: Record<FixtureName, readonly string[]> = {
  "pending-orders.json": [
    "clientId",
    "code",
    "ctime",
    "data",
    "effect",
    "fee",
    "leverage",
    "marginMode",
    "msg",
    "mtime",
    "orderId",
    "orderList",
    "positionMode",
    "price",
    "qty",
    "realizedPNL",
    "reduceOnly",
    "slOrderPrice",
    "slOrderType",
    "slPrice",
    "slStopType",
    "source",
    "status",
    "symbol",
    "total",
    "tpOrderPrice",
    "tpOrderType",
    "tpPrice",
    "tpStopType",
    "tradeQty",
    "type",
  ],
  "history-trades.json": [
    "clientId",
    "code",
    "ctime",
    "data",
    "effect",
    "fee",
    "leverage",
    "marginMode",
    "msg",
    "orderId",
    "positionMode",
    "price",
    "qty",
    "realizedPNL",
    "reduceOnly",
    "roleType",
    "source",
    "symbol",
    "total",
    "tradeId",
    "tradeList",
    "type",
  ],
  "pending-tpsl-orders.json": [
    "base",
    "code",
    "data",
    "id",
    "msg",
    "positionId",
    "quote",
    "slOrderPrice",
    "slOrderType",
    "slPrice",
    "slQty",
    "slStopType",
    "symbol",
    "tpOrderPrice",
    "tpOrderType",
    "tpPrice",
    "tpQty",
    "tpStopType",
  ],
  "error-30019.json": ["code", "data", "msg"],
  "error-10002.json": ["code", "data", "msg"],
  "proxy-502-code-zero.json": ["code", "data", "msg"],
};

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

function collectStringValues(value: unknown, values: string[] = []): string[] {
  if (typeof value === "string") {
    values.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) collectStringValues(item, values);
  } else if (value !== null && typeof value === "object") {
    for (const nested of Object.values(value)) {
      collectStringValues(nested, values);
    }
  }
  return values;
}

function normalizeKeyForCredentialCheck(key: string): string {
  return key.toLowerCase().replace(/[-_\s]/g, "");
}

describe("FEAT-0989 — Bitunix REST fixture inventory and hygiene", () => {
  it("lists every fixture file in README.md and has every documented fixture on disk", () => {
    const readme = fs.readFileSync(path.join(REST_FIXTURES_DIR, "README.md"), "utf8");
    const diskJsonFiles = fs
      .readdirSync(REST_FIXTURES_DIR)
      .filter((entry) => entry.endsWith(".json"))
      .sort();

    expect(diskJsonFiles).toEqual([...EXPECTED_FIXTURES].sort());

    const readmeTableMatches = Array.from(
      readme.matchAll(/^\|\s*`([^`]+\.json)`\s*\|/gm),
      (m) => m[1],
    ).sort();
    expect(readmeTableMatches).toEqual(diskJsonFiles);
  });

  it("contains zero credential-like keys (fragment + exact denylist) or sensitive token values in raw text or strings", () => {
    const forbiddenKeyFragments = [
      "apikey",
      "secret",
      "signature",
      "passphrase",
      "nonce",
      "userid",
      "subaccount",
      "token",
      "auth",
      "cookie",
      "password",
      "bearer",
      "privatekey",
      "credential",
      "sessionid",
    ];
    const forbiddenExactNormalizedKeys = new Set(["sign", "uid"]);

    for (const filename of EXPECTED_FIXTURES) {
      const rawText = fs.readFileSync(path.join(REST_FIXTURES_DIR, filename), "utf8");
      expect(
        containsSensitiveErrorToken(rawText),
        `${filename} raw text must not contain sensitive token pattern`,
      ).toBe(false);

      const fixture = loadFixture(filename);
      const keys = collectObjectKeys(fixture);
      for (const key of keys) {
        const normalized = normalizeKeyForCredentialCheck(key);
        const matchesFragment = forbiddenKeyFragments.some((fragment) =>
          normalized.includes(fragment),
        );
        expect(
          matchesFragment || forbiddenExactNormalizedKeys.has(normalized),
          `${filename} must not contain credential-like key "${key}"`,
        ).toBe(false);
      }

      for (const value of collectStringValues(fixture)) {
        expect(
          containsSensitiveErrorToken(value),
          `${filename} must not contain sensitive token value`,
        ).toBe(false);
      }
    }
  });

  it("pins identifier, price, quantity, PnL, and timestamp fields to documented placeholders (no live account captures)", () => {
    const DOC_PLACEHOLDER_TS = 1597026383085; // 2020-08-10 vendor example timestamp

    const pendingOrders = loadFixture<{ data: { orderList: Record<string, unknown>[] } }>(
      "pending-orders.json",
    );
    expect(pendingOrders.data.orderList).toHaveLength(1);
    expect(pendingOrders.data.orderList[0]).toMatchObject({
      orderId: "11111",
      clientId: "22222",
      price: "60000",
      qty: "1",
      tradeQty: "0.5",
      fee: "0.01",
      realizedPNL: "1.78",
      tpPrice: "61000",
      tpOrderPrice: "61000.1",
      slPrice: "59000",
      slOrderPrice: "59000.1",
      ctime: DOC_PLACEHOLDER_TS,
      mtime: DOC_PLACEHOLDER_TS,
    });

    const historyTrades = loadFixture<{ data: { tradeList: Record<string, unknown>[] } }>(
      "history-trades.json",
    );
    expect(historyTrades.data.tradeList).toHaveLength(1);
    expect(historyTrades.data.tradeList[0]).toMatchObject({
      tradeId: "123",
      orderId: "11111",
      clientId: "22222",
      price: "60000",
      qty: "1",
      fee: "0.01",
      realizedPNL: "1.78",
      ctime: DOC_PLACEHOLDER_TS,
    });

    const pendingTpSl = loadFixture<{ data: Record<string, unknown>[] }>("pending-tpsl-orders.json");
    expect(pendingTpSl.data).toHaveLength(1);
    expect(pendingTpSl.data[0]).toMatchObject({
      id: "123",
      positionId: "12345678",
      tpPrice: "50000",
      tpOrderPrice: "50000",
      slPrice: "70000",
      slOrderPrice: "70000",
      tpQty: "0.01",
      slQty: "0.01",
    });
  });

  it("enforces exact per-fixture documented key allowlists with zero invented fields", () => {
    for (const filename of EXPECTED_FIXTURES) {
      const keys = [...collectObjectKeys(loadFixture(filename))].sort();
      expect(keys, `${filename} keys must match documented allowlist`).toEqual(
        [...EXPECTED_FIXTURE_KEYS[filename]].sort(),
      );
      expect(keys.includes("tradeSide"), `${filename} must not invent undocumented tradeSide`).toBe(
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
      scopeGuess: "unclear",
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
      scopeGuess: "unclear",
    });

    // Both legs name one quantity: only the position's size tells what the row
    // covers (BUG-1040). Its legs are limit orders, which cannot be repeated.
    const read = (size?: Decimal) => () => readPositionStopPlan(fixture.data, "12345678", size);
    expect(read()).toThrow("tradeErrors.tpSlScopeUnclear");
    expect(read(new Decimal("0.02"))).toThrow("tradeErrors.tpSlScopeUnclear");
    expect(read(new Decimal("0.01"))).toThrow("tradeErrors.tpSlLegUnreadable");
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
  interface PendingOrdersEnvelope {
    code: number;
    data: { orderList: Record<string, unknown>[]; total: number };
    msg: string;
  }

  function fixtureWithTableSide(side: "BUY" | "SELL"): PendingOrdersEnvelope {
    const fixture = loadFixture<PendingOrdersEnvelope>("pending-orders.json");
    return {
      ...fixture,
      data: {
        ...fixture.data,
        orderList: fixture.data.orderList.map((row) => ({ ...row, side })),
      },
    };
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("fails closed with a named error when the verbatim doc sample omits side", () => {
    // docs/bitunix-api/07_trade.md:507 omits `side` in its Response Example JSON
    // despite documenting `side: BUY / SELL` in the Response Parameters table
    // (L308). Refusing the row guarantees `NormalizedOrder.side: string` is
    // never violated at runtime.
    const verbatim = loadFixture<PendingOrdersEnvelope>("pending-orders.json");
    expect(() => normalizeBitunixPendingOrders(verbatim)).toThrow(
      "bitunix-pending-order-side-missing",
    );
  });

  it("normalizes the get_pending_orders envelope with table-documented side and pipes cleanly into liveBookOrderOf", () => {
    const buyEnvelope = fixtureWithTableSide("BUY");
    const orders = normalizeBitunixPendingOrders(buyEnvelope);
    expect(orders).toHaveLength(1);
    expect(orders[0]).toEqual({
      id: "11111",
      orderId: "11111",
      clientId: "22222",
      symbol: "BTCUSDT",
      type: "LIMIT",
      side: "BUY",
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

    const buyBook = liveBookOrderOf(orders[0]);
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

    const [sellOrder] = normalizeBitunixPendingOrders(fixtureWithTableSide("SELL"));
    const sellBook = liveBookOrderOf(sellOrder);
    expect(sellBook.side).toBe("SELL");
    expect(sellBook.reduceOnly).toBe(false);
    expect("tradeSide" in sellBook).toBe(false);
  });

  it("wires fetchBitunixPendingOrders through normalizeBitunixPendingOrders on executeOrder(pending)", async () => {
    const validEnvelope = fixtureWithTableSide("BUY");
    const rawJson = JSON.stringify(validEnvelope);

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

    expect(result.orders).toEqual([
      {
        id: "11111",
        orderId: "11111",
        clientId: "22222",
        symbol: "BTCUSDT",
        type: "LIMIT",
        side: "BUY",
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
      },
    ]);
  });

  it("fails closed with 502 UNREADABLE on executeOrder(pending) and POST /api/orders?action=pending for malformed HTTP 200 bodies", async () => {
    const malformedCases = [
      { body: "null", expectedMessage: "bitunix-pending-orders-unreadable: expected JSON object envelope" },
      { body: "<html>bad gateway</html>", expectedMessage: "bitunix-pending-orders-unreadable: invalid JSON response" },
      { body: JSON.stringify({ code: 0, msg: "Success", data: null }), expectedMessage: "bitunix-pending-orders-unreadable: expected data object or array" },
      { body: JSON.stringify({ code: 0, msg: "Success", data: "x" }), expectedMessage: "bitunix-pending-orders-unreadable: expected data object or array" },
      { body: JSON.stringify({ code: 0, msg: "Success", data: {} }), expectedMessage: "bitunix-pending-orders-unreadable: expected data.orderList array" },
      { body: JSON.stringify({ msg: "Success", data: { orderList: [] } }), expectedMessage: "bitunix-pending-orders-unreadable: missing envelope code" },
    ];

    for (const { body, expectedMessage } of malformedCases) {
      vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => body,
      } as Response);

      let caught: unknown;
      try {
        await bitunixVenue.executeOrder(
          {
            apiKey: "test-key",
            signature: "test-signature",
            timestamp: "1791034226097",
            nonce: "test-nonce",
            query: "",
          },
          { exchange: "bitunix", type: "pending" },
          "",
        );
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(TypeError);
      expect((caught as Error).message).toBe(expectedMessage);
      expect((caught as { status?: number }).status).toBe(502);
      expect((caught as { venueCode?: string }).venueCode).toBe("UNREADABLE");
      expect((caught as { venueHttpStatus?: number }).venueHttpStatus).toBe(200);
    }

    // Verify route-level HTTP 502 classification (never 500 UNKNOWN) on POST /api/orders?action=pending.
    vi.spyOn(clientToken, "checkClientToken").mockReturnValue(null);
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ code: 0, msg: "Success", data: null }),
    } as Response);

    const { request, url } = await signedEnvelopeRequest(
      "/api/orders?action=pending",
      { exchange: "bitunix", type: "pending" },
      buildPendingOrdersQueryParams("bitunix"),
      "bitunix",
    );
    const routeRes = await ordersPost({
      request,
      url,
      getClientAddress: () => "127.0.0.1",
    } as unknown as Parameters<typeof ordersPost>[0]);

    expect(routeRes.status).toBe(502);
    const routeBody = (await routeRes.json()) as { error?: string; code?: string };
    expect(routeBody.code).toBe("UNREADABLE");
    expect(routeBody.error).toBe(
      "bitunix-pending-orders-unreadable: expected data object or array",
    );
  });

  it("accepts documented empty arrays and fails closed on malformed envelopes, missing/non-zero codes, bad sides, and invalid leverage", () => {
    const validEnvelope = fixtureWithTableSide("BUY");

    const fromBareArray = normalizeBitunixPendingOrders({
      code: 0,
      msg: "Success",
      data: validEnvelope.data.orderList,
    });
    expect(fromBareArray).toHaveLength(1);
    expect(fromBareArray[0].orderId).toBe("11111");

    // Documented empty-account envelopes stay valid.
    expect(
      normalizeBitunixPendingOrders({ code: 0, msg: "Success", data: { orderList: [] } }),
    ).toEqual([]);
    expect(normalizeBitunixPendingOrders({ code: "0", msg: "Success", data: [] })).toEqual([]);

    // Malformed outer envelopes, missing code, null/missing data, missing orderList,
    // and primitive data must all fail closed rather than returning `[]`.
    expect(() => normalizeBitunixPendingOrders(null)).toThrow(
      "bitunix-pending-orders-unreadable: expected JSON object envelope",
    );
    expect(() => normalizeBitunixPendingOrders(undefined)).toThrow(
      "bitunix-pending-orders-unreadable: expected JSON object envelope",
    );
    expect(() => normalizeBitunixPendingOrders("malformed")).toThrow(
      "bitunix-pending-orders-unreadable: expected JSON object envelope",
    );
    expect(() => normalizeBitunixPendingOrders([])).toThrow(
      "bitunix-pending-orders-unreadable: expected JSON object envelope",
    );
    expect(() =>
      normalizeBitunixPendingOrders({ msg: "Success", data: { orderList: [] } }),
    ).toThrow("bitunix-pending-orders-unreadable: missing envelope code");
    expect(() =>
      normalizeBitunixPendingOrders({ code: 0, msg: "Success", data: null }),
    ).toThrow("bitunix-pending-orders-unreadable: expected data object or array");
    expect(() =>
      normalizeBitunixPendingOrders({ code: 0, msg: "Success", data: undefined }),
    ).toThrow("bitunix-pending-orders-unreadable: expected data object or array");
    expect(() =>
      normalizeBitunixPendingOrders({ code: 0, msg: "Success", data: "x" }),
    ).toThrow("bitunix-pending-orders-unreadable: expected data object or array");
    expect(() =>
      normalizeBitunixPendingOrders({ code: 0, msg: "Success", data: {} }),
    ).toThrow("bitunix-pending-orders-unreadable: expected data.orderList array");
    expect(() =>
      normalizeBitunixPendingOrders({ code: 0, msg: "Success", data: { orderList: null } }),
    ).toThrow("bitunix-pending-orders-unreadable: expected data.orderList array");
    expect(() =>
      normalizeBitunixPendingOrders({ code: 0, msg: "Success", data: { orderList: "bad" } }),
    ).toThrow("bitunix-pending-orders-unreadable: expected data.orderList array");

    // Non-zero / malformed envelope error codes must be rejected directly even
    // if a caller invokes `normalizeBitunixPendingOrders` without `assertBitunixOk`.
    expect(() =>
      normalizeBitunixPendingOrders({
        code: 30019,
        msg: "error",
        data: validEnvelope.data.orderList,
      }),
    ).toThrow("bitunix-pending-orders-error-code:30019");
    expect(() =>
      normalizeBitunixPendingOrders({ code: "10002", msg: "error", data: [] }),
    ).toThrow("bitunix-pending-orders-error-code:10002");
    expect(() =>
      normalizeBitunixPendingOrders({ code: null, msg: "error", data: [] }),
    ).toThrow("bitunix-pending-orders-error-code:null");

    // Non-object order list elements must fail closed with named unreadable error.
    expect(() =>
      normalizeBitunixPendingOrders({ code: 0, msg: "Success", data: [null] }),
    ).toThrow("bitunix-pending-orders-unreadable: expected order object element");
    expect(() =>
      normalizeBitunixPendingOrders({ code: 0, msg: "Success", data: ["x"] }),
    ).toThrow("bitunix-pending-orders-unreadable: expected order object element");
    expect(() =>
      normalizeBitunixPendingOrders({ code: 0, msg: "Success", data: { orderList: [123] } }),
    ).toThrow("bitunix-pending-orders-unreadable: expected order object element");

    // Side validation: trim/uppercase exact BUY/SELL; refuse unknown values like HOLD/long.
    const row = validEnvelope.data.orderList[0];
    expect(
      normalizeBitunixPendingOrders({
        code: 0,
        msg: "Success",
        data: { orderList: [{ ...row, side: " BUY " }] },
      })[0].side,
    ).toBe("BUY");
    expect(
      normalizeBitunixPendingOrders({
        code: 0,
        msg: "Success",
        data: { orderList: [{ ...row, side: "sell" }] },
      })[0].side,
    ).toBe("SELL");
    expect(() =>
      normalizeBitunixPendingOrders({
        code: 0,
        msg: "Success",
        data: { orderList: [{ ...row, side: "HOLD" }] },
      }),
    ).toThrow("bitunix-pending-order-side-unknown");
    expect(() =>
      normalizeBitunixPendingOrders({
        code: 0,
        msg: "Success",
        data: { orderList: [{ ...row, side: "long" }] },
      }),
    ).toThrow("bitunix-pending-order-side-unknown");

    // Leverage validation: drop null, non-scalar, boolean, empty string, and non-finite values.
    for (const badLeverage of [null, {}, true, "", "   ", Number.NaN, Number.POSITIVE_INFINITY]) {
      const [order] = normalizeBitunixPendingOrders({
        code: 0,
        msg: "Success",
        data: { orderList: [{ ...row, leverage: badLeverage }] },
      });
      expect(order.leverage).toBeUndefined();
    }
    const [stringLevOrder] = normalizeBitunixPendingOrders({
      code: 0,
      msg: "Success",
      data: { orderList: [{ ...row, leverage: " 20 " }] },
    });
    expect(stringLevOrder.leverage).toBe("20");
  });

  it("liveBookOrderOf fails closed with order-side-unknown on missing, empty, or non-exact sides", () => {
    const [normalized] = normalizeBitunixPendingOrders(fixtureWithTableSide("BUY"));

    expect(() => liveBookOrderOf({ ...normalized, side: "" })).toThrow("order-side-unknown");
    expect(() => liveBookOrderOf({ ...normalized, side: "UNKNOWN" })).toThrow("order-side-unknown");
    expect(() => liveBookOrderOf({ ...normalized, side: "BUYER" })).toThrow("order-side-unknown");
    expect(() => liveBookOrderOf({ ...normalized, side: "RESELL" })).toThrow("order-side-unknown");
    expect(() => liveBookOrderOf({ ...normalized, side: "NOTBUY" })).toThrow("order-side-unknown");
    expect(() => liveBookOrderOf({ ...normalized, side: "long" })).toThrow("order-side-unknown");
    expect(() =>
      liveBookOrderOf({ ...normalized, side: undefined as unknown as string }),
    ).toThrow("order-side-unknown");
  });
});

describe("FEAT-0989 — /api/sync -> venueTradesOf and deriveFeeRatesFromFills against history-trades.json", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function runSyncRouteWithHistoryFixture(): Promise<{ data: RawFill[] }> {
    const rawJson = fs.readFileSync(path.join(REST_FIXTURES_DIR, "history-trades.json"), "utf8");
    vi.spyOn(clientToken, "checkClientToken").mockReturnValue(null);
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: async () => rawJson,
    } as Response);

    const payload = { limit: 10 };
    const { request } = await signedEnvelopeRequest(
      "/api/sync",
      payload,
      buildSyncQueryParams(payload),
    );
    const response = await syncPost({
      request,
      getClientAddress: () => "127.0.0.1",
    } as unknown as Parameters<typeof syncPost>[0]);

    expect(response.status).toBe(200);
    return (await response.json()) as { data: RawFill[] };
  }

  it("unwraps history-trades.json through the real /api/sync handler and feeds venueTradesOf", async () => {
    const syncBody = await runSyncRouteWithHistoryFixture();

    expect(Array.isArray(syncBody.data)).toBe(true);
    expect(syncBody.data).toHaveLength(1);

    expect(() => venueTradesOf(syncBody, { positionSide: "long" })).toThrow("trades-side-unknown");
    expect(() => venueTradesOf(syncBody, { positionSide: "short" })).toThrow("trades-side-unknown");
    expect(() => venueTradesOf(syncBody)).toThrow("trades-side-unknown");

    const trades = venueTradesOf(syncBody, { orderSide: "BUY" });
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

  it("derives fee rates from /api/sync output on the verbatim row and non-zero fixture-shaped fills", async () => {
    const syncBody = await runSyncRouteWithHistoryFixture();
    const [fixtureRow] = syncBody.data;

    // Verbatim vendor sample: 0.01 / (60000 * 1) * 100 = 0.0000166... -> "0" at 4 dp.
    const verbatimDerived = deriveFeeRatesFromFills(syncBody.data);
    expect(verbatimDerived.skipped).toBe(0);
    expect(verbatimDerived.maker).toBeUndefined();
    expect(verbatimDerived.taker?.sampleCount).toBe(1);
    expect(verbatimDerived.taker?.rate.toString()).toBe("0");

    // Non-zero rate checks using the exact fixture field names (`roleType`,
    // `fee`, `price`, `qty`) so a missing ×100 conversion or swapped fields
    // fail loudly instead of rounding to "0".
    const nonZeroFills: RawFill[] = [
      { ...fixtureRow, fee: "36", roleType: "TAKER" }, // 36 / (60000 * 1) * 100 = 0.06%
      { ...fixtureRow, fee: "12", roleType: "MAKER" }, // 12 / (60000 * 1) * 100 = 0.02%
    ];
    const derived = deriveFeeRatesFromFills(nonZeroFills);
    expect(derived.skipped).toBe(0);
    expect(derived.taker?.sampleCount).toBe(1);
    expect(derived.taker?.rate.toString()).toBe("0.06");
    expect(derived.maker?.sampleCount).toBe(1);
    expect(derived.maker?.rate.toString()).toBe("0.02");
  });
});
