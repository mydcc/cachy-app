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

import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { logger } from './logger';
import { setLoggerConfigProvider } from './loggerConfig';
import { toastService } from './toastService.svelte';
import * as appEnvironment from '$app/env';

// Mock dependencies
vi.mock('./toastService.svelte', () => ({
    toastService: {
        error: vi.fn(),
        add: vi.fn()
    }
}));

// Mock browser check
vi.mock('$app/env', () => ({
    browser: true
}));

describe('LoggerService', () => {
    let consoleErrorSpy: MockInstance<typeof console.error>;
    let consoleWarnSpy: MockInstance<typeof console.warn>;
    let consoleLogSpy: MockInstance<typeof console.log>;

    beforeEach(() => {
        vi.clearAllMocks();
        consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

        // The settings store normally installs this reader; supply the same
        // category map here so the tests exercise settings-driven filtering.
        setLoggerConfigProvider(() => ({
            debugMode: false,
            logSettings: { ui: true, network: false, general: true },
        }));

        // Reset browser mock default
        // @ts-expect-error -- overriding a module export to exercise the browser code path
        appEnvironment.browser = true;
    });

    afterEach(() => {
        // The provider is module-global; reset it so the map installed above
        // cannot leak into other test files sharing this module graph.
        setLoggerConfigProvider(() => undefined);
        vi.restoreAllMocks();
    });

    it('should log error to console when category enabled', () => {
        logger.error('general', 'Test error');
        expect(consoleErrorSpy).toHaveBeenCalledWith('[GENERAL]', 'Test error', '');
    });

    it('should pass the message as a data arg so %-sequences are never interpreted', () => {
        // CodeQL js/tainted-format-string: the message must not become part of
        // the format string, otherwise '%s' would swallow the error argument.
        logger.error('general', 'user says %s', 'the-error');
        expect(consoleErrorSpy).toHaveBeenCalledWith('[GENERAL]', 'user says %s', 'the-error');
    });

    it('should keep log message out of the format string so %-sequences are not interpreted', () => {
        // CodeQL js/tainted-format-string: message must be a data arg, not part
        // of the first console argument, otherwise '%s' swallows `data`.
        logger.log('general', 'user says %s', 'the-data');
        expect(consoleLogSpy).toHaveBeenCalledWith(
            '%c%s %s',
            expect.any(String),
            '[GENERAL]',
            'user says %s',
            'the-data'
        );
    });

    it('should keep log message out of the format string when data is omitted', () => {
        logger.log('general', 'user says %s');
        expect(consoleLogSpy).toHaveBeenCalledWith(
            '%c%s %s',
            expect.any(String),
            '[GENERAL]',
            'user says %s'
        );
    });

    it('should keep warn message out of the format string so %-sequences are not interpreted', () => {
        // CodeQL js/tainted-format-string: same rule as log/error.
        logger.warn('general', 'user says %s', 'the-data');
        expect(consoleWarnSpy).toHaveBeenCalledWith('[GENERAL]', 'user says %s', 'the-data');
    });

    it('should support legacy boolean force parameter', () => {
        // network is disabled in mock settings, forcing it should log
        logger.error('network', 'Should log forced', undefined, true);
        expect(consoleErrorSpy).toHaveBeenCalled();
    });

    it('should NOT log when category disabled and not forced', () => {
        logger.error('network', 'Should not log', undefined, false);
        expect(consoleErrorSpy).not.toHaveBeenCalled();
    });

    it('should toast when explicitly requested via options object', () => {
        logger.error('general', 'Toast me', undefined, { toast: true });

        expect(consoleErrorSpy).toHaveBeenCalled();
        expect(toastService.error).toHaveBeenCalledWith('Toast me');
    });

    it('should auto-toast for UI category when forced (critical UI errors)', () => {
        // Legacy behavior: force=true on UI category -> toast
        logger.error('ui', 'UI Critical', undefined, true);
        expect(toastService.error).toHaveBeenCalledWith('UI Critical');
    });

    it('should NOT auto-toast for UI category when NOT forced', () => {
        logger.error('ui', 'UI Info', undefined, false);
        expect(toastService.error).not.toHaveBeenCalled();
    });

    it('should handle options object with force: true', () => {
        // network is disabled, but forced via options
        logger.error('network', 'Forced via options', undefined, { force: true });
        expect(consoleErrorSpy).toHaveBeenCalled();
    });

    it('should handle silent option to suppress console output', () => {
        logger.error('general', 'Silent error', undefined, { silent: true });
        expect(consoleErrorSpy).not.toHaveBeenCalled();

        // Let's verify silent + toast
        logger.error('general', 'Silent toast', undefined, { silent: true, toast: true });
        expect(consoleErrorSpy).not.toHaveBeenCalled(); // Still silent console
        expect(toastService.error).toHaveBeenCalledWith('Silent toast'); // But toast shown
    });
});
