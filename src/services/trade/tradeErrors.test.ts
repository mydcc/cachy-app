/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

/**
 * Extracted error shapes (FEAT-0342): names, codes, and message fallbacks
 * must survive the move out of tradeService.ts unchanged.
 */
import { getDisplayMessage } from "../../utils/errorUtils";
import { describe, it, expect } from "vitest";
import {
  BitunixApiError,
  TradeError,
  TRADE_ERRORS,
  invalidVenueResponseError,
  venueEnvelopeFailure,
} from "./tradeErrors";

describe("tradeErrors", () => {
  it("builds a BitunixApiError with code-first message fallback", () => {
    const err = new BitunixApiError(45001, "original", "raw");
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe("BitunixApiError");
    expect(err.code).toBe(45001);
    expect(err.message).toBe("original");
    expect(err.rawMessage).toBe("raw");
  });

  it("falls back to a code-derived message without one", () => {
    const err = new BitunixApiError("frequent");
    expect(err.message).toBe("Bitunix API Error frequent");
    expect(err.rawMessage).toBe("");
  });

  it("builds a TradeError carrying code and details", () => {
    const details = { symbol: "BTCUSDT" };
    const err = new TradeError("trade.fetchFailed", "FETCH_FAILED", details);
    expect(err.name).toBe("TradeError");
    expect(err.code).toBe("FETCH_FAILED");
    expect(err.details).toBe(details);
  });

  describe("venueEnvelopeFailure (BUG-0953 review)", () => {
    const base = { ok: true, status: 200, code: undefined, msg: undefined, error: undefined, venueLabel: "Bitunix" };

    it("accepts HTTP ok with an absent or zero code", () => {
      expect(venueEnvelopeFailure(base)).toBeNull();
      expect(venueEnvelopeFailure({ ...base, code: 0 })).toBeNull();
      expect(venueEnvelopeFailure({ ...base, code: "0" })).toBeNull();
      expect(venueEnvelopeFailure({ ...base, code: " 0 " })).toBeNull();
    });

    it.each([
      ["empty string", ""],
      ["whitespace", "   "],
      ["null", null],
      ["boolean", true],
      ["object", {}],
    ])("fails closed on a malformed code (%s) even on HTTP 200", (_name, code) => {
      const failure = venueEnvelopeFailure({ ...base, code });
      expect(failure).toBeInstanceOf(BitunixApiError);
      // -1 is the no-meaningful-code sentinel; the raw text never says "null".
      expect(failure?.code).toBe(-1);
      expect(failure?.rawMessage).toBe("Unknown API Error");
    });

    it("keeps a malformed-code failure's message when the venue sent one", () => {
      const failure = venueEnvelopeFailure({ ...base, code: null, msg: "odd envelope" });
      expect(failure?.code).toBe(-1);
      expect(failure?.rawMessage).toBe("odd envelope");
    });

    it("rejects a nonzero code on HTTP 200 with the venue code carried", () => {
      const failure = venueEnvelopeFailure({ ...base, code: "10002" });
      expect(failure?.code).toBe("10002");
      expect(failure?.rawMessage).toBe("Bitunix Error: 10002");
    });

    it("uses the HTTP status when the HTTP layer failed and no venue code exists", () => {
      expect(venueEnvelopeFailure({ ...base, ok: false, status: 502 })?.code).toBe(502);
      expect(venueEnvelopeFailure({ ...base, ok: false, status: 502 })?.rawMessage).toBe("Bitunix Error: 502");
    });

    it("carries the HTTP status over a venue code of \"0\" on a failed HTTP layer", () => {
      // Pinned semantics: 408/429/5xx then classify as transport failures
      // downstream (closeAllPositions circuit breaker), as on the non-JSON path.
      const failure = venueEnvelopeFailure({ ...base, ok: false, status: 503, code: "0" });
      expect(failure?.code).toBe(503);
      expect(failure?.rawMessage).toBe("Bitunix Error: 503");
    });

    it("ignores whitespace msg/error and falls back to the venue code", () => {
      const failure = venueEnvelopeFailure({ ...base, ok: false, status: 400, code: "10002", msg: "  ", error: " " });
      expect(failure?.code).toBe("10002");
      expect(failure?.rawMessage).toBe("Bitunix Error: 10002");
    });

    it("prefers msg over error, trimmed", () => {
      const failure = venueEnvelopeFailure({ ...base, ok: false, status: 400, code: "10002", msg: "  venue said no  ", error: "other" });
      expect(failure?.rawMessage).toBe("venue said no");
    });

    it("labels the fallback with the venue that answered", () => {
      const failure = venueEnvelopeFailure({ ...base, ok: false, status: 400, code: "40001", venueLabel: "Bitget" });
      expect(failure?.rawMessage).toBe("Bitget Error: 40001");
    });

    it("shows a Bitunix venue code translated, with the venue message (BUG-1091)", () => {
      const t = (key: string) => (key === "bitunixErrors.10009" ? "Still in progress." : key);
      const failure = venueEnvelopeFailure({ ...base, code: "10009", msg: "Another order operation" });
      expect(failure?.messageKey).toBe("bitunixErrors.10009");
      expect(getDisplayMessage(failure, t as never)).toBe("Still in progress. (Another order operation)");
    });

    it("keeps the venue message without a usable translation (BUG-1091)", () => {
      const failure = venueEnvelopeFailure({ ...base, code: "10008", msg: "qty is wrong" });
      expect(getDisplayMessage(failure, ((key: string) => key) as never)).toBe("qty is wrong");
      expect(getDisplayMessage(failure, (() => "{value} does not comply") as never)).toBe("qty is wrong");
    });

    it("sets no translation key for Bitget or a bare HTTP status (BUG-1091)", () => {
      expect(venueEnvelopeFailure({ ...base, code: "10009", venueLabel: "Bitget" })?.messageKey).toBeUndefined();
      expect(venueEnvelopeFailure({ ...base, ok: false, status: 403 })?.messageKey).toBeUndefined();
    });

    it("sets no translation key for Cachy's own proxy codes (BUG-1091)", () => {
      expect(venueEnvelopeFailure({ ...base, code: "VALIDATION_ERROR" })?.messageKey).toBeUndefined();
    });

    it("keeps the venue message when the translator throws (BUG-1091)", () => {
      const failure = venueEnvelopeFailure({ ...base, code: "10009", msg: "busy" });
      expect(failure?.formatDisplayMessage(() => { throw new Error("broken"); })).toBeNull();
    });

    it("keeps a non-JSON response's status in code and rawMessage", () => {
      const err = invalidVenueResponseError(502, "Bitunix");
      expect(err.code).toBe(502);
      expect(err.message).toBe("apiErrors.invalidResponse");
      expect(err.rawMessage).toBe("Bitunix Error: 502");
    });
  });

  it("keeps the TRADE_ERRORS keys the app matches on", () => {
    expect(TRADE_ERRORS).toEqual({
      POSITION_NOT_FOUND: "tradeErrors.positionNotFound",
      POSITION_MODE_UNKNOWN: "tradeErrors.positionModeUnknown",
      POSITION_MODE_UNKNOWN_OPEN: "tradeErrors.positionModeUnknownOpen",
      ORDER_NOT_FOUND: "tradeErrors.orderNotFound",
      FETCH_FAILED: "trade.fetchFailed",
      CLOSE_ALL_FAILED: "trade.closeAllFailed",
      INVALID_SYMBOL: "trade.invalidSymbol",
    });
  });
});
