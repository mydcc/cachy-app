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

import { migrateAccounts } from "../stores/settings/accounts";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { tradeService, BitunixApiError, OrderStatusUnknownError, TRADE_ERRORS } from "./tradeService";
import { omsService } from "./omsService";
import { accountState } from "../stores/account.svelte";
import { logger } from "./logger";
import { paperState } from "../stores/paperTrading.svelte";
import * as paperFeed from "./paperAccountFeed";
import { exchangeSignedFetch } from "../utils/exchange/browserSigning";
import { toastService } from "./toastService.svelte";
import { OrderRefusedError } from "./orderGate";
import { Decimal } from "decimal.js";
import type { NormalizedOrder } from "./types";

vi.mock("./omsService", () => ({
  omsService: {
    getPositions: vi.fn(),
    updatePosition: vi.fn(),
    addOptimisticOrder: vi.fn(),
    removeOrder: vi.fn(),
    getOrder: vi.fn(),
    updateOrder: vi.fn(),
  },
}));

vi.mock("../stores/settings.svelte", () => ({
  settingsState: {
    apiProvider: "bitunix",
    ...migrateAccounts({ apiKeys: {
      bitunix: { key: "test-key", secret: "test-secret" },
    } }),
    appAccessToken: "test-token",
    secretsReady: Promise.resolve(),
  },
}));

vi.mock("../stores/market.svelte", async () => {
  const { Decimal } = await import("decimal.js");
  return {
    marketState: {
      data: {
        BTCUSDT: { lastPrice: new Decimal(60000) },
        SOLUSDT: { lastPrice: new Decimal(150) },
      },
    },
  };
});

vi.mock("./logger", () => ({
  logger: {
    warn: vi.fn(),
    error: vi.fn(),
    log: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock("./toastService.svelte", () => ({
  toastService: {
    error: vi.fn(),
    success: vi.fn(),
    info: vi.fn(),
  },
}));

function jsonResponse(body: unknown, ok = true, status = 200): Response {
  const serialized = JSON.stringify(body);
  return {
    ok,
    status,
    json: async () => body,
    text: async () => serialized,
  } as unknown as Response;
}

// The Bitunix native close-all verifies flat afterwards through the same
// `/api/positions` read the positions panel uses. Pin it to an empty book
// so no test performs an exchange read.
vi.mock("../utils/exchange/browserSigning", () => ({
  exchangeSignedFetch: vi.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => ({ success: true, data: { positions: [] } }),
    text: async () => JSON.stringify({ success: true, data: { positions: [] } }),
  })),
  SIGNING_ERRORS: {},
}));

// FEAT-0011: every state-mutating call carries an order-gate pass as its
// fourth argument, and `signedRequest` refuses one that arrives without it.
// That the pass is genuine, single-use and bound to this account is covered
// in orderGate.test.ts; here it only has to be present.
const GATE_PASS = expect.anything();

describe("FEAT-0071: TradeService Native Endpoints & Safe Modify", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    accountState.hydratePositions([], "live");
  });

  describe("cancelAllOrders", () => {
    it("issues a single request with type=cancel-all and symbol", async () => {
      const signedRequestSpy = vi
        .spyOn(tradeService, "signedRequest")
        .mockResolvedValue({ successList: [], failureList: [] });

      await tradeService.cancelAllOrders("BTCUSDT");

      expect(signedRequestSpy).toHaveBeenCalledTimes(1);
      expect(signedRequestSpy).toHaveBeenCalledWith("/api/orders", {
        symbol: "BTCUSDT",
        type: "cancel-all",
      }, GATE_PASS, undefined, undefined);
    });

    it("issues a single request with type=cancel-all without symbol", async () => {
      const signedRequestSpy = vi
        .spyOn(tradeService, "signedRequest")
        .mockResolvedValue({ successList: [], failureList: [] });

      await tradeService.cancelAllOrders();

      expect(signedRequestSpy).toHaveBeenCalledTimes(1);
      expect(signedRequestSpy).toHaveBeenCalledWith("/api/orders", {
        symbol: undefined,
        type: "cancel-all",
      }, GATE_PASS, undefined, undefined);
    });
  });

  describe("closeAllPositions", () => {
    it("issues a single request with type=close-all-positions without client-side position loops", async () => {
      const signedRequestSpy = vi
        .spyOn(tradeService, "signedRequest")
        .mockResolvedValue({ success: true });

      await tradeService.closeAllPositions("BTCUSDT");

      expect(signedRequestSpy).toHaveBeenCalledTimes(1);
      expect(signedRequestSpy).toHaveBeenCalledWith("/api/orders", {
        type: "close-all-positions",
        symbol: "BTCUSDT",
      }, GATE_PASS, undefined, undefined);
      // Verify no OMS iteration occurred
      expect(omsService.getPositions).not.toHaveBeenCalled();
    });

    it("verifies flat after the native close and reports a position that survived it", async () => {
      const signedRequestSpy = vi
        .spyOn(tradeService, "signedRequest")
        .mockResolvedValue({ success: true });
      const ethPositionResponse = jsonResponse({
        success: true,
        data: {
          positions: [
            {
              symbol: "ETHUSDT",
              side: "LONG",
              size: "1",
              entryPrice: "3000",
              markPrice: "3100",
              leverage: "10",
              marginMode: "cross",
            },
          ],
        },
      });
      // Pre-close fresh read sees ETHUSDT; post-flatten verifyFlat still sees ETHUSDT.
      vi.mocked(exchangeSignedFetch)
        .mockResolvedValueOnce(ethPositionResponse)
        .mockResolvedValueOnce(ethPositionResponse);

      await expect(tradeService.closeAllPositions()).rejects.toThrow("trade.closeAllFailed");
      expect(signedRequestSpy).toHaveBeenCalledTimes(1);
      expect(signedRequestSpy).toHaveBeenCalledWith(
        "/api/orders",
        { type: "close-all-positions", symbol: "ETHUSDT" },
        GATE_PASS,
        undefined,
        undefined,
      );
      expect(vi.mocked(toastService.error)).toHaveBeenCalledTimes(1);
      expect(vi.mocked(toastService.error)).toHaveBeenCalledWith(
        expect.stringContaining("ETHUSDT"),
      );
      signedRequestSpy.mockRestore();
    });

    it("BUG-0970: surfaces the raw Bitunix venue error in the failure toast instead of only the scope", async () => {
      const signedRequestSpy = vi
        .spyOn(tradeService, "signedRequest")
        .mockRejectedValue(
          new BitunixApiError(10002, "apiErrors.generic", "Parameter Error"),
        );

      await expect(tradeService.closeAllPositions("BTCUSDT")).rejects.toThrow(
        "trade.closeAllFailed",
      );
      expect(vi.mocked(toastService.error)).toHaveBeenCalledTimes(1);
      expect(vi.mocked(toastService.error)).toHaveBeenCalledWith(
        expect.stringContaining("Parameter Error"),
      );
      signedRequestSpy.mockRestore();
    });

    it("BUG-0970: surfaces the OrderRefusedError reason in the account-wide shortfall toast", async () => {
      const ethPosition = {
        success: true,
        data: {
          positions: [
            {
              symbol: "ETHUSDT",
              side: "LONG",
              size: "1",
              entryPrice: "3000",
              markPrice: "3100",
              leverage: "10",
              marginMode: "cross",
            },
          ],
        },
      };
      vi.mocked(exchangeSignedFetch)
        .mockResolvedValueOnce(jsonResponse(ethPosition))
        .mockResolvedValueOnce(jsonResponse(ethPosition));

      const refused = new OrderRefusedError({
        field: "symbol",
        reason: "missing",
        messageKey: "orderGate.missing",
        values: { field: "symbol" },
      });
      const signedRequestSpy = vi
        .spyOn(tradeService, "signedRequest")
        .mockRejectedValue(refused);

      let thrown: unknown;
      try {
        await tradeService.closeAllPositions();
      } catch (err) {
        thrown = err;
      }
      expect(thrown).toBeInstanceOf(Error);
      expect((thrown as Error).message).toBe("trade.closeAllFailed");
      expect((thrown as Error).cause).toBe(refused);
      expect(vi.mocked(toastService.error)).toHaveBeenCalledTimes(1);
      const toastMsg = vi.mocked(toastService.error).mock.calls[0]?.[0] ?? "";
      expect(toastMsg).toContain("ETHUSDT");
      expect(toastMsg).toContain("missing");
      signedRequestSpy.mockRestore();
    });

    it("BUG-0970: translates trade.fetchFailed instead of leaking raw i18n key when pre-close read fails", async () => {
      vi.mocked(exchangeSignedFetch).mockResolvedValueOnce(
        jsonResponse({ success: false }),
      );

      await expect(tradeService.closeAllPositions()).rejects.toThrow(
        "trade.closeAllFailed",
      );
      expect(vi.mocked(toastService.error)).toHaveBeenCalledTimes(1);
      const toastMsg = vi.mocked(toastService.error).mock.calls[0]?.[0] ?? "";
      expect(toastMsg).toContain("Fetch failed");
      expect(toastMsg).not.toContain("trade.fetchFailed");
    });

    it("BUG-0970: translates OrderStatusUnknownError (orderEntry.errors.statusUnknown) instead of leaking raw key", async () => {
      const signedRequestSpy = vi
        .spyOn(tradeService, "signedRequest")
        .mockRejectedValue(new OrderStatusUnknownError());

      await expect(tradeService.closeAllPositions("BTCUSDT")).rejects.toThrow(
        "trade.closeAllFailed",
      );
      const toastMsg = vi.mocked(toastService.error).mock.calls[0]?.[0] ?? "";
      expect(toastMsg).not.toContain("orderEntry.errors.statusUnknown");
      expect(toastMsg).toContain("Order status unknown");
      signedRequestSpy.mockRestore();
    });

    it("BUG-0970: suppresses unresolved template placeholders for tradeErrors.positionNotFound to exact empty reason", async () => {
      const signedRequestSpy = vi
        .spyOn(tradeService, "signedRequest")
        .mockRejectedValue(new Error(TRADE_ERRORS.POSITION_NOT_FOUND));

      try {
        await expect(tradeService.closeAllPositions("BTCUSDT")).rejects.toThrow(
          "trade.closeAllFailed",
        );
        const toastMsg = vi.mocked(toastService.error).mock.calls[0]?.[0] ?? "";
        expect(toastMsg).toBe("Close-all failed for: BTCUSDT");
      } finally {
        signedRequestSpy.mockRestore();
      }
    });

    it("FEAT-0985: preserves non-placeholder braces in raw prose and strips sensitive string codes from close-all logs", async () => {
      const hex64 = "deadbeef0123456789abcdef01234567deadbeef0123456789abcdef01234567";
      const signedRequestSpy = vi
        .spyOn(tradeService, "signedRequest")
        .mockRejectedValueOnce(new Error('Venue returned {"code":10002} for {amount-usd}'))
        .mockRejectedValueOnce(new BitunixApiError("SIGNING_ERR_401", "apiErrors.generic", "Order rejected"))
        .mockRejectedValueOnce(new BitunixApiError(`signature_${hex64}`, "apiErrors.generic", "Order rejected"));

      vi.useFakeTimers();
      try {
        const p1 = expect(tradeService.closeAllPositions("BTCUSDT")).rejects.toThrow("trade.closeAllFailed");
        await vi.advanceTimersByTimeAsync(1300);
        await p1;
        expect(vi.mocked(toastService.error).mock.calls[0]?.[0] ?? "").toContain(
          'Venue returned {"code":10002} for {amount-usd}',
        );

        const p2 = expect(tradeService.closeAllPositions("BTCUSDT")).rejects.toThrow("trade.closeAllFailed");
        await vi.advanceTimersByTimeAsync(1300);
        await p2;
        const log2 = vi.mocked(logger.error).mock.calls[1] ?? [];
        expect(JSON.stringify(log2)).not.toContain("SIGNING_ERR_401");
        expect(log2[2]).not.toHaveProperty("code");

        const p3 = expect(tradeService.closeAllPositions("BTCUSDT")).rejects.toThrow("trade.closeAllFailed");
        await vi.advanceTimersByTimeAsync(1300);
        await p3;
        const log3 = vi.mocked(logger.error).mock.calls[2] ?? [];
        expect(JSON.stringify(log3)).not.toContain(hex64);
        expect(log3[2]).not.toHaveProperty("code");
      } finally {
        vi.useRealTimers();
        signedRequestSpy.mockRestore();
      }
    });

    it("BUG-0970: masks bare and embedded SIGNING_* codes in toast and never logs raw error object", async () => {
      const signingErr = new Error("Request refused: SIGNING_NO_KEY");
      const signedRequestSpy = vi
        .spyOn(tradeService, "signedRequest")
        .mockRejectedValue(signingErr);

      await expect(tradeService.closeAllPositions("BTCUSDT")).rejects.toThrow(
        "trade.closeAllFailed",
      );
      const toastMsg = vi.mocked(toastService.error).mock.calls[0]?.[0] ?? "";
      expect(toastMsg).not.toContain("SIGNING_NO_KEY");
      expect(toastMsg).toContain("An unknown API error occurred.");
      const logArgs = vi.mocked(logger.error).mock.calls[0] ?? [];
      expect(JSON.stringify(logArgs)).not.toContain("SIGNING_NO_KEY");
      signedRequestSpy.mockRestore();
    });

    it("BUG-0970: recovers cleanly when cause.formatDisplayMessage throws", async () => {
      const badDisplayErr = Object.assign(new Error("Venue busy"), {
        formatDisplayMessage: () => {
          throw new Error("formatter crash");
        },
      });
      const signedRequestSpy = vi
        .spyOn(tradeService, "signedRequest")
        .mockRejectedValue(badDisplayErr);

      await expect(tradeService.closeAllPositions("BTCUSDT")).rejects.toThrow(
        "trade.closeAllFailed",
      );
      const toastMsg = vi.mocked(toastService.error).mock.calls[0]?.[0] ?? "";
      expect(toastMsg).toContain("Venue busy");
      signedRequestSpy.mockRestore();
    });

    it("BUG-0970: surfaces the reason in the unverified toast when unverified with zero failed/leftover", async () => {
      vi.mocked(omsService.getPositions).mockReturnValue([
        {
          symbol: "BTCUSDT",
          side: "long",
          amount: new Decimal(1),
          lastUpdated: Date.now(),
        },
      ]);
      const signedRequestSpy = vi
        .spyOn(tradeService, "signedRequest")
        .mockResolvedValue({ success: true });
      vi.mocked(exchangeSignedFetch)
        .mockResolvedValueOnce(jsonResponse({ success: true, data: { positions: [] } }))
        .mockResolvedValueOnce(jsonResponse({ success: true, data: { positions: [] } }));

      let thrown: unknown;
      try {
        await tradeService.closeAllPositions();
      } catch (err) {
        thrown = err;
      }
      expect(thrown).toBeInstanceOf(Error);
      expect((thrown as Error).message).toBe("trade.closeAllFailed");
      expect((thrown as Error).cause).toEqual(
        expect.objectContaining({ message: "trade.closeAllCacheMismatch" }),
      );
      const toastMsg = vi.mocked(toastService.error).mock.calls[0]?.[0] ?? "";
      expect(toastMsg).toContain("could not be confirmed flat");
      expect(toastMsg).toContain("local cache still showed open exposure");
      vi.mocked(omsService.getPositions).mockReturnValue([]);
      signedRequestSpy.mockRestore();
    });

    it("BUG-0970 / FEAT-0985: enforces 140-char cap and whole-output masking for SIGNING_*, Bearer, and hex tokens in close-all toasts", async () => {
      const longMsg = "X".repeat(250);
      const hex = "deadbeef0123456789abcdef01234567";
      const signedRequestSpy = vi
        .spyOn(tradeService, "signedRequest")
        .mockRejectedValueOnce(new Error(longMsg))
        .mockRejectedValueOnce(new Error("Request refused: SIGNING_ERR_401 during sign"))
        .mockRejectedValueOnce(new Error("Auth failed Bearer secretToken123456 extra"))
        .mockRejectedValueOnce(new Error(`Signature ${hex} invalid`));

      try {
        await expect(tradeService.closeAllPositions("BTCUSDT")).rejects.toThrow("trade.closeAllFailed");
        const firstToast = vi.mocked(toastService.error).mock.calls[0]?.[0] ?? "";
        expect(firstToast).toContain(`${"X".repeat(139)}…`);
        expect(firstToast).not.toContain("X".repeat(140));

        for (const [idx, leaked] of [
          [1, "SIGNING_ERR_401"],
          [2, "secretToken123456"],
          [3, hex],
        ] as const) {
          await expect(tradeService.closeAllPositions("BTCUSDT")).rejects.toThrow("trade.closeAllFailed");
          const toast = vi.mocked(toastService.error).mock.calls[idx]?.[0] ?? "";
          expect(toast).not.toContain(leaked);
          expect(toast).not.toContain("Request refused:");
          expect(toast).not.toContain("Auth failed");
          expect(toast).not.toContain("Signature ");
          expect(toast).toMatch(/: An unknown API error occurred\.$/);
        }
      } finally {
        signedRequestSpy.mockRestore();
      }
    });

    it("FEAT-0985: treats undefined, null, 'undefined', and 'null' causes as empty and maps AbortError/TimeoutError", async () => {
      const abortErr = Object.assign(new Error("aborted"), { name: "AbortError" });
      const timeoutErr = Object.assign(new Error("timed out"), { name: "TimeoutError" });
      const signedRequestSpy = vi
        .spyOn(tradeService, "signedRequest")
        .mockRejectedValueOnce(undefined)
        .mockRejectedValueOnce(null)
        .mockRejectedValueOnce("undefined")
        .mockRejectedValueOnce("null")
        .mockRejectedValueOnce(abortErr)
        .mockRejectedValueOnce(timeoutErr);

      vi.useFakeTimers();
      try {
        for (let i = 0; i < 4; i++) {
          const p = expect(tradeService.closeAllPositions("BTCUSDT")).rejects.toThrow("trade.closeAllFailed");
          await vi.advanceTimersByTimeAsync(1300);
          await p;
          const toast = vi.mocked(toastService.error).mock.calls[i]?.[0] ?? "";
          expect(toast).toBe("Close-all failed for: BTCUSDT");
        }

        const abortRun = expect(tradeService.closeAllPositions("BTCUSDT")).rejects.toThrow("trade.closeAllFailed");
        await vi.advanceTimersByTimeAsync(1300);
        await abortRun;
        expect(vi.mocked(toastService.error).mock.calls[4]?.[0] ?? "").toContain(
          "Close-all cancelled before completion.",
        );

        const timeoutRun = expect(tradeService.closeAllPositions("BTCUSDT")).rejects.toThrow("trade.closeAllFailed");
        await vi.advanceTimersByTimeAsync(1300);
        await timeoutRun;
        expect(vi.mocked(toastService.error).mock.calls[5]?.[0] ?? "").toContain(
          "check your open orders and positions before retrying.",
        );
      } finally {
        vi.useRealTimers();
        signedRequestSpy.mockRestore();
      }
    });

    it("FEAT-0985: catchToEmpty swallows getter/formatter errors so close-all still reports failure cleanly", async () => {
      const throwingCause = {
        get rawMessage(): string {
          throw new Error("boom in rawMessage getter");
        },
        get message(): string {
          throw new Error("boom in message getter");
        },
      };
      const signedRequestSpy = vi
        .spyOn(tradeService, "signedRequest")
        .mockRejectedValueOnce(throwingCause);

      try {
        await expect(tradeService.closeAllPositions("BTCUSDT")).rejects.toThrow("trade.closeAllFailed");
        const toast = vi.mocked(toastService.error).mock.calls[0]?.[0] ?? "";
        expect(toast).toBe("Close-all failed for: BTCUSDT");
      } finally {
        signedRequestSpy.mockRestore();
      }
    });

    it("BUG-0970: coalesces accountState.requestSync to once after a multi-symbol flatten instead of N times mid-loop", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-12-17T12:10:00.000Z"));
      const syncSpy = vi.spyOn(accountState, "requestSync").mockImplementation(() => {});
      const signedRequestSpy = vi
        .spyOn(tradeService, "signedRequest")
        .mockResolvedValue({ success: true });
      vi.mocked(exchangeSignedFetch)
        .mockResolvedValueOnce(
          jsonResponse({
            success: true,
            data: {
              positions: [
                { symbol: "BTCUSDT", side: "LONG", size: "1", entryPrice: "60000", markPrice: "60000", leverage: "10", marginMode: "cross" },
                { symbol: "ETHUSDT", side: "SHORT", size: "2", entryPrice: "3000", markPrice: "3000", leverage: "10", marginMode: "cross" },
                { symbol: "SOLUSDT", side: "LONG", size: "10", entryPrice: "150", markPrice: "150", leverage: "10", marginMode: "cross" },
              ],
            },
          }),
        )
        .mockResolvedValue(jsonResponse({ success: true, data: { positions: [] } }));

      try {
        const run = tradeService.closeAllPositions();
        await vi.advanceTimersByTimeAsync(5_000);
        await run;

        expect(signedRequestSpy).toHaveBeenCalledTimes(3);
        expect(syncSpy).toHaveBeenCalledTimes(1);
      } finally {
        syncSpy.mockRestore();
        signedRequestSpy.mockRestore();
        vi.useRealTimers();
      }
    });

    describe("BUG-0970: Bitunix bulk-close dispatch pacing & paper mode", () => {
      afterEach(() => {
        vi.useRealTimers();
      });

      it("spaces multi-symbol and concurrent live Bitunix bulk closes by 1200ms from dispatch time", async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-12-17T12:00:00.000Z"));
        const dispatchTimes: Array<{ symbol: unknown; at: number }> = [];
        const signedRequestSpy = vi
          .spyOn(tradeService, "signedRequest")
          .mockImplementation(async (_endpoint, body) => {
            dispatchTimes.push({ symbol: body.symbol, at: Date.now() });
            return { success: true };
          });
        vi.mocked(exchangeSignedFetch)
          .mockResolvedValueOnce(
            jsonResponse({
              success: true,
              data: {
                positions: [
                  { symbol: "BTCUSDT", side: "LONG", size: "1", entryPrice: "60000", markPrice: "60000", leverage: "10", marginMode: "cross" },
                  { symbol: "ETHUSDT", side: "SHORT", size: "2", entryPrice: "3000", markPrice: "3000", leverage: "10", marginMode: "cross" },
                ],
              },
            }),
          )
          .mockResolvedValue(jsonResponse({ success: true, data: { positions: [] } }));

        // Start an account-wide close (2 symbols) and a concurrent symbol-scoped close on the same account.
        const run1 = tradeService.closeAllPositions();
        const run2 = tradeService.closeAllPositions("SOLUSDT");

        await vi.advanceTimersByTimeAsync(5_000);
        await Promise.all([run1, run2]);

        expect(dispatchTimes).toHaveLength(3);
        expect(dispatchTimes[1].at - dispatchTimes[0].at).toBeGreaterThanOrEqual(1_200);
        expect(dispatchTimes[2].at - dispatchTimes[1].at).toBeGreaterThanOrEqual(1_200);
        signedRequestSpy.mockRestore();
      });

      it("dispatches account-wide Bitunix closes immediately (0ms pacing) in paper mode", async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-12-17T12:05:00.000Z"));
        const paperEnabledSpy = vi.spyOn(paperState, "enabled", "get").mockReturnValue(true);
        let book = [
          { symbol: "BTCUSDT", side: "LONG", size: "1", entryPrice: "60000", markPrice: "60000", leverage: "10", marginMode: "cross" },
          { symbol: "ETHUSDT", side: "SHORT", size: "2", entryPrice: "3000", markPrice: "3000", leverage: "10", marginMode: "cross" },
        ];
        const feedSpy = vi
          .spyOn(paperFeed, "paperAccountFeed")
          .mockReturnValue({ positions: () => [...book] } as never);
        const dispatchTimes: number[] = [];
        const signedRequestSpy = vi
          .spyOn(tradeService, "signedRequest")
          .mockImplementation(async (_endpoint, body) => {
            dispatchTimes.push(Date.now());
            book = book.filter((p) => p.symbol !== body.symbol);
            return { success: true };
          });

        try {
          await tradeService.closeAllPositions();

          expect(dispatchTimes).toHaveLength(2);
          expect(dispatchTimes[1] - dispatchTimes[0]).toBe(0);
          expect(exchangeSignedFetch).not.toHaveBeenCalled();
        } finally {
          signedRequestSpy.mockRestore();
          feedSpy.mockRestore();
          paperEnabledSpy.mockRestore();
        }
      });

      it("FEAT-0988: mutating HTTP 200 non-JSON close-all throws OrderStatusUnknownError and invokes verifyFlat", async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-12-17T12:15:00.000Z"));
        const pathsCalled: string[] = [];
        const prevImpl = vi.mocked(exchangeSignedFetch).getMockImplementation();
        vi.mocked(exchangeSignedFetch).mockImplementation(async (args: unknown) => {
          const path = (args as { cachyPath?: string })?.cachyPath ?? "";
          pathsCalled.push(path);
          if (path.startsWith("/api/orders")) {
            return {
              ok: true,
              status: 200,
              text: async () => "<html>CDN OK</html>",
            } as unknown as Response;
          }
          return jsonResponse({ success: true, data: { positions: [] } });
        });

        try {
          let thrown: unknown;
          const pending = tradeService.closeAllPositions("BTCUSDT").catch((e) => {
            thrown = e;
          });
          await vi.advanceTimersByTimeAsync(1_500);
          await pending;

          expect(thrown).toBeInstanceOf(Error);
          expect((thrown as Error).message).toBe("trade.closeAllFailed");
          expect((thrown as Error).cause).toBeInstanceOf(OrderStatusUnknownError);
          expect(((thrown as Error).cause as OrderStatusUnknownError).cause).toBeInstanceOf(
            BitunixApiError,
          );
          expect(pathsCalled).toHaveLength(2);
          expect(pathsCalled[0]).toMatch(/^\/api\/orders/);
          expect(pathsCalled[1]).toBe("/api/positions");
          const toastMsg = vi.mocked(toastService.error).mock.calls[0]?.[0] ?? "";
          expect(toastMsg).toContain("Order status unknown");
          expect(toastMsg).not.toContain("Bitunix Error: 200");
        } finally {
          if (prevImpl) {
            vi.mocked(exchangeSignedFetch).mockImplementation(prevImpl);
          } else {
            vi.mocked(exchangeSignedFetch).mockReset();
          }
          vi.useRealTimers();
        }
      });
    });
  });

  describe("flashClosePosition", () => {
    it("targets positionId natively using flash-close-position", async () => {
      vi.mocked(omsService.getPositions).mockReturnValue([
        {
          symbol: "BTCUSDT",
          side: "long",
          amount: new Decimal(1.5),
          lastUpdated: Date.now(),
          positionId: "pos-123456",
          positionMode: "hedge",
        },
      ]);

      const signedRequestSpy = vi
        .spyOn(tradeService, "signedRequest")
        .mockImplementation(async (_endpoint, body) => {
          if (body.type === "cancel-all") return { successList: [], failureList: [] };
          if (body.type === "flash-close-position") return { positionId: "pos-123456" };
          return {};
        });

      const result = await tradeService.flashClosePosition("BTCUSDT", "long");

      expect(result.success).toBe(true);
      expect(signedRequestSpy).toHaveBeenCalledWith("/api/orders", {
        type: "flash-close-position",
        symbol: "BTCUSDT",
        positionId: "pos-123456",
      }, GATE_PASS, undefined, undefined);
    });
  });

  describe("getOrderDetail & modifyOrder (Safe Modify)", () => {
    it("getOrderDetail calls /api/orders with type=order-detail", async () => {
      const mockOrder = {
        id: "order-999",
        orderId: "order-999",
        symbol: "SOLUSDT",
        price: "150",
        amount: "5",
        status: "NEW",
      };

      const signedRequestSpy = vi
        .spyOn(tradeService, "signedRequest")
        .mockResolvedValue(mockOrder);

      const res = await tradeService.getOrderDetail("order-999");
      expect(res).toEqual(mockOrder);
      expect(signedRequestSpy).toHaveBeenCalledWith("/api/orders", {
        type: "order-detail",
        orderId: "order-999",
        clientId: undefined,
      }, undefined, expect.anything());
    });

    it("modifyOrder uses Safe Modify pattern: fetches live order first, merges parameters, and sends modify-order preserving order ID", async () => {
      const liveOrder = {
        id: "order-999",
        orderId: "order-999",
        clientId: "client-abc",
        symbol: "SOLUSDT",
        price: "150.0",
        amount: "5.0",
        type: "LIMIT",
        side: "BUY",
        status: "NEW",
        tpPrice: "160.0",
        tpStopType: "MARK_PRICE",
        tpOrderType: "LIMIT",
        slPrice: "140.0",
        slStopType: "MARK_PRICE",
        slOrderType: "MARKET",
      };

      const getOrderDetailSpy = vi
        .spyOn(tradeService, "getOrderDetail")
        .mockResolvedValue(liveOrder as unknown as NormalizedOrder);

      const signedRequestSpy = vi
        .spyOn(tradeService, "signedRequest")
        .mockResolvedValue({ orderId: "order-999", clientId: "client-abc" });

      // Modify only TP/SL — qty and price must be merged from live order
      const result = await tradeService.modifyOrder({
        orderId: "order-999",
        tpPrice: "165.0",
        slPrice: "142.0",
      });

      expect(getOrderDetailSpy).toHaveBeenCalledWith("order-999", undefined);
      expect(signedRequestSpy).toHaveBeenCalledWith("/api/orders", {
        type: "modify-order",
        orderId: "order-999",
        clientId: "client-abc",
        symbol: "SOLUSDT",
        qty: "5.0", // from live order
        price: "150.0", // from live order
        tpPrice: "165", // updated (formatApiNum strips trailing zero)
        tpStopType: "MARK_PRICE", // preserved
        tpOrderType: "LIMIT", // preserved
        slPrice: "142", // updated (formatApiNum strips trailing zero)
        slStopType: "MARK_PRICE", // preserved
        slOrderType: "MARKET", // preserved
      }, GATE_PASS, undefined, undefined);
      expect(result).toEqual({ orderId: "order-999", clientId: "client-abc" });
    });

    it("modifyOrder allows modifying price and quantity without losing order ID", async () => {
      const liveOrder = {
        id: "order-999",
        orderId: "order-999",
        clientId: "client-abc",
        symbol: "SOLUSDT",
        price: "150.0",
        amount: "5.0",
        status: "NEW",
      };

      vi.spyOn(tradeService, "getOrderDetail").mockResolvedValue(liveOrder as unknown as NormalizedOrder);

      const signedRequestSpy = vi
        .spyOn(tradeService, "signedRequest")
        .mockResolvedValue({ orderId: "order-999", clientId: "client-abc" });

      await tradeService.modifyOrder({
        orderId: "order-999",
        qty: new Decimal(10),
        price: new Decimal(148.5),
      });

      expect(signedRequestSpy).toHaveBeenCalledWith(
        "/api/orders",
        expect.objectContaining({
          type: "modify-order",
          orderId: "order-999",
          clientId: "client-abc",
          symbol: "SOLUSDT",
          qty: "10",
          price: "148.5",
        }),
        GATE_PASS,
        undefined,
        undefined
      );
    });
  });
});
