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

import { test, expect, type Page } from "@playwright/test";

// Use the full Chromium binary (--headless=new) so the spec does not require
// a separate chrome-headless-shell download.
test.use({ channel: "chromium" });

function makeLegacyTrade(id: string, symbol: string, overrides: Record<string, unknown> = {}) {
    return {
        id,
        date: "2026-12-01T10:00:00.000Z",
        exitDate: "2026-12-01T14:00:00.000Z",
        symbol,
        tradeType: "long",
        status: "Won",
        leverage: "10",
        entryPrice: "95000",
        exitPrice: "96000",
        stopLossPrice: "94500",
        positionSize: "0.1",
        totalNetProfit: "100",
        riskAmount: "50",
        totalRR: "2",
        totalFees: "2",
        entryFee: "1",
        exitFee: "1",
        isManual: true,
        isPaper: false,
        notes: `E2E seed ${id}`,
        tags: ["e2e"],
        ...overrides,
    };
}

async function setupDeterministicApp(
    page: Page,
    options?: {
        legacyTrades?: Array<Record<string, unknown>>;
        storageEstimate?: { usage: number; quota: number };
    },
): Promise<void> {
    await page.addInitScript((opts) => {
        if (!sessionStorage.getItem("__e2e_seeded")) {
            sessionStorage.setItem("__e2e_seeded", "1");
            localStorage.setItem(
                "cryptoCalculatorSettings",
                JSON.stringify({
                    disclaimerAccepted: true,
                    language: "en",
                    apiProvider: "bitunix",
                }),
            );
            localStorage.setItem("cachy_performance_warning_shown", "true");
            if (opts?.legacyTrades) {
                localStorage.setItem("tradeJournal", JSON.stringify(opts.legacyTrades));
            }
        }
        if (opts?.storageEstimate && navigator.storage) {
            const est = opts.storageEstimate;
            Object.defineProperty(navigator.storage, "estimate", {
                configurable: true,
                value: async () => ({ usage: est.usage, quota: est.quota }),
            });
        }
    }, options ?? {});

    await page.route("**/*", (route) => {
        const url = route.request().url();
        return url.startsWith("http://localhost:4173")
            ? route.continue()
            : route.abort();
    });
}

async function openJournal(page: Page): Promise<void> {
    await page.goto("/?action=journal");
    await expect(page.getByTestId("journal-table-view")).toBeVisible({ timeout: 25000 });
}

async function reloadAndOpenJournal(page: Page): Promise<void> {
    // `?action=journal` is stripped via history.replaceState on first load, so
    // navigating to `/?action=journal` triggers a full browser document reload
    // while reopening the Journal window.
    await page.goto("/?action=journal");
    await expect(page.getByTestId("journal-table-view")).toBeVisible({ timeout: 25000 });
}

test.describe("Journal Storage & UX (Real Browser E2E)", () => {
    test("migrates legacy localStorage tradeJournal to IndexedDB and survives reload", async ({
        page,
    }) => {
        await setupDeterministicApp(page, {
            legacyTrades: [
                makeLegacyTrade("e2e-mig-1", "BTCUSDT", { timeframe: "1h" }),
                makeLegacyTrade("e2e-mig-2", "ETHUSDT", { timeframe: "4h", totalNetProfit: "250" }),
            ],
        });

        await openJournal(page);
        const tableView = page.getByTestId("journal-table-view");
        await expect(tableView.getByText("BTCUSDT")).toBeVisible({ timeout: 10000 });
        await expect(tableView.getByText("ETHUSDT")).toBeVisible();

        // Migration should have cleared legacy localStorage key and populated CachyJournalDB
        await expect
            .poll(async () => {
                return await page.evaluate(async () => {
                    const legacy = localStorage.getItem("tradeJournal");
                    const dbs =
                        typeof indexedDB.databases === "function"
                            ? await indexedDB.databases()
                            : [];
                    return {
                        legacyCleared: legacy === null,
                        hasJournalDb: dbs.some((d) => d.name === "CachyJournalDB"),
                    };
                });
            })
            .toEqual({ legacyCleared: true, hasJournalDb: true });

        // Hard reload: entries must hydrate from IndexedDB without localStorage
        await reloadAndOpenJournal(page);
        await expect(page.getByTestId("journal-table-view").getByText("BTCUSDT")).toBeVisible({
            timeout: 10000,
        });
        await expect(page.getByTestId("journal-table-view").getByText("ETHUSDT")).toBeVisible();
    });

    for (const width of [768, 1024, 1280]) {
        test(`keeps Tab I Period and Filters popovers inside .window-content at ${width}px`, async ({
            page,
        }) => {
            await page.setViewportSize({ width, height: 900 });
            await setupDeterministicApp(page, {
                legacyTrades: [makeLegacyTrade("e2e-pop-1", "BTCUSDT", { timeframe: "1h" })],
            });

            await openJournal(page);

            const contentBox = await page.locator(".window-content").first().boundingBox();
            expect(contentBox).not.toBeNull();

            // 1. Period popover
            await page.locator("#journal-timeframe-popover-btn").click();
            const periodPopover = page.getByTestId("date-range-bar");
            await expect(periodPopover).toBeVisible();
            const periodBox = await periodPopover.boundingBox();
            expect(periodBox).not.toBeNull();
            expect(periodBox!.x).toBeGreaterThanOrEqual(contentBox!.x - 1);
            expect(periodBox!.x + periodBox!.width).toBeLessThanOrEqual(
                contentBox!.x + contentBox!.width + 1,
            );

            // 2. Filters popover
            await page.locator("#journal-filter-popover-btn").click();
            const filterPopover = page.getByTestId("filter-popover");
            await expect(filterPopover).toBeVisible();
            const filterBox = await filterPopover.boundingBox();
            expect(filterBox).not.toBeNull();
            expect(filterBox!.x).toBeGreaterThanOrEqual(contentBox!.x - 1);
            expect(filterBox!.x + filterBox!.width).toBeLessThanOrEqual(
                contentBox!.x + contentBox!.width + 1,
            );
        });
    }

    test("assigns bulk timeframe to legacy trade, persists across reload, and reflects in drawer", async ({
        page,
    }) => {
        await setupDeterministicApp(page, {
            legacyTrades: [
                makeLegacyTrade("e2e-bulk-1", "SOLUSDT"), // no timeframe
            ],
        });

        await openJournal(page);

        const rowCheckbox = page.getByTestId("journal-select-row-e2e-bulk-1");
        await expect(rowCheckbox).toBeVisible({ timeout: 10000 });
        await rowCheckbox.check();

        const bulkBar = page.getByTestId("journal-bulk-timeframe-bar");
        await expect(bulkBar).toBeVisible();

        await page.getByTestId("journal-bulk-timeframe-select").click();
        await bulkBar.getByRole("option", { name: "4h", exact: true }).click();
        const applyBtn = bulkBar.locator('button[type="button"]:not([data-testid])').first();
        await applyBtn.click();

        await expect(bulkBar).toBeHidden({ timeout: 10000 });

        // Reload and verify timeframe persisted to IndexedDB
        await reloadAndOpenJournal(page);
        await expect(page.getByTestId("journal-table-view").getByText("SOLUSDT")).toBeVisible({
            timeout: 10000,
        });

        // Open TradeDetailDrawer by clicking the row
        await page.getByTestId("journal-table-view").getByText("SOLUSDT").first().click();
        const drawerSelect = page.locator("#drawer-trade-timeframe");
        await expect(drawerSelect).toBeVisible({ timeout: 5000 });
        await expect(drawerSelect).toHaveAttribute("data-value", "4h");
    });

    test("displays quota warning/critical banners and triggers real CSV download", async ({
        page,
    }) => {
        await setupDeterministicApp(page, {
            legacyTrades: [makeLegacyTrade("e2e-quota-1", "BTCUSDT", { timeframe: "1h" })],
            storageEstimate: { usage: 850_000_000, quota: 1_000_000_000 },
        });

        await page.goto("/?action=journal");
        const banner = page.getByTestId("journal-quota-banner");
        await expect(banner).toBeVisible({ timeout: 15000 });
        await expect(banner).toHaveAttribute("data-level", "warning");

        // Trigger real CSV download from the banner button
        const downloadPromise = page.waitForEvent("download");
        await banner.locator("button").first().click();
        const download = await downloadPromise;
        expect(download.suggestedFilename().toLowerCase()).toContain(".csv");

        // Warning banner is dismissible (second button)
        await banner.locator("button").nth(1).click();
        await expect(banner).toBeHidden();
    });

    test("displays non-dismissible critical quota banner at >= 95%", async ({ page }) => {
        await setupDeterministicApp(page, {
            legacyTrades: [makeLegacyTrade("e2e-crit-1", "BTCUSDT", { timeframe: "1h" })],
            storageEstimate: { usage: 960_000_000, quota: 1_000_000_000 },
        });

        await page.goto("/?action=journal");
        const banner = page.getByTestId("journal-quota-banner");
        await expect(banner).toBeVisible({ timeout: 15000 });
        await expect(banner).toHaveAttribute("data-level", "critical");
        await expect(banner.locator("button")).toHaveCount(1);
    });
});
