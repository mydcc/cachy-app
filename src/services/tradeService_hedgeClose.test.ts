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
import { describe, it, expect, vi, beforeEach } from "vitest";
import { tradeService } from "./tradeService";
import { omsService } from "./omsService";
import { orderGate, registerRiskLimitCheck, type OrderIntent } from "./orderGate";
import { accountState } from "../stores/account.svelte";
import { Decimal } from "decimal.js";

// Regression (BUG-0062/BUG-0063): closing a position 500'd with "must not
// be null" for every account, HEDGE or ONE_WAY alike. Root cause: Bitunix's
// place_order docs (docs/bitunix-api/07_trade.md:32/583) list `tradeSide` as
// unconditionally `Required: true`, and `positionId` as required whenever
// `tradeSide = CLOSE` — neither is scoped to HEDGE mode, despite the
// description text ("nur im Hedge-Modus erforderlich") suggesting otherwise.
// BUG-0062 trusted that text and only sent tradeSide/positionId when
// positionMode === "hedge", so ONE_WAY accounts (confirmed live, BUG-0063)
// kept 500ing exactly as before. The fix sends tradeSide="CLOSE" and
// positionId unconditionally. BUG-1001: one-way ignores tradeSide, so a
// same-side close bought onto the position live; one-way now inverts the side
// with reduceOnly=true, hedge keeps the documented same-side shape with
// reduceOnly=false, and an unknown mode is refused.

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
    ...migrateAccounts({ apiKeys: { bitunix: { key: "test-key-0123456789", secret: "test-secret-0123456789" } } }),
    appAccessToken: "test-token",
    secretsReady: Promise.resolve(),
  },
}));

vi.mock("../stores/market.svelte", async () => {
  const { Decimal } = await import("decimal.js");
  return {
    marketState: {
      data: { XRPUSDT: { lastPrice: new Decimal(1.05) } },
      symbolMeta: {
        BTCUSDT: { symbol: "BTCUSDT", minTradeVolume: new Decimal("0.1") },
      },
    },
  };
});

vi.mock("./logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), log: vi.fn(), debug: vi.fn() },
}));

describe("TradeService close-order fields (BUG-0062/BUG-0063)", () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    fetchSpy = vi.spyOn(global, "fetch").mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({ code: "0", data: { orderId: "1" } }),
      json: async () => ({ code: "0", data: { orderId: "1" } }),
    } as Response);
  });

  function lastBody(): Record<string, unknown> {
    const calls = fetchSpy.mock.calls;
    const call = calls[calls.length - 1];
    return JSON.parse(call[1]?.body as string);
  }

  /*
   * BUG-0586 (close-then-cancel): a flash close emits two fetches — the
   * close first, the stop cleanup after — so `lastBody()` would read the
   * `cancel-all`, not the close. Select the close by its type instead of
   * by position; `closePosition` tests keep `lastBody()` because they emit
   * exactly one fetch.
   */
  function closeBody(): Record<string, unknown> {
    const bodies = fetchSpy.mock.calls.map((call) => JSON.parse(call[1]?.body as string));
    const close = bodies.find((b) => b.type === "flash-close-position");
    expect(close).toBeDefined();
    return close;
  }

  describe("closePosition", () => {
    it("sends tradeSide=CLOSE and positionId, with side matching the position (not inverted), in HEDGE mode", async () => {
      vi.mocked(omsService.getPositions).mockReturnValue([
        {
          symbol: "XRPUSDT",
          side: "long",
          amount: new Decimal(9.1),
          lastUpdated: Date.now(),
          positionId: "662491704776252252",
          positionMode: "hedge",
        },
      ]);

      await tradeService.closePosition({
        symbol: "XRPUSDT",
        positionSide: "long",
        forceFullClose: true,
      });

      const body = lastBody();
      expect(body.side).toBe("BUY");
      expect(body.tradeSide).toBe("CLOSE");
      expect(body.positionId).toBe("662491704776252252");
      expect(body.reduceOnly).toBe(false);
    });

    it("inverts the side and sends reduceOnly=true with tradeSide=CLOSE and positionId in ONE_WAY mode (BUG-1001)", async () => {
      vi.mocked(omsService.getPositions).mockReturnValue([
        {
          symbol: "XRPUSDT",
          side: "long",
          amount: new Decimal(9.1),
          lastUpdated: Date.now(),
          positionId: "662491704776252252",
          positionMode: "one_way",
        },
      ]);

      await tradeService.closePosition({
        symbol: "XRPUSDT",
        positionSide: "long",
        forceFullClose: true,
      });

      const body = lastBody();
      expect(body.side).toBe("SELL");
      expect(body.tradeSide).toBe("CLOSE");
      expect(body.positionId).toBe("662491704776252252");
      expect(body.reduceOnly).toBe(true);
      // The Cachy request names the mode so the route can check the pair;
      // the venue body never carries it (orders_place_order_hedge.test.ts).
      expect(body.positionMode).toBe("ONE_WAY");
    });

    it("refuses before sending when the position mode is unknown (BUG-1001)", async () => {
      vi.mocked(omsService.getPositions).mockReturnValue([
        {
          symbol: "XRPUSDT",
          side: "long",
          amount: new Decimal(9.1),
          lastUpdated: Date.now(),
          positionId: "662491704776252252",
        },
      ]);

      await expect(
        tradeService.closePosition({
          symbol: "XRPUSDT",
          positionSide: "long",
          forceFullClose: true,
        }),
      ).rejects.toMatchObject({
        name: "OrderRefusedError",
        refusal: { messageKey: "tradeErrors.positionModeUnknown" },
      });
      // The one recovery read of the account may go out; no order may.
      const orderCalls = fetchSpy.mock.calls.filter((c) => String(c[0]).includes("/api/orders"));
      expect(orderCalls).toHaveLength(0);
    });

    it("refuses live Bitunix closePosition when positionId is missing (BUG-0971)", async () => {
      vi.mocked(omsService.getPositions).mockReturnValue([
        {
          symbol: "XRPUSDT",
          side: "long",
          amount: new Decimal(9.1),
          lastUpdated: Date.now(),
          positionMode: "hedge",
        },
      ]);

      await expect(
        tradeService.closePosition({
          symbol: "XRPUSDT",
          positionSide: "long",
          forceFullClose: true,
        }),
      ).rejects.toMatchObject({
        name: "OrderRefusedError",
        refusal: { field: "positionId", reason: "missing" },
      });
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it("uses SELL (not BUY) to close a short position", async () => {
      vi.mocked(omsService.getPositions).mockReturnValue([
        {
          symbol: "XRPUSDT",
          side: "short",
          amount: new Decimal(9.1),
          lastUpdated: Date.now(),
          positionId: "999",
          positionMode: "hedge",
        },
      ]);

      await tradeService.closePosition({
        symbol: "XRPUSDT",
        positionSide: "short",
        forceFullClose: true,
      });

      const body = lastBody();
      expect(body.side).toBe("SELL");
      expect(body.tradeSide).toBe("CLOSE");
      expect(body.reduceOnly).toBe(false);
    });
  });

  describe("flashClosePosition", () => {
    it("sends native flash-close-position and positionId in HEDGE mode", async () => {
      vi.mocked(omsService.getPositions).mockReturnValue([
        {
          symbol: "XRPUSDT",
          side: "long",
          amount: new Decimal(9.1),
          lastUpdated: Date.now(),
          positionId: "662491704776252252",
          positionMode: "hedge",
        },
      ]);

      await tradeService.flashClosePosition("XRPUSDT", "long");

      const body = closeBody();
      expect(body.type).toBe("flash-close-position");
      expect(body.symbol).toBe("XRPUSDT");
      expect(body.positionId).toBe("662491704776252252");
    });

    it("sends native flash-close-position and positionId in ONE_WAY mode too", async () => {
      vi.mocked(omsService.getPositions).mockReturnValue([
        {
          symbol: "XRPUSDT",
          side: "long",
          amount: new Decimal(9.1),
          lastUpdated: Date.now(),
          positionId: "662491704776252252",
          positionMode: "one_way",
        },
      ]);

      await tradeService.flashClosePosition("XRPUSDT", "long");

      const body = closeBody();
      expect(body.type).toBe("flash-close-position");
      expect(body.symbol).toBe("XRPUSDT");
      expect(body.positionId).toBe("662491704776252252");
    });
  });

  describe("closePosition carries the venue minimum (BUG-0509)", () => {
    function btcLong() {
      return {
        symbol: "BTCUSDT",
        side: "long" as const,
        amount: new Decimal(1),
        entryPrice: new Decimal(50000),
        markPrice: new Decimal(50000),
        unrealizedPnl: new Decimal(0),
        leverage: new Decimal(10),
        marginMode: "isolated" as const,
        positionId: "pos-1",
        positionMode: "hedge" as const,
        lastUpdated: Date.now(),
      };
    }

    it("puts minTradeVolume on the reduce intent when metadata is loaded", async () => {
      vi.mocked(omsService.getPositions).mockReturnValue([btcLong()]);
      const seen: { current: OrderIntent | null } = { current: null };
      registerRiskLimitCheck((intent) => {
        seen.current = intent;
        return null;
      });
      try {
        await tradeService.closePosition({
          symbol: "BTCUSDT",
          positionSide: "long",
          amount: new Decimal("0.5"),
        });
      } finally {
        registerRiskLimitCheck(null);
      }
      expect(seen.current?.displayed.minTradeVolume?.toString()).toBe("0.1");
      const body = lastBody();
      expect(body.side).toBe("BUY");
      expect(body.tradeSide).toBe("CLOSE");
      expect(body.reduceOnly).toBe(false);
    });

    it("refuses a partial close whose minimum never loaded", async () => {
      // Fail closed per BUG-0501 (decision #3553): the gate refuses the
      // unmeasurable partial instead of approving it.
      vi.mocked(omsService.getPositions).mockReturnValue([
        { ...btcLong(), symbol: "ETHUSDT" },
      ]);
      await expect(
        tradeService.closePosition({
          symbol: "ETHUSDT",
          positionSide: "long",
          amount: new Decimal("0.5"),
        }),
      ).rejects.toMatchObject({
        refusal: { field: "minTradeVolume", reason: "missing" },
      });
    });
  });
  // BUG-1005: importing tradeService registers the gate's actual-mode source;
  // a close's claimed mode is checked against the position and account state.
  describe("gate reconciles the claimed position mode (BUG-1005)", () => {
    function hedgeClaim(): OrderIntent {
      return {
        kind: "reduce",
        endpoint: "/api/orders",
        payload: {
          type: "place-order",
          symbol: "BTCUSDT",
          side: "BUY",
          orderType: "MARKET",
          qty: "0.5",
          reduceOnly: false,
          tradeSide: "CLOSE",
          positionId: "p1",
          positionMode: "HEDGE",
        },
        displayed: {
          provider: "bitunix",
          accountFingerprint: "abcd…wxyz",
          accountId: "bitunix-first",
          symbol: "BTCUSDT",
          side: "BUY",
          positionAmount: new Decimal("0.5"),
          fullClose: true,
          positionId: "p1",
        },
      };
    }

    function holding(positionMode: string | undefined) {
      vi.mocked(omsService.getPositions).mockReturnValue([
        { positionId: "p1", symbol: "BTCUSDT", side: "long", positionMode } as never,
      ]);
    }

    beforeEach(() => accountState.setPositionMode(undefined));

    it("refuses a HEDGE claim when the position is one-way", () => {
      holding("ONE_WAY");

      expect(orderGate.verify(hedgeClaim()).refusal).toMatchObject({
        field: "positionMode",
        reason: "mismatch",
        values: { expected: "ONE_WAY", actual: "HEDGE" },
      });
    });

    it("refuses a HEDGE claim when only the account mode says one-way", () => {
      holding(undefined);
      accountState.setPositionMode("ONE_WAY");

      expect(orderGate.verify(hedgeClaim()).refusal).toMatchObject({
        field: "positionMode",
        reason: "mismatch",
      });
    });

    it("refuses when position and account modes disagree", () => {
      holding("HEDGE");
      accountState.setPositionMode("ONE_WAY");

      expect(orderGate.verify(hedgeClaim()).refusal).toMatchObject({
        field: "positionMode",
        reason: "missing",
      });
    });

    it("refuses when neither mode is known", () => {
      holding(undefined);

      expect(orderGate.verify(hedgeClaim()).refusal).toMatchObject({
        field: "positionMode",
        reason: "missing",
      });
    });

    it("approves a HEDGE claim on a hedge position", () => {
      holding("HEDGE");

      expect(orderGate.verify(hedgeClaim()).refusal).toBeNull();
    });
  });
});
