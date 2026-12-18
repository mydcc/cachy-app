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
 * Byte-parity contract for FEAT-0405.
 *
 * The exchange signs `JSON.stringify(body)`, so these tests assert the exact
 * serialised string — not `toEqual` on an object, which would pass on a
 * reordered payload that the exchange rejects. Every expectation below is a
 * wire format, not a preference: changing one changes the signature.
 */
import { describe, it, expect } from "vitest";
import { Decimal } from "decimal.js";
import {
  assertBitunixPlaceOrderCloseContract,
  buildBitunixModifyOrderBody,
  buildBitunixOrderPayload,
  buildBitunixPlaceOrderBody,
} from "./bitunixBodies";
import { buildBitgetPlaceOrderBody, buildBitgetModifyOrderBody } from "./bitgetBodies";
import { buildVenueBody } from "./venueBodies";
import {
  ORDER_ERRORS,
  cleanPayload,
  requirePositiveApiNum,
  type ExchangeError,
} from "./orderErrors";
import type { PlaceOrderPayload } from "../../types/orderSchemas";

const asRequest = (value: Record<string, unknown>): PlaceOrderPayload =>
  value as unknown as PlaceOrderPayload;

describe("cleanPayload", () => {
  it("drops only undefined keys, keeping null, empty string and zero", () => {
    const cleaned = cleanPayload({
      a: undefined,
      b: null,
      c: "",
      d: 0,
      e: false,
    } as Record<string, unknown>);

    expect(Object.keys(cleaned)).toEqual(["b", "c", "d", "e"]);
    expect(cleaned).toEqual({ b: null, c: "", d: 0, e: false });
  });

  it("preserves key insertion order", () => {
    const cleaned = cleanPayload({
      z: 1,
      a: 2,
      m: undefined,
      b: 3,
    } as Record<string, unknown>);

    expect(Object.keys(cleaned)).toEqual(["z", "a", "b"]);
  });
});

describe("buildBitunixOrderPayload", () => {
  it("maps a LIMIT order into the venue payload key order", () => {
    const payload = buildBitunixOrderPayload(
      asRequest({
        type: "place-order",
        symbol: "BTCUSDT",
        side: "BUY",
        orderType: "LIMIT",
        qty: "0.5",
        price: "60000",
        reduceOnly: false,
        effect: "GTC",
        clientId: "abc-123",
      }),
    );

    expect(Object.keys(payload)).toEqual([
      "symbol",
      "side",
      "orderType",
      "qty",
      "price",
      "reduceOnly",
      "triggerPrice",
      "tradeSide",
      "positionId",
      "effect",
      "clientId",
      "tpPrice",
      "tpStopType",
      "tpOrderType",
      "tpOrderPrice",
      "slPrice",
      "slStopType",
      "slOrderType",
      "slOrderPrice",
    ]);
  });

  it("omits effect for a MARKET order (FEAT-0069)", () => {
    const payload = buildBitunixOrderPayload(
      asRequest({
        type: "place-order",
        symbol: "BTCUSDT",
        side: "SELL",
        orderType: "MARKET",
        qty: "1",
        reduceOnly: true,
        effect: "GTC",
      }),
    );

    expect(payload.effect).toBeUndefined();
  });

  it("falls back to stopPrice when triggerPrice is absent", () => {
    const payload = buildBitunixOrderPayload(
      asRequest({
        type: "place-order",
        symbol: "BTCUSDT",
        side: "SELL",
        orderType: "MARKET",
        qty: "1",
        stopPrice: "59000",
      }),
    );

    expect(payload.triggerPrice).toBe("59000");
  });
});

describe("buildBitunixPlaceOrderBody", () => {
  it("serialises a LIMIT order to the exact signed bytes", () => {
    const body = buildBitunixPlaceOrderBody(
      buildBitunixOrderPayload(
        asRequest({
          type: "place-order",
          symbol: "BTCUSDT",
          side: "BUY",
          orderType: "LIMIT",
          qty: "0.5",
          price: "60000",
          reduceOnly: false,
          effect: "GTC",
          clientId: "abc-123",
        }),
      ),
    );

    expect(JSON.stringify(body)).toBe(
      '{"symbol":"BTCUSDT","side":"BUY","orderType":"LIMIT","qty":"0.5","price":"60000","reduceOnly":false,"effect":"GTC","clientId":"abc-123"}',
    );
  });

  it("serialises a MARKET order without effect or price", () => {
    const body = buildBitunixPlaceOrderBody(
      buildBitunixOrderPayload(
        asRequest({
          type: "place-order",
          symbol: "BTCUSDT",
          side: "SELL",
          orderType: "MARKET",
          qty: "1",
          reduceOnly: true,
        }),
      ),
    );

    expect(JSON.stringify(body)).toBe(
      '{"symbol":"BTCUSDT","side":"SELL","orderType":"MARKET","qty":"1","reduceOnly":true}',
    );
  });

  it("formats low-priced assets without exponent notation", () => {
    const body = buildBitunixPlaceOrderBody(
      buildBitunixOrderPayload(
        asRequest({
          type: "place-order",
          symbol: "PEPEUSDT",
          side: "BUY",
          orderType: "LIMIT",
          qty: "1000",
          price: "0.000001",
          effect: "GTC",
        }),
      ),
    );

    expect(String(body.price)).not.toContain("e");
    expect(JSON.stringify(body)).toContain('"price":"0.000001"');
  });

  it("rejects a non-positive quantity with the ORDER_ERRORS code", () => {
    expect(() =>
      buildBitunixPlaceOrderBody(
        buildBitunixOrderPayload(
          asRequest({
            type: "place-order",
            symbol: "BTCUSDT",
            side: "BUY",
            orderType: "MARKET",
            qty: "0",
          }),
        ),
      ),
    ).toThrow(ORDER_ERRORS.INVALID_QTY);
  });

  it("rejects a LIMIT order with no price", () => {
    expect(() =>
      buildBitunixPlaceOrderBody(
        buildBitunixOrderPayload(
          asRequest({
            type: "place-order",
            symbol: "BTCUSDT",
            side: "BUY",
            orderType: "LIMIT",
            qty: "1",
            effect: "GTC",
          }),
        ),
      ),
    ).toThrow(ORDER_ERRORS.INVALID_PRICE);
  });

  it("rejects a LIMIT take-profit without its order price", () => {
    expect(() =>
      buildBitunixPlaceOrderBody({
        symbol: "BTCUSDT",
        side: "BUY",
        orderType: "MARKET",
        qty: "1",
        tpOrderType: "LIMIT",
      }),
    ).toThrow(ORDER_ERRORS.INVALID_PRICE);
  });

  it("serialises a STOP_LIMIT order with its trigger price", () => {
    const body = buildBitunixPlaceOrderBody(
      buildBitunixOrderPayload(
        asRequest({
          type: "place-order",
          symbol: "BTCUSDT",
          side: "SELL",
          orderType: "STOP_LIMIT",
          qty: "1",
          price: "58000",
          triggerPrice: "58500",
          effect: "GTC",
        }),
      ),
    );

    expect(JSON.stringify(body)).toBe(
      '{"symbol":"BTCUSDT","side":"SELL","orderType":"STOP_LIMIT","qty":"1","price":"58000","reduceOnly":false,"triggerPrice":"58500","effect":"GTC"}',
    );
  });

  it("serialises a TAKE_PROFIT_LIMIT order with its trigger price", () => {
    const body = buildBitunixPlaceOrderBody(
      buildBitunixOrderPayload(
        asRequest({
          type: "place-order",
          symbol: "BTCUSDT",
          side: "SELL",
          orderType: "TAKE_PROFIT_LIMIT",
          qty: "1",
          price: "62000",
          triggerPrice: "61500",
          effect: "GTC",
        }),
      ),
    );

    expect(JSON.stringify(body)).toBe(
      '{"symbol":"BTCUSDT","side":"SELL","orderType":"TAKE_PROFIT_LIMIT","qty":"1","price":"62000","reduceOnly":false,"triggerPrice":"61500","effect":"GTC"}',
    );
  });
});

describe("Bitunix place-order CLOSE contract (BUG-0979)", () => {
  const expectValidation400 = (fn: () => unknown) => {
    let caught: unknown;
    try {
      fn();
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(Error);
    const err = caught as ExchangeError;
    expect(err.message).toBe(ORDER_ERRORS.VALIDATION_ERROR);
    expect(err.code).toBe("VALIDATION_ERROR");
    expect(err.status).toBe(400);
  };

  it("accepts the hedge close (same side, reduceOnly=false) and keeps positionMode off the wire", () => {
    const payload = buildBitunixOrderPayload(
      asRequest({
        type: "place-order",
        symbol: "BTCUSDT",
        side: "BUY",
        orderType: "MARKET",
        qty: "0.25",
        reduceOnly: false,
        tradeSide: "CLOSE",
        positionId: "662491704776252252",
        positionMode: "HEDGE",
      }),
    );
    const body = buildBitunixPlaceOrderBody(payload);

    expect(JSON.stringify(body)).toBe(
      '{"symbol":"BTCUSDT","side":"BUY","orderType":"MARKET","qty":"0.25","reduceOnly":false,"tradeSide":"CLOSE","positionId":"662491704776252252"}',
    );
  });

  it("accepts the one-way close (inverted side, reduceOnly=true) and keeps positionMode off the wire (BUG-1001)", () => {
    const payload = buildBitunixOrderPayload(
      asRequest({
        type: "place-order",
        symbol: "BTCUSDT",
        side: "SELL",
        orderType: "MARKET",
        qty: "0.25",
        reduceOnly: true,
        tradeSide: "CLOSE",
        positionId: "662491704776252252",
        positionMode: "ONE_WAY",
      }),
    );
    const body = buildBitunixPlaceOrderBody(payload);

    expect(JSON.stringify(body)).toBe(
      '{"symbol":"BTCUSDT","side":"SELL","orderType":"MARKET","qty":"0.25","reduceOnly":true,"tradeSide":"CLOSE","positionId":"662491704776252252"}',
    );
  });

  it("rejects a close whose reduceOnly contradicts its position mode, or that names no mode (BUG-1001)", () => {
    const base = {
      type: "place-order",
      symbol: "BTCUSDT",
      side: "BUY",
      orderType: "MARKET",
      qty: "0.25",
      tradeSide: "CLOSE",
      positionId: "662491704776252252",
    };
    // One-way ignores tradeSide: reduceOnly=false is an add (live 2026-12-18).
    for (const reduceOnly of [false, undefined]) {
      expectValidation400(() =>
        buildBitunixOrderPayload(asRequest({ ...base, reduceOnly, positionMode: "ONE_WAY" })),
      );
    }
    // Hedge same-direction reduceOnly=true is venue error 30019 (BUG-0971).
    expectValidation400(() =>
      buildBitunixOrderPayload(asRequest({ ...base, reduceOnly: true, positionMode: "HEDGE" })),
    );
    // No mode: the close cannot be shaped, so it is refused either way.
    for (const reduceOnly of [true, false]) {
      expectValidation400(() =>
        assertBitunixPlaceOrderCloseContract({ ...base, reduceOnly }, "payload"),
      );
    }
    expectValidation400(() =>
      assertBitunixPlaceOrderCloseContract(
        { tradeSide: "close", reduceOnly: "true", positionId: "662491704776252252", positionMode: "ONE_WAY" },
        "payload",
      ),
    );
  });

  it("rejects a wire body that carries positionMode or a non-boolean reduceOnly", () => {
    expectValidation400(() =>
      buildBitunixPlaceOrderBody({
        symbol: "BTCUSDT",
        side: "SELL",
        orderType: "MARKET",
        qty: "0.25",
        reduceOnly: true,
        tradeSide: "CLOSE",
        positionId: "662491704776252252",
        positionMode: "ONE_WAY",
      } as never),
    );
    for (const badReduceOnly of ["false", "yes", 1, 2, 0, null]) {
      expectValidation400(() =>
        assertBitunixPlaceOrderCloseContract(
          { tradeSide: "CLOSE", reduceOnly: badReduceOnly, positionId: "662491704776252252" },
          "wire",
        ),
      );
    }
  });

  it("rejects tradeSide=CLOSE when positionId is missing, padded, whitespace, or contains control chars", () => {
    for (const positionId of [undefined, "", "   ", " 662491 ", "662491\n", "662491\t", "662491\x00"]) {
      expectValidation400(() =>
        buildBitunixOrderPayload(
          asRequest({
            type: "place-order",
            symbol: "BTCUSDT",
            side: "BUY",
            orderType: "MARKET",
            qty: "0.25",
            reduceOnly: false,
            tradeSide: "CLOSE",
            positionId,
          }),
        ),
      );

      expectValidation400(() =>
        buildBitunixPlaceOrderBody({
          symbol: "BTCUSDT",
          side: "BUY",
          orderType: "MARKET",
          qty: "0.25",
          reduceOnly: false,
          tradeSide: "CLOSE",
          positionId,
        }),
      );
    }
  });

  it("still allows tradeSide=OPEN without positionId and ONE_WAY reduceOnly=true without tradeSide", () => {
    const openBody = buildBitunixPlaceOrderBody(
      buildBitunixOrderPayload(
        asRequest({
          type: "place-order",
          symbol: "BTCUSDT",
          side: "BUY",
          orderType: "MARKET",
          qty: "0.25",
          reduceOnly: false,
          tradeSide: "OPEN",
        }),
      ),
    );
    expect(openBody.tradeSide).toBe("OPEN");
    expect(openBody.positionId).toBeUndefined();

    const oneWayCloseBody = buildBitunixPlaceOrderBody(
      buildBitunixOrderPayload(
        asRequest({
          type: "place-order",
          symbol: "BTCUSDT",
          side: "SELL",
          orderType: "MARKET",
          qty: "0.25",
          reduceOnly: true,
        }),
      ),
    );
    expect(oneWayCloseBody.reduceOnly).toBe(true);
    expect(oneWayCloseBody.tradeSide).toBeUndefined();
  });
});

describe("buildBitunixModifyOrderBody", () => {
  it("serialises a modify request to the exact signed bytes", () => {
    const body = buildBitunixModifyOrderBody({
      orderId: "42",
      symbol: "BTCUSDT",
      qty: "0.5",
      price: "61000",
    });

    expect(JSON.stringify(body)).toBe(
      '{"orderId":"42","symbol":"BTCUSDT","qty":"0.5","price":"61000"}',
    );
  });

  it("keeps the declared field order when optional levels are present", () => {
    const body = buildBitunixModifyOrderBody({
      orderId: "42",
      symbol: "BTCUSDT",
      qty: "0.5",
      tpPrice: "70000",
      slPrice: "50000",
    });

    expect(Object.keys(body)).toEqual([
      "orderId",
      "symbol",
      "qty",
      "tpPrice",
      "slPrice",
    ]);
  });

  it("formats price-like fields without exponent notation", () => {
    const body = buildBitunixModifyOrderBody({
      orderId: "42",
      symbol: "PEPEUSDT",
      qty: "1000",
      price: "0.000001",
    });

    expect(String(body.price)).not.toContain("e");
    expect(JSON.stringify(body)).toContain('"price":"0.000001"');
  });

  it("rejects a non-positive quantity with the ORDER_ERRORS code", () => {
    expect(() =>
      buildBitunixModifyOrderBody({
        orderId: "42",
        symbol: "BTCUSDT",
        qty: "0",
      }),
    ).toThrow(ORDER_ERRORS.INVALID_QTY);
  });

  it("rejects a non-positive price with the ORDER_ERRORS code", () => {
    expect(() =>
      buildBitunixModifyOrderBody({
        orderId: "42",
        symbol: "BTCUSDT",
        qty: "0.5",
        price: "0",
      }),
    ).toThrow(ORDER_ERRORS.INVALID_PRICE);
  });

  it("rejects a LIMIT take-profit without its order price", () => {
    expect(() =>
      buildBitunixModifyOrderBody({
        orderId: "42",
        symbol: "BTCUSDT",
        qty: "0.5",
        tpOrderType: "LIMIT",
      }),
    ).toThrow(ORDER_ERRORS.INVALID_PRICE);
  });
});

describe("requirePositiveApiNum and non-finite/unparseable wire guards", () => {
  const invalidValues: Array<string | number | Decimal | null | undefined> = [
    "NaN",
    "nan",
    "Infinity",
    "infinity",
    "-Infinity",
    "  Infinity  ",
    "abc",
    "",
    "   ",
    "0",
    "-0",
    -1,
    0,
    null,
    undefined,
    NaN,
    Infinity,
    -Infinity,
    new Decimal(NaN),
    new Decimal(Infinity),
  ];

  it("requirePositiveApiNum rejects all non-positive, non-finite, and unparseable values and trims valid strings", () => {
    for (const bad of invalidValues) {
      expect(() => requirePositiveApiNum(bad, ORDER_ERRORS.INVALID_QTY)).toThrow(
        ORDER_ERRORS.INVALID_QTY,
      );
    }
    expect(requirePositiveApiNum("  1.5000  ", ORDER_ERRORS.INVALID_QTY)).toBe("1.5");
    expect(requirePositiveApiNum(new Decimal("1e-9"), ORDER_ERRORS.INVALID_QTY)).toBe("0.000000001");
  });

  it("Bitunix place-order rejects non-finite/invalid qty, price, triggerPrice, and TP/SL fields, and strips price on MARKET", () => {
    const marketWithPrice = buildBitunixPlaceOrderBody({
      symbol: "BTCUSDT",
      side: "BUY",
      orderType: "MARKET",
      qty: "1",
      price: "Infinity",
    });
    expect(marketWithPrice).not.toHaveProperty("price");

    for (const bad of ["NaN", "Infinity", "-Infinity", "abc", "", "0"]) {
      expect(() =>
        buildBitunixPlaceOrderBody({
          symbol: "BTCUSDT",
          side: "BUY",
          orderType: "MARKET",
          qty: bad,
        }),
      ).toThrow(ORDER_ERRORS.INVALID_QTY);

      for (const orderType of ["LIMIT", "STOP_LIMIT", "TAKE_PROFIT_LIMIT"] as const) {
        expect(() =>
          buildBitunixPlaceOrderBody({
            symbol: "BTCUSDT",
            side: "BUY",
            orderType,
            qty: "1",
            price: bad,
          }),
        ).toThrow(ORDER_ERRORS.INVALID_PRICE);
      }

      expect(() =>
        buildBitunixPlaceOrderBody({
          symbol: "BTCUSDT",
          side: "BUY",
          orderType: "MARKET",
          qty: "1",
          triggerPrice: bad,
        }),
      ).toThrow(ORDER_ERRORS.INVALID_TRIGGER);

      for (const field of ["tpPrice", "tpOrderPrice", "slPrice", "slOrderPrice"] as const) {
        expect(() =>
          buildBitunixPlaceOrderBody({
            symbol: "BTCUSDT",
            side: "BUY",
            orderType: "MARKET",
            qty: "1",
            [field]: bad,
          }),
        ).toThrow(ORDER_ERRORS.INVALID_PRICE);
      }
    }
  });

  it("Bitunix modify-order rejects non-finite/invalid qty, price, and TP/SL fields", () => {
    for (const bad of ["NaN", "Infinity", "-Infinity", "abc", "", "0"]) {
      expect(() =>
        buildBitunixModifyOrderBody({
          orderId: "42",
          symbol: "BTCUSDT",
          qty: bad,
        }),
      ).toThrow(ORDER_ERRORS.INVALID_QTY);

      for (const field of ["price", "tpPrice", "tpOrderPrice", "slPrice", "slOrderPrice"] as const) {
        expect(() =>
          buildBitunixModifyOrderBody({
            orderId: "42",
            symbol: "BTCUSDT",
            [field]: bad,
          }),
        ).toThrow(ORDER_ERRORS.INVALID_PRICE);
      }
    }
  });

  it("Bitget place-order, preset TP/SL legs, modify-order, and close-position reject non-finite/invalid fields", () => {
    for (const bad of ["NaN", "Infinity", "-Infinity", "abc", "", "0"]) {
      expect(() =>
        buildBitgetPlaceOrderBody({
          symbol: "BTCUSDT",
          side: "buy",
          orderType: "market",
          size: bad,
          marginMode: "crossed",
        }),
      ).toThrow(ORDER_ERRORS.INVALID_QTY);

      expect(() =>
        buildBitgetPlaceOrderBody({
          symbol: "BTCUSDT",
          side: "buy",
          orderType: "limit",
          size: "1",
          price: bad,
          marginMode: "crossed",
        }),
      ).toThrow(ORDER_ERRORS.INVALID_PRICE);

      expect(() =>
        buildBitgetPlaceOrderBody({
          symbol: "BTCUSDT",
          side: "buy",
          orderType: "market",
          size: "1",
          marginMode: "crossed",
          tpPrice: bad,
        }),
      ).toThrow(ORDER_ERRORS.INVALID_PRICE);

      expect(() =>
        buildBitgetPlaceOrderBody({
          symbol: "BTCUSDT",
          side: "buy",
          orderType: "market",
          size: "1",
          marginMode: "crossed",
          slPrice: "100",
          slOrderType: "LIMIT",
          slOrderPrice: bad,
        }),
      ).toThrow(ORDER_ERRORS.INVALID_PRICE);

      expect(() =>
        buildBitgetModifyOrderBody({
          orderId: "42",
          symbol: "BTCUSDT",
          qty: bad,
        }),
      ).toThrow(ORDER_ERRORS.INVALID_QTY);

      expect(() =>
        buildBitgetModifyOrderBody({
          orderId: "42",
          symbol: "BTCUSDT",
          price: bad,
        }),
      ).toThrow(ORDER_ERRORS.INVALID_PRICE);

      // BUG-0979: Bitunix close-position is refused fail-closed before amount
      // validation, while Bitget UTA close-position still validates amount.
      expect(() =>
        buildVenueBody("bitunix", {
          exchange: "bitunix",
          type: "close-position",
          symbol: "BTCUSDT",
          side: "sell",
          amount: bad,
        } as never),
      ).toThrow(ORDER_ERRORS.VALIDATION_ERROR);

      expect(() =>
        buildVenueBody("bitget", {
          exchange: "bitget",
          type: "close-position",
          symbol: "BTCUSDT",
          side: "sell",
          amount: bad,
          posSide: "long",
          marginMode: "crossed",
        } as never),
      ).toThrow(ORDER_ERRORS.INVALID_AMOUNT);
    }
  });
});
