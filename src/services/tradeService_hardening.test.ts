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


import { describe, it, expect, vi, beforeEach } from 'vitest';
import { tradeService } from './tradeService';
import { omsService } from './omsService';
import { Decimal } from 'decimal.js';

// Mock dependencies
vi.mock('./omsService', () => ({
  omsService: {
    getPositions: vi.fn(),
    updatePosition: vi.fn(),
    addOptimisticOrder: vi.fn(),
    removeOrder: vi.fn(),
    getOrder: vi.fn(),
    updateOrder: vi.fn(),
  }
}));

vi.mock('../stores/settings.svelte', () => ({
  settingsState: {
    apiProvider: 'bitunix',
    accounts: [
      { id: "bitunix", name: "Bitunix", exchange: "bitunix", keys: { key: 'test-key-0123456789', secret: 'test-secret-0123456789' } },
    ],
    activeAccountId: "bitunix",
    appAccessToken: 'test-token',
    secretsReady: Promise.resolve(),
  }
}));

vi.mock('./logger', () => ({
  logger: {
    warn: vi.fn(),
    error: vi.fn(),
    log: vi.fn(),
  }
}));

describe('TradeService Hardening', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    global.fetch = vi.fn();
  });

  it('closePosition should refresh stale positions before closing', async () => {
    const symbol = 'BTCUSDT';
    const side = 'long';

    // Stale position (older than 200ms)
    const stalePos = {
      symbol,
      side,
      amount: new Decimal(10),
      positionId: 'pos-1',
      positionMode: 'hedge',
      lastUpdated: Date.now() - 1000, // 1s old
    };

    vi.mocked(omsService.getPositions).mockReturnValue([stalePos]);

    // Mock the sync fetch response
    vi.mocked(global.fetch).mockResolvedValueOnce({
      ok: true,
      text: () => Promise.resolve(JSON.stringify({
        data: [{
          symbol,
          positionSide: 'LONG',
          positionAmount: '10', // Confirming same amount for test simplicity
          positionId: 'pos-1',
          positionMode: 'HEDGE',
          updateTime: Date.now()
        }]
      }))
    });

    // Mock the order execution fetch response
    vi.mocked(global.fetch).mockResolvedValueOnce({
      ok: true,
      text: () => Promise.resolve(JSON.stringify({ code: 0, msg: 'success' }))
    });

    // Call closePosition (full close)
    await tradeService.closePosition({ symbol, positionSide: side, forceFullClose: true });

    // Expect fetch to have been called for sync first
    expect(global.fetch).toHaveBeenNthCalledWith(1, "/api/sync/positions-pending", expect.anything());
    // Then for order — FEAT-0405 A5b carries the action in `?action=`.
    expect(global.fetch).toHaveBeenNthCalledWith(2, "/api/orders?action=place-order", expect.anything());
  });

  it('closePosition should NOT refresh fresh positions', async () => {
    const symbol = 'BTCUSDT';
    const side = 'long';

    // Fresh position
    const freshPos = {
      symbol,
      side,
      amount: new Decimal(10),
      positionId: 'pos-1',
      positionMode: 'hedge',
      lastUpdated: Date.now() - 50, // 50ms old
    };

    vi.mocked(omsService.getPositions).mockReturnValue([freshPos]);

    // Mock only order execution
    vi.mocked(global.fetch).mockResolvedValueOnce({
      ok: true,
      text: () => Promise.resolve(JSON.stringify({ code: 0, msg: 'success' }))
    });

    await tradeService.closePosition({ symbol, positionSide: side, forceFullClose: true });

    // Should skip sync
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(global.fetch).toHaveBeenCalledWith("/api/orders?action=place-order", expect.anything());
  });
});
