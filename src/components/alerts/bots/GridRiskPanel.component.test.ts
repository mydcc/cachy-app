// @vitest-environment happy-dom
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

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import { locale as svelteLocale } from "svelte-i18n";
import { i18nReady, setLocale, updateEffectiveLocale } from "../../../locales/i18n";
import { formatDecimalFixed } from "../../../lib/i18n/formatDecimal";
import { flushSync, mount, unmount } from "svelte";
import { Decimal } from "decimal.js";
import en from "../../../locales/locales/en.json";
import GridRiskPanel from "./GridRiskPanel.svelte";
import { resolvePlurals } from "../../../tests/helpers/i18nMessages";
import { settingsState } from "../../../stores/settings.svelte";
import { computeGridPreview, type GridPreviewSuccess } from "../../../lib/calculators/gridEditorPreview";
import type { Condition } from "../../../lib/rules/types";

function lookup(key: string): string {
    return key
        .split(".")
        .reduce<unknown>((acc, part) => (acc as Record<string, unknown>)?.[part], en) as string;
}

function t(key: string, values?: Record<string, unknown>): string {
    return Object.entries(values ?? {}).reduce(
        (text, [name, val]) => text.replaceAll(`{${name}}`, String(val)),
        resolvePlurals(lookup(key) ?? key, values),
    );
}

const stopOut: Condition = {
    kind: "compare",
    left: { kind: "price", field: "close" },
    op: "lte",
    right: { kind: "constant", value: "85000" },
    timeframe: "1h",
};

function preview(levelCount = 5, referencePrice?: Decimal): GridPreviewSuccess {
    const result = computeGridPreview({
        side: "long",
        lowerPrice: "90000",
        upperPrice: "100000",
        levelCount,
        spacing: "arithmetic",
        budgetAmount: "1000",
        stopOut: [stopOut],
        feeRate: new Decimal("0.0006"),
        accountEquity: new Decimal("10000"),
        // A leverage gives the panel a liquidation tile to explain as well.
        leverage: new Decimal("10"),
        referencePrice,
    });
    if (!result.ok) throw new Error("the sample grid has no preview");
    return result;
}

describe("GridRiskPanel (FEAT-0980)", () => {
    let host: HTMLElement;
    let component: ReturnType<typeof mount> | null = null;
    let previousTooltips: boolean;

    beforeEach(() => {
        host = document.createElement("div");
        document.body.appendChild(host);
        previousTooltips = settingsState.showTooltips;
    });

    afterEach(() => {
        if (component) unmount(component);
        component = null;
        host.remove();
        settingsState.showTooltips = previousTooltips;
    });

    function render(levelCount = 5, openOnStart = false, referencePrice?: Decimal): GridPreviewSuccess {
        const shown = preview(levelCount, referencePrice);
        component = mount(GridRiskPanel, {
            target: host,
            props: { preview: shown, side: "long", price: null, openOnStart, relative: false, live: false, t },
        });
        flushSync();
        return shown;
    }

    it("prints every tooltip's explanation when tooltips are turned off", () => {
        settingsState.showTooltips = true;
        render();
        const tips = [...host.querySelectorAll(".tiles .info-tip")].map((tip) => tip.getAttribute("aria-label"));
        // Budget, maximum loss, liquidation and fees: the sample grid has all four.
        expect(tips).toHaveLength(4);
        unmount(component!);
        component = null;

        settingsState.showTooltips = false;
        render();
        const notes = [...host.querySelectorAll('[data-testid="grid-risk-notes"] li')].map((li) => li.textContent);
        expect(notes, "with tooltips off an explanation went missing").toEqual(tips);
    });

    it("resolves the worst-case plural in the rendered line", () => {
        // levelCount 1 has no valid preview; the other branch proves the
        // rendered resolution (the singular is pinned through `translate`).
        render(2, true, new Decimal("90000"));
        const text = host.textContent ?? "";
        expect(text).toContain("2 levels");
        expect(text).not.toContain("plural");
    });

    it("FEAT-0991: writes the money figures the way the app's language writes numbers", async () => {
        await i18nReady;
        setLocale("de");
        await updateEffectiveLocale(false);
        await vi.waitFor(() => expect(get(svelteLocale)).toBe("de"), { timeout: 3_000 });
        try {
            const shown = render();

            const fees = host.querySelector('[data-testid="grid-fees"] .tile-value')!.textContent!.trim();
            expect(fees).toBe(
                formatDecimalFixed(shown.exposure.roundTripFees, 2, "de-DE", { rounding: Decimal.ROUND_HALF_UP }),
            );
            expect(fees).toContain(",");
            expect(fees).not.toContain(".");
        } finally {
            setLocale("en");
            await updateEffectiveLocale(false);
        }
    });

    it("leaves the explanations to the tooltips when they are on", () => {
        settingsState.showTooltips = true;
        render();

        expect(host.querySelector('[data-testid="grid-risk-notes"]')).toBeNull();
    });

    it("explains the fees tile with the fees, not the budget", () => {
        settingsState.showTooltips = true;
        const shown = render();

        const tip = host.querySelector('[data-testid="grid-fees"] .info-tip');
        expect(tip, "the fees tile has no explanation").not.toBeNull();
        expect(tip!.getAttribute("aria-label")).toBe(
            t("settings.automation.grid.tileFeesTip", {
                roundTripFees: shown.exposure.roundTripFees.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2),
                openFees: shown.exposure.openFees.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2),
            }),
        );
    });
});
