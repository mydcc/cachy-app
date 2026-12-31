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
  isGenericVenueErrorText,
  containsSensitiveErrorToken,
  sanitizeErrorCode,
  sanitizeErrorText,
  formatVenueActionError,
  type Translate,
} from "./errorUtils";
import { BitunixApiError } from "../services/tradeService";
import { PaperExchangeError } from "../services/paperExchange";
import { OrderRefusedError } from "../services/orderGate";

describe("errorUtils", () => {
  describe("getBitunixErrorKey", () => {
    it.each([
      ["10009", /order operation/i, /Order-Vorgang/],
      ["10010", /nonce/i, /Nonce/],
      ["10011", /clock/i, /Uhr/],
    ])("has its own German and English text for %s (BUG-1088)", async (code, english, german) => {
      const en = (await import("../locales/locales/en.json")).default;
      const de = (await import("../locales/locales/de.json")).default;
      const text = (locale: typeof en | typeof de) =>
        getBitunixErrorKey(code)
          .split(".")
          .reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], locale);

      expect(text(en)).toMatch(english);
      expect(text(de)).toMatch(german);
    });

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
        'orderGate.stopLossMismatch:{"actual":"50,000"}',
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

  describe("secret masking on direct display (BUG-1092)", () => {
    const echoed = new BitunixApiError(10002, "apiErrors.generic", `bad signature ${"a1".repeat(32)}`);

    it("replaces an echoed secret with the generic label", () => {
      expect(getDisplayMessage(echoed)).toBe("apiErrors.generic");
      expect(getDisplayMessage(echoed, ((key: string) => `translated ${key}`) as never)).toBe(
        "translated apiErrors.generic",
      );
    });

    it("keeps the generic key when the translator throws", () => {
      const broken = (() => {
        throw new Error("broken");
      }) as never;
      expect(getDisplayMessage(echoed, broken)).toBe("apiErrors.generic");
    });

    it("masks what mapApiErrorToLabel passes through", () => {
      expect(mapApiErrorToLabel(echoed)).toBe("apiErrors.generic");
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

    it("masks sensitive tokens in display text and code-fallback outputs to exact apiErrors.generic", () => {
      const hex = "deadbeef0123456789abcdef01234567";
      expect(extractEntryErrorDetail(new Error("Refused: SIGNING_ERR_401 while signing"))).toBe(
        "apiErrors.generic",
      );
      expect(extractEntryErrorDetail(new Error("Upstream Bearer secret.jwt.token failed"))).toBe(
        "apiErrors.generic",
      );
      expect(extractEntryErrorDetail(new Error(`Signature mismatch ${hex} rejected`))).toBe(
        "apiErrors.generic",
      );
      expect(extractEntryErrorDetail(new BitunixApiError("SIGNING_ERR_401", "apiErrors.generic"))).toBe(
        "apiErrors.generic",
      );
      expect(extractEntryErrorDetail(new BitunixApiError("Bearer secret_tok", "apiErrors.invalidResponse"))).toBe(
        "apiErrors.generic",
      );
      expect(extractEntryErrorDetail(new BitunixApiError(hex, "apiErrors.generic", "Unknown API Error"))).toBe(
        "apiErrors.generic",
      );
    });
  });

  describe("isGenericVenueErrorText", () => {
    it("matches empty, whitespace, generic keys, and Unknown API Error", () => {
      expect(isGenericVenueErrorText("")).toBe(true);
      expect(isGenericVenueErrorText("   \t\n ")).toBe(true);
      expect(isGenericVenueErrorText("apiErrors.generic")).toBe(true);
      expect(isGenericVenueErrorText(" apiErrors.invalidResponse ")).toBe(true);
      expect(isGenericVenueErrorText("Unknown API Error")).toBe(true);
    });

    it("rejects actionable venue prose and non-generic keys", () => {
      expect(isGenericVenueErrorText("Insufficient margin")).toBe(false);
      expect(isGenericVenueErrorText("bitunixErrors.10002")).toBe(false);
      expect(isGenericVenueErrorText("API Error (10002)")).toBe(false);
    });
  });

  describe("containsSensitiveErrorToken", () => {
    it("detects SIGNING_* (incl. prefixed/lowercase), Bearer (space/colon), prefixed/suffixed >=32-char hex, bare JWTs, base64 secrets, and key-value secret echoes", () => {
      const hex64 = "deadbeef0123456789abcdef01234567deadbeef0123456789abcdef01234567";
      const jwt = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";
      const base64Sig = "47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=";

      expect(containsSensitiveErrorToken("SIGNING_LOCKED")).toBe(true);
      expect(containsSensitiveErrorToken("Error: SIGNING_ERR_401 during submit")).toBe(true);
      expect(containsSensitiveErrorToken("xSIGNING_ERR_401")).toBe(true);
      expect(containsSensitiveErrorToken("signing_no_key")).toBe(true);
      expect(containsSensitiveErrorToken("Authorization failed: Bearer abc.def.ghi")).toBe(true);
      expect(containsSensitiveErrorToken("bearer token123")).toBe(true);
      expect(containsSensitiveErrorToken("Authorization Bearer:secretToken999")).toBe(true);
      expect(containsSensitiveErrorToken("deadbeef0123456789abcdef01234567")).toBe(true);
      expect(containsSensitiveErrorToken("prefix 0123456789ABCDEF0123456789abcdef99 suffix")).toBe(true);
      expect(containsSensitiveErrorToken(`signature_${hex64}`)).toBe(true);
      expect(containsSensitiveErrorToken(`x${hex64}`)).toBe(true);
      expect(containsSensitiveErrorToken(`${hex64}z`)).toBe(true);
      expect(containsSensitiveErrorToken(`Upstream rejected ${jwt}`)).toBe(true);
      expect(containsSensitiveErrorToken(`HMAC mismatch ${base64Sig}`)).toBe(true);
      expect(containsSensitiveErrorToken("Upstream failed apiKey=my_key_123")).toBe(true);
      expect(containsSensitiveErrorToken("Invalid password=supersecret")).toBe(true);
      expect(containsSensitiveErrorToken("Auth error passphrase: my-pass")).toBe(true);
      expect(containsSensitiveErrorToken("secret_key=abc123")).toBe(true);
    });

    it("does not flag ordinary venue prose, error codes, URLs, repeated ASCII, or 19-digit order ids", () => {
      expect(containsSensitiveErrorToken("Order 2017253123456789012 rejected: Parameter error")).toBe(false);
      expect(containsSensitiveErrorToken("Invalid API Key")).toBe(false);
      expect(containsSensitiveErrorToken("deadbeef0123456789abcdef0123456")).toBe(false); // 31 hex chars
      expect(containsSensitiveErrorToken("API Error (10002)")).toBe(false);
      expect(containsSensitiveErrorToken("X".repeat(250))).toBe(false);
      expect(containsSensitiveErrorToken("https://api.bitunix.com/api/v1/futures/trade/place_order")).toBe(false);
    });
  });

  describe("sanitizeErrorCode", () => {
    it("preserves finite numbers and safe strings, truncates overlong strings, and omits sensitive or empty codes", () => {
      expect(sanitizeErrorCode(10002)).toBe(10002);
      expect(sanitizeErrorCode(Number.NaN)).toBeUndefined();
      expect(sanitizeErrorCode(Number.POSITIVE_INFINITY)).toBeUndefined();
      expect(sanitizeErrorCode("  10002  ")).toBe("10002");
      expect(sanitizeErrorCode("   ")).toBeUndefined();
      expect(sanitizeErrorCode(null)).toBeUndefined();
      expect(sanitizeErrorCode("Z".repeat(100))).toBe(`${"Z".repeat(63)}…`);
      expect(sanitizeErrorCode("SIGNING_ERR_401")).toBeUndefined();
      expect(sanitizeErrorCode("Bearer:secret_tok")).toBeUndefined();
      expect(sanitizeErrorCode("signature_deadbeef0123456789abcdef01234567")).toBeUndefined();
    });
  });

  describe("sanitizeErrorText", () => {
    it("collapses whitespace and truncates at maxLength with trailing ellipsis", () => {
      expect(sanitizeErrorText("  Line 1\n\tLine   2  ")).toBe("Line 1 Line 2");
      const long = "X".repeat(250);
      const cappedDefault = sanitizeErrorText(long);
      expect(cappedDefault).toBe(`${"X".repeat(199)}…`);
      expect(cappedDefault.length).toBe(200);

      const capped140 = sanitizeErrorText(long, 140);
      expect(capped140).toBe(`${"X".repeat(139)}…`);
      expect(capped140.length).toBe(140);

      expect(sanitizeErrorText(long, null)).toBe(long);
      expect(sanitizeErrorText("abc", 1)).toBe("…");
      expect(sanitizeErrorText("abc", 0)).toBe("");
    });
  });

  describe("formatVenueActionError", () => {
    const dict: Record<string, string> = {
      "apiErrors.generic": "An unknown API error occurred.",
      "apiErrors.invalidResponse": "Invalid response from API.",
      "errors.modifyFailed": "Failed to modify order.",
      "trade.closeAllAborted": "Close-all cancelled before completion.",
      "orderEntry.errors.statusUnknown":
        "Order status unknown: the request timed out before a reply arrived. The order may or may not have reached the exchange — check your open orders and positions before retrying.",
      "trade.fetchFailed": "Fetch failed",
      "tradeErrors.positionNotFound": "Position {symbol} ({side}) not found",
    };
    const t: Translate = (key) => dict[key] ?? key;

    it("handles empty inputs, null/undefined, and emptySentinelStrings with fallbackKey", () => {
      expect(formatVenueActionError(undefined, { t, fallbackKey: null })).toBe("");
      expect(formatVenueActionError(null, { t, fallbackKey: null })).toBe("");
      expect(formatVenueActionError("   ", { t, fallbackKey: null })).toBe("");
      expect(
        formatVenueActionError("undefined", {
          t,
          fallbackKey: null,
          emptySentinelStrings: ["undefined", "null"],
        }),
      ).toBe("");
      expect(
        formatVenueActionError("null", {
          t,
          fallbackKey: null,
          emptySentinelStrings: ["undefined", "null"],
        }),
      ).toBe("");
      expect(
        formatVenueActionError(null, { t, fallbackKey: "errors.modifyFailed" }),
      ).toBe("Failed to modify order.");
    });

    it("maps named errors via mapErrorName without truncating translated guidance or hitting Object.prototype", () => {
      const abortErr = Object.assign(new Error("aborted"), { name: "AbortError" });
      const timeoutErr = Object.assign(new Error("timed out"), { name: "TimeoutError" });
      const crossRealmAbort = { name: "AbortError", message: "aborted" };
      const protoErr = Object.assign(new Error("Real prose"), { name: "toString" });
      const opts = {
        t,
        maxLength: 140,
        mapErrorName: {
          AbortError: "trade.closeAllAborted" as const,
          TimeoutError: "orderEntry.errors.statusUnknown" as const,
        },
      };

      expect(formatVenueActionError(abortErr, opts)).toBe(dict["trade.closeAllAborted"]);
      expect(formatVenueActionError(crossRealmAbort, opts)).toBe(dict["trade.closeAllAborted"]);
      // Full statusUnknown guidance (>140 chars) is not truncated by raw maxLength
      expect(formatVenueActionError(timeoutErr, opts)).toBe(
        dict["orderEntry.errors.statusUnknown"],
      );
      expect(formatVenueActionError(protoErr, opts)).toBe("Real prose");
    });

    it("supports translateDottedKeys including missing, throwing, and placeholder-suppressed translations", () => {
      const throwingT: Translate = (key) => {
        if (key === ("broken.i18n.key" as never)) {
          throw new Error("ICU parse failure");
        }
        return dict[key] ?? key;
      };

      expect(
        formatVenueActionError(new Error("trade.fetchFailed"), {
          t: throwingT,
          translateDottedKeys: true,
        }),
      ).toBe("Fetch failed");
      expect(
        formatVenueActionError(new Error("unknown.missing.key"), {
          t: throwingT,
          translateDottedKeys: true,
        }),
      ).toBe(dict["apiErrors.generic"]);
      expect(
        formatVenueActionError(new Error("broken.i18n.key"), {
          t: throwingT,
          translateDottedKeys: true,
        }),
      ).toBe(dict["apiErrors.generic"]);
      // Under catchToEmpty (Close-All contract), a throwing dotted-key translator
      // yields "" rather than appending a generic reason suffix.
      expect(
        formatVenueActionError(new Error("broken.i18n.key"), {
          t: throwingT,
          translateDottedKeys: true,
          catchToEmpty: true,
        }),
      ).toBe("");
    });

    it("distinguishes suppressPlaceholders all vs translated, keeps non-identifier braces intact, and stays linear on pathological input", () => {
      expect(
        formatVenueActionError(new Error("tradeErrors.positionNotFound"), {
          t,
          translateDottedKeys: true,
          suppressPlaceholders: true,
          placeholderFallback: "empty",
        }),
      ).toBe("");
      expect(
        formatVenueActionError(new Error("Raw error for {symbol}"), {
          t,
          translateDottedKeys: true,
          suppressPlaceholders: true,
          placeholderFallback: "empty",
        }),
      ).toBe("");
      // Non-identifier braces (JSON snippets, hyphenated tokens, spaced braces) are not template placeholders.
      for (const rawBraceProse of [
        'Venue payload {"code":10002}',
        "Invalid {amount-usd} value",
        "Check { amount } field",
      ]) {
        expect(
          formatVenueActionError(new Error(rawBraceProse), {
            t,
            translateDottedKeys: true,
            suppressPlaceholders: true,
            placeholderFallback: "empty",
          }),
        ).toBe(rawBraceProse);
      }
      // Linear-time guard against pathological unclosed `{` input
      const manyBraces = "{".repeat(50_000);
      expect(
        formatVenueActionError(new Error(manyBraces), {
          t,
          maxLength: 140,
          suppressPlaceholders: true,
          placeholderFallback: "empty",
        }),
      ).toBe(`${"{".repeat(139)}…`);
      expect(
        formatVenueActionError("tradeErrors.positionNotFound", {
          t,
          translateDottedKeys: true,
          suppressPlaceholders: "translated",
          placeholderFallback: "generic",
        }),
      ).toBe(dict["apiErrors.generic"]);
      expect(
        formatVenueActionError("Bitunix Error: invalid {slPrice} precision", {
          t,
          maxLength: null,
          translateDottedKeys: true,
          suppressPlaceholders: "translated",
          placeholderFallback: "generic",
        }),
      ).toBe("Bitunix Error: invalid {slPrice} precision");
    });

    it("handles useCodeFallback, translateGenericKeys, and fallbackKey for chart/modal policy", () => {
      const chartOpts = {
        t,
        maxLength: 200,
        useCodeFallback: true,
        translateGenericKeys: ["apiErrors.generic", "apiErrors.invalidResponse"] as const,
        fallbackKey: "errors.modifyFailed" as const,
      };

      expect(formatVenueActionError(new BitunixApiError("10002", "apiErrors.generic"), chartOpts)).toBe(
        "API Error (10002)",
      );
      expect(formatVenueActionError(new BitunixApiError(502, "apiErrors.invalidResponse"), chartOpts)).toBe(
        "API Error (502)",
      );
      // Empty / whitespace display on a BitunixApiError still falls back to code before fallbackKey
      expect(
        formatVenueActionError(
          { name: "BitunixApiError", code: "10002", rawMessage: "", message: "" },
          chartOpts,
        ),
      ).toBe("API Error (10002)");
      expect(
        formatVenueActionError(
          { name: "BitunixApiError", code: "10002", rawMessage: "   ", message: "   " },
          chartOpts,
        ),
      ).toBe("API Error (10002)");
      expect(formatVenueActionError(new BitunixApiError(-1, "apiErrors.generic"), chartOpts)).toBe(
        dict["apiErrors.generic"],
      );
      expect(formatVenueActionError(new BitunixApiError(-1, "apiErrors.invalidResponse"), chartOpts)).toBe(
        dict["apiErrors.invalidResponse"],
      );
      expect(formatVenueActionError(new BitunixApiError(-1, "Unknown API Error"), chartOpts)).toBe(
        dict["errors.modifyFailed"],
      );
      expect(
        formatVenueActionError(new BitunixApiError("10002", "apiErrors.generic", "X".repeat(250)), chartOpts),
      ).toBe(`${"X".repeat(199)}…`);
    });

    it("enforces whole-output sensitive masking on every branch with zero raw residual text, including a leaky generic label", () => {
      const hex = "deadbeef0123456789abcdef01234567";
      const generic = dict["apiErrors.generic"];

      // Raw display branch
      for (const raw of [
        "Prefix SIGNING_ERR_401 suffix",
        "Prefix xSIGNING_ERR_401 suffix",
        "Upstream Bearer secret.jwt.token rejected",
        "Upstream Bearer:secret.jwt.token rejected",
        `Hash signature_${hex} invalid`,
      ]) {
        expect(formatVenueActionError(new Error(raw), { t })).toBe(generic);
      }

      // Code-fallback branch (even when display is "Unknown API Error")
      for (const badCode of ["SIGNING_ERR_401", "Bearer:tok123", `sig_${hex}`]) {
        expect(
          formatVenueActionError(new BitunixApiError(badCode, "apiErrors.generic", "Unknown API Error"), {
            t,
            useCodeFallback: true,
            fallbackKey: "errors.modifyFailed",
          }),
        ).toBe(generic);
      }

      // Translator output branches (mapErrorName, translateDottedKeys, translateGenericKeys, fallbackKey)
      const leakyT: Translate = (key) =>
        key === "apiErrors.generic" ? generic : `Leaked Bearer secretToken123 for ${key}`;

      expect(
        formatVenueActionError(Object.assign(new Error("x"), { name: "AbortError" }), {
          t: leakyT,
          mapErrorName: { AbortError: "trade.closeAllAborted" },
        }),
      ).toBe(generic);
      expect(
        formatVenueActionError("trade.fetchFailed", {
          t: leakyT,
          translateDottedKeys: true,
        }),
      ).toBe(generic);
      expect(
        formatVenueActionError(new BitunixApiError(-1, "apiErrors.invalidResponse"), {
          t: leakyT,
          useCodeFallback: true,
          translateGenericKeys: ["apiErrors.invalidResponse"],
        }),
      ).toBe(generic);
      expect(
        formatVenueActionError("", {
          t: leakyT,
          fallbackKey: "errors.modifyFailed",
        }),
      ).toBe(generic);

      // Even if apiErrors.generic itself somehow returns a sensitive token, genericLabel returns ""
      const leakyGenericT: Translate = () => "Corrupted SIGNING_KEY_LEAK";
      expect(formatVenueActionError(new Error("SIGNING_ERR_401"), { t: leakyGenericT })).toBe("");
    });

    it("never lets a throwing translator escape any branch, and catches hostile getters only under catchToEmpty", () => {
      const alwaysThrowT: Translate = () => {
        throw new Error("translator crashed");
      };
      // Throwing translator is safely handled across all branches even with catchToEmpty: false
      expect(
        formatVenueActionError(new Error("SIGNING_ERR_401"), {
          t: alwaysThrowT,
          catchToEmpty: false,
        }),
      ).toBe("");
      expect(
        formatVenueActionError(Object.assign(new Error("aborted"), { name: "AbortError" }), {
          t: alwaysThrowT,
          mapErrorName: { AbortError: "trade.closeAllAborted" },
          catchToEmpty: false,
        }),
      ).toBe("");
      expect(
        formatVenueActionError(new BitunixApiError(-1, "apiErrors.invalidResponse"), {
          t: alwaysThrowT,
          useCodeFallback: true,
          translateGenericKeys: ["apiErrors.invalidResponse"],
          fallbackKey: "errors.modifyFailed",
          catchToEmpty: false,
        }),
      ).toBe("");
      expect(
        formatVenueActionError(null, {
          t: alwaysThrowT,
          fallbackKey: "errors.modifyFailed",
          catchToEmpty: false,
        }),
      ).toBe("");
      expect(
        formatVenueActionError("trade.fetchFailed", {
          t: alwaysThrowT,
          translateDottedKeys: true,
          catchToEmpty: false,
        }),
      ).toBe("");

      // Hostile property getters are only swallowed when catchToEmpty is enabled
      const hostileGetter = {
        get rawMessage(): string {
          throw new Error("getter exploded");
        },
        get message(): string {
          throw new Error("getter exploded");
        },
      };
      expect(
        formatVenueActionError(hostileGetter, {
          t,
          catchToEmpty: true,
        }),
      ).toBe("");
      expect(() =>
        formatVenueActionError(hostileGetter, {
          t,
          catchToEmpty: false,
        }),
      ).toThrow("getter exploded");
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
