// @vitest-environment node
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

import { describe, it, expect, vi } from "vitest";
import {
  getBitunixErrorKey,
  getErrorMessage,
  getDisplayMessage,
  mapApiErrorToLabel,
  extractEntryErrorDetail,
} from "./errorUtils";
import { BitunixApiError } from "../services/tradeService";
import { PaperExchangeError } from "../services/paperExchange";
import { OrderRefusedError } from "../services/orderGate";

describe("errorUtils", () => {
  describe("getBitunixErrorKey", () => {
    it("should return the correct key for a known error code", () => {
      expect(getBitunixErrorKey(10001)).toBe("bitunixErrors.10001");
      expect(getBitunixErrorKey("10003")).toBe("bitunixErrors.10003");
      expect(getBitunixErrorKey(30042)).toBe("bitunixErrors.30042");
    });

    it("should return keyed error even for unknown code (dynamic mapping)", () => {
      // Updated to match implementation which returns bitunixErrors.{code}
      expect(getBitunixErrorKey(99999)).toBe("bitunixErrors.99999");
      expect(getBitunixErrorKey("invalid_code")).toBe("bitunixErrors.invalid_code");
    });

    it("should handle number and string inputs correctly", () => {
      expect(getBitunixErrorKey(20001)).toBe("bitunixErrors.20001");
      expect(getBitunixErrorKey("20001")).toBe("bitunixErrors.20001");
    });
  });

  describe("getErrorMessage", () => {
    it("should extract message from Error object", () => {
      const error = new Error("Test error");
      expect(getErrorMessage(error)).toBe("Test error");
    });

    it("should return string if error is a string", () => {
      expect(getErrorMessage("String error")).toBe("String error");
    });

    it("should extract message from object with message property", () => {
      const error = { message: "Object error" };
      expect(getErrorMessage(error)).toBe("Object error");
    });

    it("should return string representation for other types", () => {
      expect(getErrorMessage(123)).toBe("123");
      expect(getErrorMessage(null)).toBe("null");
      expect(getErrorMessage(undefined)).toBe("undefined");
      expect(getErrorMessage({ foo: "bar" })).toBe("[object Object]");
    });
  });

  describe("getDisplayMessage", () => {
    it("returns rawMessage from BitunixApiError instead of the i18n key in message", () => {
      const err = new BitunixApiError(10001, "apiErrors.generic", "Invalid Quantity");
      expect(err.message).toBe("apiErrors.generic");
      // Must not leak the i18n key into user-facing toasts/modals
      expect(getDisplayMessage(err)).toBe("Invalid Quantity");
    });

    it("falls back to message for plain Error instances without rawMessage", () => {
      expect(getDisplayMessage(new Error("tradeErrors.positionNotFound"))).toBe(
        "tradeErrors.positionNotFound",
      );
    });

    it("ignores empty rawMessage and falls back to message", () => {
      const err = new BitunixApiError(500, "apiErrors.generic", "");
      expect(getDisplayMessage(err)).toBe("apiErrors.generic");
    });

    it("handles non-Error inputs", () => {
      expect(getDisplayMessage("Network down")).toBe("Network down");
      expect(getDisplayMessage({ rawMessage: "oops" })).toBe("oops");
    });

    it("renders a paper refusal through the catalogue with its values", () => {
      const err = new PaperExchangeError("PAPER_TPSL_INVALID", "orderGate.invalidTpSl", {
        field: "stopLoss",
        actual: "51000",
        entryPrice: "50000",
        side: "LONG",
      });
      const t = (key: string, options?: { values?: Record<string, unknown> }) =>
        `${key} ${JSON.stringify(options?.values ?? {})}`;
      expect(getDisplayMessage(err, t as never)).toBe(
        'orderGate.invalidTpSl {"field":"stopLoss","actual":"51000","entryPrice":"50000","side":"LONG"}',
      );
    });

    it("leaves a paper error without values on the legacy path", () => {
      const err = new PaperExchangeError("PAPER_NO_POSITION", "tradeErrors.positionNotFound");
      const t = (key: string) => key;
      expect(getDisplayMessage(err, t as never)).toBe("tradeErrors.positionNotFound");
    });

    it("renders an OrderRefusedError through translateRefusal when t is provided", () => {
      const err = new OrderRefusedError({
        field: "stopLoss",
        reason: "mismatch",
        messageKey: "orderGate.stopLossMismatch",
        values: { actual: "50000" },
      });
      const t = (key: string, options?: { values?: Record<string, unknown> }) =>
        `${key}:${JSON.stringify(options?.values ?? {})}`;
      expect(getDisplayMessage(err, t as never)).toBe(
        'orderGate.stopLossMismatch:{"actual":"50000"}',
      );
    });

    it("skips formatDisplayMessage when t is omitted on a DisplayableError", () => {
      const formatDisplayMessage = vi.fn(() => "formatted");
      const err = { message: "raw fallback", formatDisplayMessage };
      expect(getDisplayMessage(err)).toBe("raw fallback");
      expect(formatDisplayMessage).not.toHaveBeenCalled();
    });

    it("falls back to message when formatDisplayMessage returns an empty string", () => {
      const err = {
        message: "fallback message",
        formatDisplayMessage: () => "",
      };
      const t = (key: string) => key;
      expect(getDisplayMessage(err, t as never)).toBe("fallback message");
    });

    it("ignores a non-function formatDisplayMessage property", () => {
      const err = {
        message: "plain message",
        formatDisplayMessage: "not-a-function",
      };
      const t = (key: string) => key;
      expect(getDisplayMessage(err, t as never)).toBe("plain message");
    });
  });

  describe("extractEntryErrorDetail", () => {
    it("preserves the venue code when the display is the generic key", () => {
      expect(extractEntryErrorDetail(new BitunixApiError("10002", "apiErrors.generic"))).toBe("API Error (10002)");
    });

    it("preserves the code behind an 'Unknown API Error' raw message", () => {
      expect(extractEntryErrorDetail(new BitunixApiError("10002", "apiErrors.generic", "Unknown API Error"))).toBe(
        "API Error (10002)",
      );
    });

    it("preserves the HTTP status behind the invalid-response key", () => {
      expect(extractEntryErrorDetail(new BitunixApiError(502, "apiErrors.invalidResponse"))).toBe("API Error (502)");
    });

    it("preserves the code when the display is empty or whitespace", () => {
      const empty = { name: "BitunixApiError", code: "10002", rawMessage: "", message: "" };
      expect(extractEntryErrorDetail(empty)).toBe("API Error (10002)");
      const whitespace = { name: "BitunixApiError", code: "10002", rawMessage: "   ", message: "   " };
      expect(extractEntryErrorDetail(whitespace)).toBe("API Error (10002)");
    });

    it("does not dress the -1 / 0 sentinels up as codes", () => {
      expect(extractEntryErrorDetail(new BitunixApiError(-1, "apiErrors.generic", "Unknown API Error"))).toBe(
        "Unknown API Error",
      );
      expect(extractEntryErrorDetail(new BitunixApiError("0", "apiErrors.generic", "Unknown API Error"))).toBe(
        "Unknown API Error",
      );
      expect(extractEntryErrorDetail(new BitunixApiError(0, "apiErrors.generic", "Unknown API Error"))).toBe(
        "Unknown API Error",
      );
    });

    it("ignores a non-string code on a generic display", () => {
      const err = { name: "BitunixApiError", code: null, rawMessage: "Unknown API Error", message: "apiErrors.generic" };
      expect(extractEntryErrorDetail(err)).toBe("Unknown API Error");
    });

    it("leaves a real venue message untouched", () => {
      expect(
        extractEntryErrorDetail(new BitunixApiError("10002", "apiErrors.generic", "Parameter error: amount too small")),
      ).toBe("Parameter error: amount too small");
    });
  });

  describe("mapApiErrorToLabel", () => {
    it("should map invalid api key error", () => {
      expect(mapApiErrorToLabel(new Error("Invalid API Key"))).toBe("settings.errors.invalidApiKey");
      expect(mapApiErrorToLabel({ message: "Incorrect Access Key" })).toBe("settings.errors.invalidApiKey");
    });

    it("should map ip not allowed error", () => {
      expect(mapApiErrorToLabel(new Error("IP not allowed"))).toBe("settings.errors.ipNotAllowed");
      expect(mapApiErrorToLabel("Your IP is not in whitelist")).toBe("settings.errors.ipNotAllowed");
    });

    it("should map common http errors", () => {
      expect(mapApiErrorToLabel("Error 429")).toBe("apiErrors.tooManyRequests");
      expect(mapApiErrorToLabel("401 Unauthorized")).toBe("apiErrors.unauthorized");
    });

    it("should return original message if no match", () => {
      expect(mapApiErrorToLabel("Unknown error")).toBe("Unknown error");
    });

    it("should map client-side signing refusals to the generic failure label", () => {
      // FEAT-0405 — SIGNING_* throws never left the device; the raw code is
      // not actionable, so toasts show the generic label instead.
      expect(mapApiErrorToLabel(new Error("SIGNING_VENUE_NOT_SUPPORTED"))).toBe("apiErrors.generic");
      expect(mapApiErrorToLabel("SIGNING_ROUTE_NOT_MIGRATED")).toBe("apiErrors.generic");
    });
  });
});
