/*
 * Copyright (C) 2026 MYDCT
 *
 * FEAT-0879 stage 1 — ADR-0031 decision 6: a live start names every limit
 * that is missing and every budget or leverage above one. Nothing has a
 * default; unset means "no live grid".
 */

import { describe, expect, it } from "vitest";
import { Decimal } from "decimal.js";
import {
    liveGridReadiness,
    type LiveGridLimits,
} from "./liveGridReadiness";

const d = (value: string) => new Decimal(value);

const ALL_SET: LiveGridLimits = {
    enabled: true,
    maxLeverage: d("10"),
    maxDailyLossUsdt: d("200"),
    autoEngageDailyLossUsdt: d("150"),
    maxLiveGridBudgetUsdt: d("1000"),
    maxLiveGridsTotalBudgetUsdt: d("2500"),
};

const NOTHING_SET: LiveGridLimits = {
    enabled: false,
    maxLeverage: null,
    maxDailyLossUsdt: null,
    autoEngageDailyLossUsdt: null,
    maxLiveGridBudgetUsdt: null,
    maxLiveGridsTotalBudgetUsdt: null,
};

const GRID = { budget: d("800"), leverage: d("5"), otherLiveBudgets: d("1200") };

describe("FEAT-0879 — live grid readiness", () => {
    it("names the opt-in and every unset limit when nothing is configured", () => {
        expect(liveGridReadiness(NOTHING_SET)).toEqual([
            { code: "live-grids-off" },
            { code: "limit-unset", limit: "maxLeverage" },
            { code: "limit-unset", limit: "maxDailyLossUsdt" },
            { code: "limit-unset", limit: "autoEngageDailyLossUsdt" },
            { code: "limit-unset", limit: "maxLiveGridBudgetUsdt" },
            { code: "limit-unset", limit: "maxLiveGridsTotalBudgetUsdt" },
        ]);
    });

    it.each([
        "maxLeverage",
        "maxDailyLossUsdt",
        "autoEngageDailyLossUsdt",
        "maxLiveGridBudgetUsdt",
        "maxLiveGridsTotalBudgetUsdt",
    ] as const)("refuses a start with only %s unset, naming it", (limit) => {
        expect(liveGridReadiness({ ...ALL_SET, [limit]: null }, GRID)).toEqual([
            { code: "limit-unset", limit },
        ]);
    });

    it("refuses on the opt-in alone when every limit is set", () => {
        expect(liveGridReadiness({ ...ALL_SET, enabled: false }, GRID)).toEqual([
            { code: "live-grids-off" },
        ]);
    });

    it("is ready when every limit is set and the grid stays inside them", () => {
        expect(liveGridReadiness(ALL_SET, GRID)).toEqual([]);
        expect(liveGridReadiness(ALL_SET)).toEqual([]);
    });

    it("refuses a budget above the per-grid limit", () => {
        const refusals = liveGridReadiness(ALL_SET, { ...GRID, budget: d("1000.01") });
        expect(refusals).toContainEqual({
            code: "budget-above-grid-limit",
            budget: "1000.01",
            limit: "1000",
        });
    });

    it("counts the other live grids against the total", () => {
        // 1300 + 1200 = 2500 is the limit itself; one cent more is above it.
        expect(liveGridReadiness(ALL_SET, { ...GRID, budget: d("1000"), otherLiveBudgets: d("1500") }))
            .toEqual([]);
        expect(
            liveGridReadiness(ALL_SET, { ...GRID, budget: d("1000"), otherLiveBudgets: d("1500.01") }),
        ).toEqual([{ code: "budget-above-total-limit", total: "2500.01", limit: "2500" }]);
    });

    it("refuses a grid leverage above the account's limit", () => {
        expect(liveGridReadiness(ALL_SET, { ...GRID, leverage: d("11") })).toEqual([
            { code: "leverage-above-limit", leverage: "11", limit: "10" },
        ]);
    });

    it("treats a zero limit as refusing everything, not as unset", () => {
        const refusals = liveGridReadiness({ ...ALL_SET, maxLiveGridBudgetUsdt: d("0") }, GRID);
        expect(refusals).toEqual([
            { code: "budget-above-grid-limit", budget: "800", limit: "0" },
        ]);
    });
});
