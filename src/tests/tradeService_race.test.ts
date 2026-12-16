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


import { describe, it, expect, vi, beforeEach } from 'vitest';
import { tradeService } from '../services/tradeService';
import { omsService } from '../services/omsService';
import { Decimal } from 'decimal.js';

// Mocks
vi.mock('../services/omsService', () => ({
    omsService: {
        getPositions: vi.fn(),
        addOptimisticOrder: vi.fn(),
        removeOrder: vi.fn(),
        updateOrder: vi.fn(),
        updatePosition: vi.fn(),
        getOrder: vi.fn(), // Added mock
    }
}));

vi.mock('../stores/settings.svelte', () => ({
    settingsState: {
        apiProvider: 'bitunix',
        accounts: [
      // Keys long enough to pass the client-side shape check: since
      // FEAT-0405 A5 the browser validates before signing, and short keys
      // are refused before any fetch happens.
      { id: "bitunix", name: "Bitunix", exchange: "bitunix", keys: { key: 'test-key-1234', secret: 'test-secret-1234' } },
    ],
    activeAccountId: "bitunix"
    }
}));

vi.mock('../services/logger', () => ({
    // Must cover every method the code under test calls. `debug` was missing,
    // so flashClosePosition threw "logger.debug is not a function" inside its
    // try block. That TypeError is not a BitunixApiError, so the rollback logic
    // correctly classified it as indeterminate and kept the optimistic order —
    // and the test blamed the rollback rather than its own mock.
    logger: {
        log: vi.fn(),
        debug: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
    }
}));

vi.mock('../services/toastService.svelte', () => ({
    toastService: {
        error: vi.fn(),
        add: vi.fn()
    }
}));

describe('TradeService Race Conditions', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        global.fetch = vi.fn();
    });

    it('should handle optimistic order persistence on network failure (Two Generals Problem)', async () => {
        // Setup Position
        const position = {
            symbol: 'BTCUSDT',
            side: 'long',
            amount: new Decimal(1),
            entryPrice: new Decimal(50000),
            unrealizedPnl: new Decimal(100),
            leverage: new Decimal(10),
            marginMode: 'cross',
            positionId: 'pos-1',
            // Fresh timestamp: ensurePositionFreshness refreshes anything older
            // than 200ms and aborts the whole operation if that refresh fails
            // ("do NOT trust stale data for critical ops"). Without this the
            // rejected fetch below was consumed by the freshness check, so the
            // optimistic order under test was never created.
            lastUpdated: Date.now(),
        };
        vi.mocked(omsService.getPositions).mockReturnValue([position]);

        // Mock Fetch Failure (Network Error)
        vi.mocked(global.fetch).mockRejectedValue(new Error('Network Error'));

        // Spy on optimistic add
        const addOptimisticSpy = vi.spyOn(omsService, 'addOptimisticOrder');
        const removeOrderSpy = vi.spyOn(omsService, 'removeOrder');

        // Execute — now returns { success: false } instead of throwing
        const result = await tradeService.flashClosePosition('BTCUSDT', 'long');
        expect(result.success).toBe(false);
        expect(result.error).toBe('Network Error');

        // Assertions
        expect(addOptimisticSpy).toHaveBeenCalled();
        const callArgs = addOptimisticSpy.mock.calls[0][0];
        expect(callArgs._isOptimistic).toBe(true);

        // Crucial: In "Two Generals", we must NOT remove the order if we don't know the result
        expect(removeOrderSpy).not.toHaveBeenCalled();
    });

    it('should remove optimistic order on definitive API failure (400 Bad Request)', async () => {
        // Setup Position
        const position = {
            symbol: 'BTCUSDT',
            side: 'long',
            amount: new Decimal(1),
            entryPrice: new Decimal(50000),
            unrealizedPnl: new Decimal(100),
            leverage: new Decimal(10),
            marginMode: 'cross',
            positionId: 'pos-1',
            // Fresh timestamp: ensurePositionFreshness refreshes anything older
            // than 200ms and aborts the whole operation if that refresh fails
            // ("do NOT trust stale data for critical ops"). Without this the
            // rejected fetch below was consumed by the freshness check, so the
            // optimistic order under test was never created.
            lastUpdated: Date.now(),
        };
        vi.mocked(omsService.getPositions).mockReturnValue([position]);

        // Mock Fetch Success but API Error Response (400)
        // Ensure text() is mocked as TradeService uses it
        vi.mocked(global.fetch).mockResolvedValue({
            ok: false,
            // A real Response always carries status, and the code classifies an
            // error as definitive (safe to remove the optimistic order) by
            // checking status 400/401/403. Without it the failure looked
            // indeterminate, so the order was deliberately kept.
            status: 400,
            text: async () => JSON.stringify({ code: '400', msg: 'Bad Request' }),
            json: async () => ({ code: '400', msg: 'Bad Request' }),
        });

        const removeOrderSpy = vi.spyOn(omsService, 'removeOrder');

        // Execute — now returns { success: false } instead of throwing
        const result = await tradeService.flashClosePosition('BTCUSDT', 'long');
        expect(result.success).toBe(false);

        // Assertions
        expect(removeOrderSpy).toHaveBeenCalled();
    });

    it('should remove optimistic order on Rate Limit (429)', async () => {
        // Setup Position
        const position = {
            symbol: 'BTCUSDT',
            side: 'long',
            amount: new Decimal(1),
            entryPrice: new Decimal(50000),
            unrealizedPnl: new Decimal(100),
            leverage: new Decimal(10),
            marginMode: 'cross',
            positionId: 'pos-1',
            // Fresh timestamp: ensurePositionFreshness refreshes anything older
            // than 200ms and aborts the whole operation if that refresh fails
            // ("do NOT trust stale data for critical ops"). Without this the
            // rejected fetch below was consumed by the freshness check, so the
            // optimistic order under test was never created.
            lastUpdated: Date.now(),
        };
        vi.mocked(omsService.getPositions).mockReturnValue([position]);

        // Mock Rate Limit
        vi.mocked(global.fetch).mockResolvedValue({
            ok: false,
            status: 429,
            text: async () => "Too Many Requests",
            json: async () => ({}),
        });

        // We assume the service throws an error with "429" in message based on fetch implementation
        // But TradeService.signedRequest checks "response.ok".
        // If !response.ok, it might throw BitunixApiError or generic Error.
        // Let's verify how signedRequest handles it.
        // It does: if (!response.ok ... ) throw new BitunixApiError(data.code || -1, ...);
        // If data.code is missing (likely in 429 text response), it might be -1.

        // Wait, tradeService.ts:
        // const text = await response.text();
        // const data = safeJsonParse(text);
        // if (!response.ok ...) throw new BitunixApiError(data.code || -1, ...);

        // So for this test to work with the *current* implementation,
        // we need to ensure the error thrown triggers the catch block in flashClosePosition.

        const removeOrderSpy = vi.spyOn(omsService, 'removeOrder');

        // Execute — now returns { success: false } instead of throwing
        const result = await tradeService.flashClosePosition('BTCUSDT', 'long');
        expect(result.success).toBe(false);

        // With current code, 429 is NOT in the list, so it might FAIL this test (expecting call, but got none)
        // This confirms we need to add 429 handling.
        expect(removeOrderSpy).toHaveBeenCalled();
    });
});
