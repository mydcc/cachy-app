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


import { migrateAccounts } from "../stores/settings/accounts";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { tradeService, BitunixApiError } from "./tradeService";
import { omsService } from "./omsService";
import { Decimal } from "decimal.js";

vi.mock('$app/env', () => ({
  browser: true,
  dev: true
}));

// Mock settingsState
vi.mock("../stores/settings.svelte", () => ({
    settingsState: {
        apiProvider: "bitunix",
        ...migrateAccounts({ apiKeys: {
            bitunix: { key: "test-key-0123456789", secret: "test-secret-0123456789" }
        } })
    }
}));

// Mock Logger to reduce noise
vi.mock("./logger", () => ({
    logger: {
        log: vi.fn(),
        warn: vi.fn(),
        error: vi.fn()
    }
}));

// Mock toastService (flashClosePosition now calls toastService.error on failure)
vi.mock("./toastService.svelte", () => ({
    toastService: {
        error: vi.fn(),
        add: vi.fn()
    }
}));

// FEAT-0011: every state-mutating call carries an order-gate pass as its
// fourth argument, and `signedRequest` refuses one that arrives without it.
// That the pass is genuine, single-use and bound to this account is covered
// in orderGate.test.ts; here it only has to be present.
const GATE_PASS = expect.anything();

describe("TradeService Safety - Flash Close", () => {
    beforeEach(() => {
        // Reset OMS
        omsService.reset();
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("should retain optimistic order when network failure occurs (Two Generals Problem)", async () => {
        // 1. Setup Position
        const symbol = "BTCUSDT";
        const side = "long";
        const position = {
            symbol,
            side: "long" as const,
            amount: new Decimal("1.5"),
            entryPrice: new Decimal("50000"),
            unrealizedPnl: new Decimal("100"),
            leverage: new Decimal("10"),
            marginMode: "cross" as const,
            positionId: "pos-1",
            lastUpdated: Date.now()
        };
        omsService.updatePosition(position);

        // 2. Mock signedRequest to throw Network Error
        // This simulates a timeout where we don't know if the server got the request
        vi.spyOn(tradeService, "signedRequest").mockRejectedValue(new Error("Network Timeout"));

        // 3. Mock cancelAllOrders (Best Effort) to succeed so we reach the close logic
        // tradeService.cancelAllOrders calls signedRequest too, so we need to handle that.
        // We can mock cancelAllOrders directly to isolate the close logic.
        vi.spyOn(tradeService, "cancelAllOrders").mockResolvedValue(undefined);

        // 4. Execute Flash Close — now returns { success: false } instead of throwing
        const result = await tradeService.flashClosePosition(symbol, side);
        expect(result.success).toBe(false);
        expect(result.error).toBe("Network Timeout");

        // 5. Assertions
        const orders = omsService.getAllOrders();
        const optimisticOrder = orders.find(o => o.symbol === symbol && o._isOptimistic);

        expect(optimisticOrder).toBeDefined();
        expect(optimisticOrder?.amount.toString()).toBe("1.5");
        expect(optimisticOrder?._isUnconfirmed).toBe(true); // Should be marked unconfirmed
    });

    it("should remove optimistic order when terminal error occurs (e.g. 400 Bad Request)", async () => {
        // 1. Setup Position
        const symbol = "ETHUSDT";
        const side = "short";
        omsService.updatePosition({
            symbol,
            side,
            amount: new Decimal("10"),
            entryPrice: new Decimal("3000"),
            unrealizedPnl: new Decimal("0"),
            leverage: new Decimal("10"),
            marginMode: "cross",
            positionId: "pos-1",
            lastUpdated: Date.now()
        });

        // 2. Mock signedRequest to throw Terminal Error (BitunixApiError)
        // Simulate "Invalid Qty" or similar
        const apiError = new BitunixApiError(400, "Invalid Quantity");
        vi.spyOn(tradeService, "signedRequest").mockRejectedValue(apiError);
        vi.spyOn(tradeService, "cancelAllOrders").mockResolvedValue(undefined);

        // 3. Execute — now returns { success: false } instead of throwing
        const result = await tradeService.flashClosePosition(symbol, side);
        expect(result.success).toBe(false);

        // 4. Assertions
        const orders = omsService.getAllOrders();
        const optimisticOrder = orders.find(o => o.symbol === symbol && o._isOptimistic);

        // Should be removed because we KNOW it failed
        expect(optimisticOrder).toBeUndefined();
    });

    it("should proceed with flash close even if cancelAllOrders fails (Capital Preservation)", async () => {
        // 1. Setup Position
        const symbol = "BTCUSDT";
        const side = "long";
        const position = {
            symbol,
            side: "long" as const,
            amount: new Decimal("1.0"),
            entryPrice: new Decimal("50000"),
            unrealizedPnl: new Decimal("100"),
            leverage: new Decimal("10"),
            marginMode: "cross" as const,
            positionId: "pos-1",
            lastUpdated: Date.now()
        };
        omsService.updatePosition(position);

        // 2. Mock cancelAllOrders to fail
        vi.spyOn(tradeService, "cancelAllOrders").mockRejectedValue(new Error("API Error"));

        // 3. Mock signedRequest to succeed for the close order
        const requestSpy = vi.spyOn(tradeService, "signedRequest").mockResolvedValue({
            code: 0, msg: "success"
        });

        // 4. Execute — cancelAllOrders failure is caught internally, close proceeds
        const result = await tradeService.flashClosePosition(symbol, side);

        // 5. Assert close request WAS sent (capital preservation > clean state)
        expect(result.success).toBe(true);
        // Closing a long: side matches the position (BUY), not inverted —
        // see buildCloseOrderFields (BUG-0062/BUG-0063).
        expect(requestSpy).toHaveBeenCalledWith("/api/orders", expect.objectContaining({
            type: "flash-close-position",
            symbol: "BTCUSDT",
            positionId: "pos-1"
        }), GATE_PASS, undefined, undefined);
    });
});
