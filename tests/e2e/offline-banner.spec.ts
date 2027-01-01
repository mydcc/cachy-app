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

import { test, expect, type BrowserContext, type Page } from '@playwright/test';

/**
 * Goes offline and returns the banner. The app has to finish loading first:
 * offline also cuts off its own files.
 *
 * These tests were run without access to an exchange. With one, the app
 * reconnects on its own and the reconnect test can lose its button.
 */
async function goOffline(page: Page, context: BrowserContext) {
    // Nothing on the page says when that is, and the app never goes network idle.
    await page.waitForTimeout(5000);
    await context.setOffline(true);
    const banner = page.getByTestId('offline-banner');
    // The app's connection monitor runs every 5 seconds.
    await expect(banner).toBeVisible({ timeout: 10000 });
    return banner;
}

test.describe('Offline Banner UX', () => {
    // The component stays in the tree and keeps its component tests.
    test.skip(true, 'OfflineBanner is not mounted (ADR-0040)');

    test('should show offline banner when disconnected', async ({ page, context }) => {
        await page.goto('/');

        const banner = await goOffline(page, context);
        await expect(banner).toContainText('Connection Lost');
    });

    test('should allow reconnection via button', async ({ page, context }) => {
        await page.goto('/');

        const banner = await goOffline(page, context);

        // Restore network but app doesn't know yet (simulated)
        await context.setOffline(false);

        // Click reconnect
        const reconnectBtn = banner.locator('button', { hasText: 'Reconnect' });
        await reconnectBtn.click();

        // Banner should disappear
        await expect(banner).not.toBeVisible();
    });

    // Nothing in `src/` carries `.connection-status`, so this cannot pass (BUG-1099).
    test.fixme('should show connection status indicator', async ({ page }) => {
        await page.goto('/');

        const status = page.locator('.connection-status');
        await expect(status).toBeVisible();
        // Check for green dot or "Connected" text
        // Implementation detail specific
    });

    test('should handle rapid offline/online transitions', async ({ page, context }) => {
        await page.goto('/');

        const banner = await goOffline(page, context);
        await context.setOffline(false);
        await page.waitForTimeout(500);
        await context.setOffline(true);

        await expect(banner).toBeVisible();
    });
});
