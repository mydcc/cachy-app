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

import { readFile } from "node:fs/promises";
import { test, expect, type Locator, type Page } from "@playwright/test";

// Full Chromium (--headless=new) is required for IndexedDB + OPFS/storage APIs
// across both local dev and CI (`npx playwright install --with-deps chromium`).
// Block service workers so page.route() hermetically intercepts all network traffic.
test.use({ channel: "chromium", serviceWorkers: "block" });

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
            // Mark first-start init complete so app.setupFirstStart() does not
            // overwrite showMarketActivity: false back to true.
            localStorage.setItem("cachy_init_v501", "true");
            localStorage.setItem(
                "cryptoCalculatorSettings",
                JSON.stringify({
                    disclaimerAccepted: true,
                    language: "en",
                    apiProvider: "bitunix",
                    showMarketActivity: false,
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

    const appOrigin = new URL(test.info().project.use.baseURL ?? "http://localhost:4173").origin;
    await page.routeWebSocket("**", (ws) => ws.close());
    await page.route("**/*", (route) => {
        const rawUrl = route.request().url();
        let parsed: URL;
        try {
            parsed = new URL(rawUrl);
        } catch {
            return route.abort();
        }
        if (parsed.protocol === "blob:" || parsed.protocol === "data:") {
            return route.continue();
        }
        if (
            parsed.origin === appOrigin &&
            !parsed.pathname.startsWith("/api/")
        ) {
            return route.continue();
        }
        return route.abort();
    });
}

async function openJournal(page: Page): Promise<void> {
    await page.goto("/?action=journal");
    await expect(page.getByTestId("journal-table-view")).toBeVisible({ timeout: 20000 });
}

async function reloadAndOpenJournal(page: Page): Promise<void> {
    // `?action=journal` is stripped via history.replaceState on first load, so
    // navigating to `/?action=journal` triggers a full browser document reload
    // while reopening the Journal window.
    await page.goto("/?action=journal");
    await expect(page.getByTestId("journal-table-view")).toBeVisible({ timeout: 20000 });
}

async function readIdbJournalRecords(
    page: Page,
): Promise<Array<Record<string, unknown>>> {
    return await page.evaluate(async () => {
        if (typeof indexedDB.databases === "function") {
            const dbs = await indexedDB.databases();
            if (!dbs.some((d) => d.name === "CachyJournalDB")) {
                return [];
            }
        }
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
            const req = indexedDB.open("CachyJournalDB");
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
        try {
            if (!db.objectStoreNames.contains("entries")) {
                return [];
            }
            return await new Promise<Array<Record<string, unknown>>>((resolve, reject) => {
                const tx = db.transaction("entries", "readonly");
                const req = tx.objectStore("entries").getAll();
                req.onsuccess = () =>
                    resolve((req.result ?? []) as Array<Record<string, unknown>>);
                req.onerror = () => reject(req.error);
            });
        } finally {
            db.close();
        }
    });
}

async function assertPopoverInsideAndHittable(
    popover: Locator,
    contentBox: { x: number; y: number; width: number; height: number },
    viewportWidth: number,
    viewportHeight: number,
): Promise<void> {
    await expect(popover).toBeVisible();
    const box = await popover.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(contentBox.x - 1);
    expect(box!.x + box!.width).toBeLessThanOrEqual(contentBox.x + contentBox.width + 1);
    expect(box!.y).toBeGreaterThanOrEqual(contentBox.y - 1);
    expect(box!.y + box!.height).toBeLessThanOrEqual(
        Math.min(viewportHeight, contentBox.y + contentBox.height + 1),
    );

    const firstControl = popover.locator("button, input").first();
    await expect(firstControl).toBeVisible();
    await expect(firstControl).toBeEnabled();
    const controlBox = await firstControl.boundingBox();
    expect(controlBox).not.toBeNull();
    const hitControlDirectly = await firstControl.evaluate(
        (el, coords) => {
            const hit = document.elementFromPoint(coords.x, coords.y);
            return hit === el || (hit !== null && el.contains(hit));
        },
        {
            x: controlBox!.x + controlBox!.width / 2,
            y: controlBox!.y + controlBox!.height / 2,
        },
    );
    expect(hitControlDirectly).toBe(true);
}

test.describe("Journal Storage & UX (Real Browser E2E)", () => {
    test.setTimeout(90_000);

    test("migrates legacy localStorage tradeJournal to IndexedDB and preserves record integrity and order across reload", async ({
        page,
    }) => {
        await setupDeterministicApp(page, {
            // Deliberately non-alphabetical IDs to verify _order preservation
            legacyTrades: [
                makeLegacyTrade("e2e-mig-z", "BTCUSDT", { timeframe: "1h" }),
                makeLegacyTrade("e2e-mig-a", "ETHUSDT", { timeframe: "4h", totalNetProfit: "250" }),
            ],
        });

        await openJournal(page);
        const tableView = page.getByTestId("journal-table-view");
        await expect(tableView.getByText("BTCUSDT")).toBeVisible({ timeout: 10000 });
        await expect(tableView.getByText("ETHUSDT")).toBeVisible();

        // Migration should have cleared legacy localStorage key and persisted exact records + _order in CachyJournalDB
        await expect
            .poll(
                async () => {
                    const legacyCleared = await page.evaluate(
                        () => localStorage.getItem("tradeJournal") === null,
                    );
                    const records = await readIdbJournalRecords(page);
                    const sorted = [...records].sort(
                        (a, b) => Number(a._order ?? 0) - Number(b._order ?? 0),
                    );
                    return {
                        legacyCleared,
                        ordered: sorted.map((r) => ({
                            id: r.id,
                            order: r._order,
                            symbol: r.symbol,
                            timeframe: r.timeframe,
                            totalNetProfit: r.totalNetProfit,
                        })),
                    };
                },
                { timeout: 15_000 },
            )
            .toEqual({
                legacyCleared: true,
                ordered: [
                    {
                        id: "e2e-mig-z",
                        order: 0,
                        symbol: "BTCUSDT",
                        timeframe: "1h",
                        totalNetProfit: "100",
                    },
                    {
                        id: "e2e-mig-a",
                        order: 1,
                        symbol: "ETHUSDT",
                        timeframe: "4h",
                        totalNetProfit: "250",
                    },
                ],
            });

        // Hard reload: entries must hydrate from IndexedDB in preserved _order without localStorage
        await reloadAndOpenJournal(page);
        const reloadedTable = page.getByTestId("journal-table-view");
        await expect(reloadedTable.getByText("BTCUSDT")).toBeVisible({
            timeout: 10000,
        });
        await expect(reloadedTable.getByText("ETHUSDT")).toBeVisible();
        const rows = reloadedTable.locator("tbody tr");
        await expect(rows).toHaveCount(2);
        await expect(rows.nth(0)).toContainText("BTCUSDT");
        await expect(rows.nth(1)).toContainText("ETHUSDT");
    });

    for (const width of [390, 641, 670, 768, 1024, 1280]) {
        test(`keeps Tab I Period and Filters popovers inside Journal window and hittable at ${width}px`, async ({
            page,
        }) => {
            const height = 900;
            await page.setViewportSize({ width, height });
            await setupDeterministicApp(page, {
                legacyTrades: [makeLegacyTrade("e2e-pop-1", "BTCUSDT", { timeframe: "1h" })],
            });

            await openJournal(page);

            const journalContent = page
                .locator(".window-content")
                .filter({ has: page.getByTestId("journal-table-view") })
                .first();
            const contentBox = await journalContent.boundingBox();
            expect(contentBox).not.toBeNull();

            // 1. Period popover
            await page.locator("#journal-timeframe-popover-btn").click();
            await assertPopoverInsideAndHittable(
                page.getByTestId("date-range-bar"),
                contentBox!,
                width,
                height,
            );

            // 2. Filters popover
            await page.locator("#journal-filter-popover-btn").click();
            await assertPopoverInsideAndHittable(
                page.getByTestId("filter-popover"),
                contentBox!,
                width,
                height,
            );
        });
    }

    test("keeps Tab I Period and Filters popovers inside Journal window with active custom date range at 820px", async ({
        page,
    }) => {
        const width = 820;
        const height = 900;
        await page.setViewportSize({ width, height });
        await setupDeterministicApp(page, {
            legacyTrades: [makeLegacyTrade("e2e-pop-range", "BTCUSDT", { timeframe: "1h" })],
        });

        await openJournal(page);

        const journalContent = page
            .locator(".window-content")
            .filter({ has: page.getByTestId("journal-table-view") })
            .first();
        const contentBox = await journalContent.boundingBox();
        expect(contentBox).not.toBeNull();

        // Set a custom date range so the period trigger expands and wraps the toolbar
        await page.locator("#journal-timeframe-popover-btn").click();
        const periodPopover = page.getByTestId("date-range-bar");
        await expect(periodPopover).toBeVisible();
        const dateInputs = periodPopover.locator('input[type="date"]');
        await dateInputs.nth(0).fill("2026-01-01");
        await dateInputs.nth(1).fill("2026-12-31");

        await assertPopoverInsideAndHittable(periodPopover, contentBox!, width, height);

        await page.locator("#journal-filter-popover-btn").click();
        await assertPopoverInsideAndHittable(
            page.getByTestId("filter-popover"),
            contentBox!,
            width,
            height,
        );
    });

    test("assigns bulk timeframe to legacy trade, commits to IndexedDB with bystander intact, and reflects in drawer", async ({
        page,
    }) => {
        await setupDeterministicApp(page, {
            legacyTrades: [
                makeLegacyTrade("e2e-bulk-1", "SOLUSDT"), // no timeframe
                makeLegacyTrade("e2e-bulk-2", "AVAXUSDT", { timeframe: "1h" }), // bystander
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
        await page.locator("#journal-bulk-timeframe-apply").click();

        await expect(bulkBar).toBeHidden({ timeout: 10000 });

        // Poll IndexedDB directly before reload so commitChanges() is proven, not only WAL replay
        await expect
            .poll(
                async () => {
                    const records = await readIdbJournalRecords(page);
                    return Object.fromEntries(
                        records.map((r) => [String(r.id), r.timeframe ?? null]),
                    );
                },
                { timeout: 15_000 },
            )
            .toEqual({
                "e2e-bulk-1": "4h",
                "e2e-bulk-2": "1h",
            });

        // Reload and verify both target and bystander in TradeDetailDrawer
        await reloadAndOpenJournal(page);
        const tableView = page.getByTestId("journal-table-view");
        await expect(tableView.getByText("SOLUSDT")).toBeVisible({ timeout: 10000 });
        await expect(tableView.getByText("AVAXUSDT")).toBeVisible();

        await tableView.getByText("SOLUSDT").first().click();
        const drawerSelect = page.locator("#drawer-trade-timeframe");
        await expect(drawerSelect).toBeVisible({ timeout: 5000 });
        await expect(drawerSelect).toHaveAttribute("data-value", "4h");

        // Close drawer before clicking bystander row underneath backdrop
        await page.locator("#drawer-close-btn").click();
        await expect(drawerSelect).toBeHidden({ timeout: 5000 });

        // Switch to bystander row and verify it stayed 1h
        await tableView.getByText("AVAXUSDT").first().click();
        await expect(drawerSelect).toBeVisible({ timeout: 5000 });
        await expect(drawerSelect).toHaveAttribute("data-value", "1h");
    });

    test("displays quota warning banner, exports hydrated CSV content, and dismisses cleanly", async ({
        page,
    }) => {
        await setupDeterministicApp(page, {
            legacyTrades: [makeLegacyTrade("e2e-quota-1", "BTCUSDT", { timeframe: "1h" })],
            storageEstimate: { usage: 850_000_000, quota: 1_000_000_000 },
        });

        await openJournal(page);
        await expect(page.getByTestId("journal-table-view").getByText("BTCUSDT")).toBeVisible({
            timeout: 10000,
        });

        const banner = page.getByTestId("journal-quota-banner");
        await expect(banner).toBeVisible({ timeout: 15000 });
        await expect(banner).toHaveAttribute("data-level", "warning");

        // Trigger real CSV download from the banner button and verify exported contents
        const downloadPromise = page.waitForEvent("download", { timeout: 15000 });
        await page.locator("#journal-quota-export").click();
        const download = await downloadPromise;
        expect(download.suggestedFilename().toLowerCase()).toContain(".csv");
        const downloadPath = await download.path();
        expect(downloadPath).not.toBeNull();
        const csvContent = await readFile(downloadPath!, "utf-8");
        expect(csvContent).toContain("Symbol");
        expect(csvContent).toContain("BTCUSDT");

        // Warning banner is dismissible
        await page.locator("#journal-quota-dismiss").click();
        await expect(banner).toBeHidden();
    });

    test("displays non-dismissible critical quota banner at >= 95%", async ({ page }) => {
        await setupDeterministicApp(page, {
            legacyTrades: [makeLegacyTrade("e2e-crit-1", "BTCUSDT", { timeframe: "1h" })],
            storageEstimate: { usage: 960_000_000, quota: 1_000_000_000 },
        });

        await openJournal(page);
        const banner = page.getByTestId("journal-quota-banner");
        await expect(banner).toBeVisible({ timeout: 15000 });
        await expect(banner).toHaveAttribute("data-level", "critical");
        await expect(page.locator("#journal-quota-export")).toBeVisible();
        await expect(page.locator("#journal-quota-dismiss")).toHaveCount(0);
    });
});

// BUG-1062 — the page-size menu was cut off by the table that holds it.
for (const viewport of [
    { name: "desktop", width: 1280, height: 720, rows: 1 },
    { name: "desktop with many rows", width: 1280, height: 720, rows: 30 },
    { name: "phone", width: 390, height: 740, rows: 1 },
    // 200 % zoom leaves half the CSS pixels.
    { name: "200 % zoom", width: 640, height: 360, rows: 1 },
]) {
    test(`every page size can be seen and chosen (${viewport.name})`, async ({ page }) => {
        await page.setViewportSize({ width: viewport.width, height: viewport.height });
        await setupDeterministicApp(page, {
            legacyTrades: Array.from({ length: viewport.rows }, (_, i) =>
                makeLegacyTrade(`page-size-${i}`, "BTCUSDT"),
            ),
        });
        await openJournal(page);

        const field = page.getByRole("combobox", { name: "Items per page" });
        await field.click();
        const options = page.getByRole("listbox", { name: "Items per page" }).getByRole("option");
        const count = await options.count();
        expect(count).toBeGreaterThan(1);

        // Clicking alone proves nothing: Playwright scrolls a clipping
        // container to reach a target, which a trader cannot do.
        for (const index of [0, count - 1]) {
            const reachable = await options.nth(index).evaluate((option) => {
                option.scrollIntoView({ block: "nearest", inline: "nearest", container: "nearest" } as ScrollIntoViewOptions);
                const box = option.getBoundingClientRect();
                const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
                return hit === option;
            });
            expect(reachable).toBe(true);
        }

        const last = await options.nth(count - 1).getAttribute("data-value");
        await options.nth(count - 1).click();
        await expect(field).toHaveAttribute("data-value", last!);

        // Keyboard: Escape closes, arrows and Enter choose, focus stays put.
        // The pointer would otherwise pick the option under it in the reopened list.
        await page.mouse.move(0, 0);
        await field.focus();
        await page.keyboard.press("Enter");
        await page.keyboard.press("Escape");
        await expect(options).toHaveCount(0);
        await expect(field).toBeFocused();
        await page.keyboard.press("Enter");
        await page.keyboard.press("Home");
        await page.keyboard.press("Enter");
        await expect(field).not.toHaveAttribute("data-value", last!);
        await expect(field).toBeFocused();
    });
}
