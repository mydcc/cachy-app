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
 * FEAT-0993 — the alert desk's layout, measured in a browser.
 *
 * `deskLayoutRules.component.test.ts` reads the stylesheet text back because
 * happy-dom evaluates none of it. That stops a rule being deleted, not a rule
 * that stops working. This spec opens the desk from the navigation rail on an
 * empty store and measures the chrome it always renders: no horizontal
 * overflow, the header controls inside the window frame, and a filter bar that
 * keeps its height between tabs.
 *
 * An empty store keeps the spec independent of the rule schema. Rows, the
 * sticky actions column and the narrow-table swap stay with the stylesheet pin.
 *
 * Playwright is a local gate, no workflow runs it: `npx playwright test
 * tests/e2e/alert-desk-layout.spec.ts`. Like `density.spec.ts` it aborts
 * every request that is not the app itself, so the run does not depend on an
 * exchange feed.
 */

import { expect, test, type Locator, type Page } from "@playwright/test";

const WIDTHS = [1400, 720];
const TABS = ["all", "alarms", "bots", "grids"] as const;

async function openDesk(page: Page, width: number): Promise<Locator> {
    // A cold production build hydrates slowly on a loaded machine.
    test.setTimeout(120000);
    await page.setViewportSize({ width, height: 900 });
    await page.addInitScript(() => {
        const key = "cryptoCalculatorSettings";
        if (!localStorage.getItem(key)) {
            localStorage.setItem(key, JSON.stringify({ disclaimerAccepted: true }));
        }
        localStorage.setItem("cachy_performance_warning_shown", "true");
        // Pin the locale the rail entry name below assumes; the app falls
        // back to en only while no locale is stored.
        localStorage.setItem("locale", "en");
    });
    await page.route("**/*", (route) =>
        route.request().url().startsWith("http://localhost:4173") ? route.continue() : route.abort(),
    );

    await page.goto("/");

    // "Automation" is the rail entry of the alert desk (English copy; the
    // accessible name may carry an unread count after it). A press before the
    // page has hydrated is lost, so press again until the desk is there.
    const rail = page.getByRole("button", { name: /^Automation/ }).first();
    await expect(rail).toBeVisible({ timeout: 20000 });
    const desk = page.locator(".control-center");
    await expect(async () => {
        await rail.click({ timeout: 5000 });
        await expect(desk).toBeVisible({ timeout: 5000 });
    }).toPass({ timeout: 30000 });
    return desk;
}

async function inside(inner: Locator, outer: Locator, what: string): Promise<void> {
    await expect(inner, `${what} is visible`).toBeVisible();
    const a = await inner.boundingBox();
    const b = await outer.boundingBox();
    expect(a, `${what} has a box`).not.toBeNull();
    expect(b, "the window frame has a box").not.toBeNull();
    expect(a!.x, `${what} starts inside the window`).toBeGreaterThanOrEqual(b!.x - 1);
    expect(a!.x + a!.width, `${what} ends inside the window`).toBeLessThanOrEqual(b!.x + b!.width + 1);
    expect(a!.y, `${what} starts within the window vertically`).toBeGreaterThanOrEqual(b!.y - 1);
    expect(a!.y + a!.height, `${what} ends within the window vertically`).toBeLessThanOrEqual(
        b!.y + b!.height + 1,
    );
}

for (const width of WIDTHS) {
    test.describe(`alert desk at a ${width}px viewport`, () => {
        test("has no horizontal overflow and keeps its header controls inside the window", async ({ page }) => {
            const desk = await openDesk(page, width);
            const frame = page.locator(".window-frame").filter({ has: desk }).first();

            const overflow = await desk.evaluate((el) => el.scrollWidth - el.clientWidth);
            expect(overflow, "the desk scrolls sideways").toBeLessThanOrEqual(1);

            await inside(desk.locator(".cc-title-block"), frame, "the title block");
            await inside(desk.locator(".cc-tabs"), frame, "the filter tabs");
            await inside(desk.getByTestId("cc-log-toggle"), frame, "the log button");
            await inside(desk.locator(".cc-new"), frame, "the New alert button");
            await expect(desk.locator(".cc-new")).toBeVisible();
        });

        test("keeps the filter bar's height between the tabs", async ({ page }) => {
            const desk = await openDesk(page, width);

            const heights: Record<string, number> = {};
            for (const tab of TABS) {
                const tabButton = desk.getByTestId(`cc-filter-${tab}`);
                await tabButton.click();
                // The bar is visible from the previous tab too; only the
                // selected attribute proves the click actually switched.
                await expect(tabButton, `the ${tab} tab is selected`).toHaveAttribute(
                    "aria-selected",
                    "true",
                );
                const bar = desk.locator(".manage-filters").first();
                await expect(bar, `the filter bar on ${tab}`).toBeVisible();
                heights[tab] = (await bar.boundingBox())!.height;
            }

            const [first, ...rest] = Object.values(heights);
            for (const height of rest) {
                expect(Math.abs(height - first), `filter bar heights ${JSON.stringify(heights)}`).toBeLessThanOrEqual(1);
            }
        });
    });
}
