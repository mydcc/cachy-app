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

/*
 * CRITICAL TEST: Flash-Close Position Binding
 * 
 * Verifies that flash close operations are strictly bound to known OMS positions
 * and do not use unsafe fallback amounts that could cause overfills.
 */

import { describe, it, expect, beforeEach, vi, afterEach, type MockInstance } from 'vitest';
import { Decimal } from 'decimal.js';

// Mock services before importing tradeService
vi.mock('../services/omsService', () => ({
    omsService: {
        getPositions: vi.fn(() => []),
        updatePosition: vi.fn(),
        updateOrder: vi.fn(),
        addOptimisticOrder: vi.fn(),
        removeOrder: vi.fn(),
        getOrder: vi.fn(),
        getAllOrders: vi.fn(() => [])
    }
}));

vi.mock('../services/logger', () => ({
    logger: {
        log: vi.fn(),
        warn: vi.fn(),
        error: vi.fn()
    }
}));

vi.mock('../stores/settings.svelte', () => ({
    settingsState: {
        isPro: true,
        apiProvider: 'bitunix',
        capabilities: {
            tradeExecution: true,
            proLicense: true
        },
        accounts: [
      { id: "bitunix", name: "Bitunix", exchange: "bitunix", keys: {
                key: 'test-public-key',
                secret: 'test-secret-key'
            } },
      { id: "bitget", name: "Bitget", exchange: "bitget", keys: {
                key: '',
                secret: '',
                passphrase: ''
            } },
    ],
    activeAccountId: "bitunix"
    }
}));

vi.mock('../stores/market.svelte', () => ({
    marketState: {
        data: {
            'BTCUSDT': {
                lastPrice: new (require('decimal.js').Decimal)('50000')
            },
            'ETHUSDT': {
                lastPrice: new (require('decimal.js').Decimal)('3000')
            }
        },
        // Partial closes state the venue minimum (BUG-0509) — without
        // metadata the gate refuses them as unmeasurable rather than
        // approving.
        symbolMeta: {
            'BTCUSDT': {
                symbol: 'BTCUSDT',
                minTradeVolume: new (require('decimal.js').Decimal)('0.001')
            }
        }
    }
}));

vi.mock('../services/rmsService', () => ({
    rmsService: {
        validateTrade: vi.fn(() => ({ allowed: true, reason: 'OK' }))
    }
}));

vi.mock('../services/toastService.svelte', () => ({
    toastService: {
        error: vi.fn(),
        add: vi.fn()
    }
}));

import { tradeService } from '../services/tradeService';
import { omsService } from '../services/omsService';

describe('Flash Close Position Binding (CRITICAL)', () => {
    let signedRequestSpy: MockInstance<
        (endpoint: string, payload: Record<string, unknown>) => Promise<unknown>
    >;

    beforeEach(() => {
        // Mock global fetch to prevent "Failed to parse URL" errors and support fallback sync
        global.fetch = vi.fn().mockResolvedValue({
            ok: true,
            text: () => Promise.resolve(JSON.stringify({ code: 0, data: [] }))
        } as unknown as Response);

        // Mock OMS with known position
        vi.mocked(omsService.getPositions).mockReturnValue([
            {
                symbol: 'BTCUSDT',
                side: 'long',
                amount: new Decimal('12.345'),
                entryPrice: new Decimal('50000'),
                leverage: new Decimal('10'),
                liquidationPrice: new Decimal('45000'),
                unrealizedPnl: new Decimal('0'),
                marginMode: 'cross',
                positionId: 'pos-1',
                positionMode: 'hedge',
                lastUpdated: Date.now()
            }
        ]);

        // Spy on signedRequest to inspect API calls
        signedRequestSpy = vi.spyOn(tradeService, 'signedRequest').mockResolvedValue({
            code: 0,
            msg: 'success',
            data: {
                orderId: 'test-order-123',
                symbol: 'BTCUSDT',
                side: 'SELL',
                orderType: 'MARKET',
                price: '0',
                qty: '12.345',
                status: 'FILLED',
                createTime: Date.now()
            }
        });
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('should use native flash-close-position with positionId for flash close', async () => {
        await tradeService.flashClosePosition('BTCUSDT', 'long');

        // [HARDENING FIX] Now that we call cancelAllOrders first, we must find the CLOSE order
        const calls = signedRequestSpy.mock.calls;
        const callArgs = calls.find((c) => c[1] && c[1].type === 'flash-close-position');

        if (!callArgs) {
            throw new Error(`Flash close order not found in ${calls.length} calls: ${JSON.stringify(calls)}`);
        }

        const body = callArgs[1];

        expect(body.type).toBe('flash-close-position');
        expect(body.symbol).toBe('BTCUSDT');
        expect(body.positionId).toBe('pos-1');
    });

    it('should return failure object when position is unknown', async () => {
        // Mock OMS with no positions
        vi.mocked(omsService.getPositions).mockReturnValue([]);

        // Mock global fetch to avoid URL parsing error in Node environment and simulate empty API response
        global.fetch = vi.fn().mockResolvedValue({
            ok: true,
            text: () => Promise.resolve(JSON.stringify({ code: 0, data: [] }))
        } as unknown as Response);

        const result = await tradeService.flashClosePosition('ETHUSDT', 'long');

        // Should NOT throw, but return success: false
        expect(result).toBeDefined();
        expect(result.success).toBe(false);
        // We expect it to complain about position not found after fallback fails
        expect(result.error).toContain('tradeErrors.positionNotFound');
    });

    it('should use exact amount for closePosition with OMS data', async () => {
        await tradeService.closePosition({
            symbol: 'BTCUSDT',
            positionSide: 'long',
            forceFullClose: true
        });

        const callArgs = signedRequestSpy.mock.calls[0];
        const body = callArgs[1];

        expect(body.qty).toBe('12.345');
        expect(body.tradeSide).toBe('CLOSE');
        expect(body.reduceOnly).toBe(false);
    });

    it('should allow partial close with explicit amount', async () => {
        await tradeService.closePosition({
            symbol: 'BTCUSDT',
            positionSide: 'long',
            amount: new Decimal('5.0')
        });

        const callArgs = signedRequestSpy.mock.calls[0];
        const body = callArgs[1];

        expect(body.qty).toBe('5');
        expect(body.tradeSide).toBe('CLOSE');
        expect(body.reduceOnly).toBe(false);
    });

    it('should close a hedge position via tradeSide CLOSE without conflicting same-direction reduceOnly (BUG-0971)', async () => {
        await tradeService.closePosition({
            symbol: 'BTCUSDT',
            positionSide: 'long',
            forceFullClose: true
        });

        const callArgs = signedRequestSpy.mock.calls[0];
        const body = callArgs[1];

        // side matches the position being closed (BUY = long), not
        // inverted — see buildCloseOrderFields (BUG-0062/BUG-0063).
        expect(body.side).toBe('BUY');
        expect(body.tradeSide).toBe('CLOSE');
        expect(body.positionId).toBe('pos-1');
        // BUG-0971: Bitunix rejects same-direction reduceOnly=true with 30019.
        expect(body.reduceOnly).toBe(false);
    });

    it('should close a one-way position with the opposite side and reduceOnly (BUG-1001)', async () => {
        const [hedge] = vi.mocked(omsService.getPositions)();
        vi.mocked(omsService.getPositions).mockReturnValue([
            { ...hedge, positionMode: 'one_way' },
        ]);

        await tradeService.closePosition({
            symbol: 'BTCUSDT',
            positionSide: 'long',
            forceFullClose: true
        });

        const body = signedRequestSpy.mock.calls[0][1];

        // One-way ignores tradeSide: a same-side BUY bought onto the long live.
        expect(body.side).toBe('SELL');
        expect(body.tradeSide).toBe('CLOSE');
        expect(body.positionId).toBe('pos-1');
        expect(body.reduceOnly).toBe(true);
    });

    it('should close the position before cancelling resting orders (BUG-0586 close-then-cancel)', async () => {
        // Clear previous calls
        signedRequestSpy.mockClear();

        await tradeService.flashClosePosition('BTCUSDT', 'long');

        // We expect TWO calls.
        // Call 1: Market Close
        // Call 2: Cancel All (post-close cleanup of resting stops)

        const calls = signedRequestSpy.mock.calls;

        // Find Cancel Call
        const cancelCall = calls.find((call) =>
            call[0] === '/api/orders' &&
            call[1].type === 'cancel-all'
        );

        // Expect the Cancel All call to be present (post-close cleanup)
        expect(cancelCall).toBeDefined();

        // Ensure Close call is also present
        const closeCall = calls.find((call) => call[1] && call[1].type === 'flash-close-position');
        expect(closeCall).toBeDefined();

        // Ensure Close happens BEFORE Cancel (BUG-0586 product decision
        // 2026-10-05: a refusal lands while the position is still protected)
        const cancelIndex = calls.indexOf(cancelCall!);
        const closeIndex = calls.indexOf(closeCall!);
        expect(closeIndex).toBeLessThan(cancelIndex);
    });
});
