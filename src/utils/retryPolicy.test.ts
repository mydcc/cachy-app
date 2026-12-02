// @vitest-environment node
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

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { RetryPolicy, type RetryConfig, type RetryLogger } from './retryPolicy';

describe('RetryPolicy', () => {
    let mockLogger: RetryLogger;

    beforeEach(() => {
        vi.useFakeTimers();
        mockLogger = {
            warn: vi.fn(),
            error: vi.fn(),
        };
        // Mock Math.random to return a fixed value (0.5) so jitter factor is deterministic
        // 0.8 + 0.5 * 0.4 = 1.0 (no jitter effectively, or strictly controlled)
        vi.spyOn(Math, 'random').mockReturnValue(0.5);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    it('should execute function successfully on first attempt', async () => {
        const fn = vi.fn().mockResolvedValue('success');
        const config: RetryConfig = {
            maxAttempts: 3,
            initialDelayMs: 100,
            maxDelayMs: 1000,
            jitter: false,
            logger: mockLogger,
        };

        const result = await RetryPolicy.execute(fn, config);

        expect(result).toBe('success');
        expect(fn).toHaveBeenCalledTimes(1);
        expect(mockLogger.warn).not.toHaveBeenCalled();
        expect(mockLogger.error).not.toHaveBeenCalled();
    });

    it('should retry on failure and succeed', async () => {
        const fn = vi.fn()
            .mockRejectedValueOnce(new Error('fail 1'))
            .mockRejectedValueOnce(new Error('fail 2'))
            .mockResolvedValue('success');

        const config: RetryConfig = {
            maxAttempts: 3,
            initialDelayMs: 100,
            maxDelayMs: 1000,
            backoffFactor: 2,
            jitter: false,
            logger: mockLogger,
        };

        const promise = RetryPolicy.execute(fn, config);

        // First failure -> wait 100ms
        await vi.advanceTimersByTimeAsync(100);
        // Second failure -> wait 200ms
        await vi.advanceTimersByTimeAsync(200);

        const result = await promise;

        expect(result).toBe('success');
        expect(fn).toHaveBeenCalledTimes(3);
        expect(mockLogger.warn).toHaveBeenCalledTimes(2);
    });

    it('should fail after max attempts', async () => {
        const error = new Error('persistent failure');
        const fn = vi.fn().mockRejectedValue(error);

        const config: RetryConfig = {
            maxAttempts: 3,
            initialDelayMs: 100,
            maxDelayMs: 1000,
            jitter: false,
            logger: mockLogger,
        };

        const promise = RetryPolicy.execute(fn, config);

        // Setup the expectation BEFORE advancing timers to avoid unhandled rejection warnings
        const expectPromise = expect(promise).rejects.toThrow('persistent failure');

        // Attempt 1 fails -> wait 100
        await vi.advanceTimersByTimeAsync(100);
        // Attempt 2 fails -> wait 200
        await vi.advanceTimersByTimeAsync(200);
        // Attempt 3 fails -> throws

        await expectPromise;
        expect(fn).toHaveBeenCalledTimes(3);

        if (import.meta.env.DEV) {
            expect(mockLogger.error).toHaveBeenCalledWith(
                expect.stringContaining("failed after 3 attempts"),
                error
            );
        }
    });

    it('should respect backoff factor', async () => {
        const fn = vi.fn().mockRejectedValue(new Error('fail'));
        const config: RetryConfig = {
            maxAttempts: 4,
            initialDelayMs: 100,
            maxDelayMs: 10000,
            backoffFactor: 3,
            jitter: false,
            logger: mockLogger,
        };

        RetryPolicy.execute(fn, config).catch(() => {});

        // Attempt 1 fails. Logs retry in 100ms.
        await vi.advanceTimersByTimeAsync(100);

        // Attempt 2 fails. Logs retry in 300ms.
        await vi.advanceTimersByTimeAsync(300);

        // Attempt 3 fails. Logs retry in 900ms.
        await vi.advanceTimersByTimeAsync(900);

        expect(fn).toHaveBeenCalledTimes(4);

        expect(mockLogger.warn).toHaveBeenNthCalledWith(1, expect.stringContaining("Retrying in 100ms"), expect.any(Error));
        expect(mockLogger.warn).toHaveBeenNthCalledWith(2, expect.stringContaining("Retrying in 300ms"), expect.any(Error));
        expect(mockLogger.warn).toHaveBeenNthCalledWith(3, expect.stringContaining("Retrying in 900ms"), expect.any(Error));
    });

    it('should cap delay at maxDelayMs', async () => {
        const fn = vi.fn().mockRejectedValue(new Error('fail'));
        const config: RetryConfig = {
            maxAttempts: 5,
            initialDelayMs: 100,
            maxDelayMs: 250,
            backoffFactor: 2,
            jitter: false,
            logger: mockLogger,
        };

        RetryPolicy.execute(fn, config).catch(() => {});

        // 1. delay 100 -> wait 100
        await vi.advanceTimersByTimeAsync(100);

        // 2. delay 200 -> wait 200
        await vi.advanceTimersByTimeAsync(200);

        // 3. delay 400 -> capped at 250 -> wait 250
        await vi.advanceTimersByTimeAsync(250);

        // 4. delay 800 -> capped at 250 -> wait 250
        await vi.advanceTimersByTimeAsync(250);

        expect(fn).toHaveBeenCalledTimes(5);
        expect(mockLogger.warn).toHaveBeenLastCalledWith(expect.stringContaining("Retrying in 250ms"), expect.any(Error));
    });

    it('should apply jitter', async () => {
        const fn = vi.fn().mockRejectedValue(new Error('fail'));
        const config: RetryConfig = {
            maxAttempts: 2,
            initialDelayMs: 100,
            maxDelayMs: 1000,
            jitter: true,
            logger: mockLogger,
        };

        // Mock random to 0 -> jitter factor = 0.8
        vi.spyOn(Math, 'random').mockReturnValue(0);

        RetryPolicy.execute(fn, config).catch(() => {});

        // Expected delay: 100 * 0.8 = 80ms
        await vi.advanceTimersByTimeAsync(80);

        expect(fn).toHaveBeenCalledTimes(2);
        expect(mockLogger.warn).toHaveBeenCalledWith(expect.stringContaining("Retrying in 80ms"), expect.any(Error));
    });

    it('should stop retrying if shouldRetry returns false', async () => {
        const fn = vi.fn().mockRejectedValue(new Error('fatal error'));
        const shouldRetry = vi.fn().mockReturnValue(false);
        const config: RetryConfig = {
            maxAttempts: 5,
            initialDelayMs: 100,
            maxDelayMs: 1000,
            shouldRetry,
            logger: mockLogger,
        };

        await expect(RetryPolicy.execute(fn, config)).rejects.toThrow('fatal error');

        expect(fn).toHaveBeenCalledTimes(1);
        expect(shouldRetry).toHaveBeenCalledWith(expect.any(Error));
        expect(mockLogger.warn).not.toHaveBeenCalled();
    });

    it('works without a logger configured', async () => {
        const fn = vi.fn()
            .mockRejectedValueOnce(new Error('transient'))
            .mockResolvedValue('ok');

        const promise = RetryPolicy.execute(fn, {
            maxAttempts: 2,
            initialDelayMs: 50,
            maxDelayMs: 500,
            jitter: false,
        });

        await vi.advanceTimersByTimeAsync(50);
        await expect(promise).resolves.toBe('ok');
        expect(fn).toHaveBeenCalledTimes(2);
    });

    it('rejects cleanly on exhausted attempts without a logger configured', async () => {
        const fn = vi.fn().mockRejectedValue(new Error('always fails'));

        const promise = RetryPolicy.execute(fn, {
            maxAttempts: 2,
            initialDelayMs: 50,
            maxDelayMs: 500,
            jitter: false,
        });
        const assertion = expect(promise).rejects.toThrow('always fails');

        await vi.advanceTimersByTimeAsync(50);
        await assertion;
        expect(fn).toHaveBeenCalledTimes(2);
    });
});
