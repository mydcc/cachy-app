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

/**
 * ADR-0031 — the derived live copy (decision 2) and the checks a live start,
 * arming or resume must pass before anything is placed (decisions 3, 6, 7,
 * 11). Pure: every input is passed in.
 */

import { describe, expect, it } from "vitest";
import { Decimal } from "decimal.js";

import type { GridDocument } from "../../lib/rules/types";
import { checkLiveGrid, deriveLiveGrid, type LiveGridContext } from "./liveGrid";
import { LIVE_GRID_LIMIT_KEYS, type LiveGridLimits } from "./liveGridReadiness";

function paperGrid(overrides: Partial<GridDocument> = {}): GridDocument {
    return {
        kind: "grid",
        schema_version: 1,
        id: "paper-1",
        name: "BTC range",
        symbol: "BTCUSDT",
        side: "long",
        evaluation_timeframe: "1h",
        lower_price: "40000",
        upper_price: "50000",
        level_count: 10,
        spacing: "arithmetic",
        sizing: { basis: "quote_budget", amount: "1000" },
        leverage: "5",
        stop_out: [
            {
                kind: "compare",
                left: { kind: "price", field: "close" },
                op: "lt",
                right: { kind: "constant", value: "38000" },
                timeframe: "1h",
            },
        ],
        consequence_level: "simulate",
        enabled: true,
        provenance: { source: "human", created_at_ms: 1 },
        ...overrides,
    } as GridDocument;
}

const liveGrid = (overrides: Partial<GridDocument> = {}) =>
    paperGrid({ id: "live-1", consequence_level: "send", ...overrides });

function readyLimits(): LiveGridLimits {
    const limits = { enabled: true } as LiveGridLimits;
    for (const key of LIVE_GRID_LIMIT_KEYS) limits[key] = new Decimal(100000);
    limits.maxLeverage = new Decimal(10);
    return limits;
}

function context(overrides: Partial<LiveGridContext> = {}): LiveGridContext {
    return {
        limits: readyLimits(),
        otherLiveBudgets: new Decimal(0),
        executing: { id: "acc-1", venue: "bitunix" },
        bind: true,
        policy: { "place-order": false, "cancel-order": false, "close-position": false },
        venue: { marginMode: "ISOLATION", leverage: new Decimal(5), positionMode: "ONE_WAY" },
        ...overrides,
    };
}

describe("ADR-0031 decision 2 — Run live writes a derived copy", () => {
    it("writes a send copy with a new id that names the paper grid's hash", () => {
        const paper = paperGrid();

        const live = deriveLiveGrid(paper, { id: "live-1", nowMs: 99, paperHash: "a".repeat(64) });

        expect(live).toMatchObject({
            id: "live-1",
            consequence_level: "send",
            provenance: { source: "human", created_at_ms: 99, derived_from_hash: "a".repeat(64) },
        });
        expect({ ...live, id: paper.id, consequence_level: "simulate", provenance: paper.provenance }).toEqual(
            paper,
        );
    });

    it("leaves the paper grid untouched", () => {
        const paper = paperGrid();
        const before = structuredClone(paper);

        deriveLiveGrid(paper, { id: "live-1", nowMs: 99, paperHash: "a".repeat(64) });

        expect(paper).toEqual(before);
    });

    it("derives only from a paper grid", () => {
        expect(() =>
            deriveLiveGrid(liveGrid(), { id: "live-2", nowMs: 99, paperHash: "a".repeat(64) }),
        ).toThrow();
    });
});

describe("ADR-0031 — the checks before a live start, arming or resume", () => {
    it("passes and names the account to bind when everything holds", () => {
        expect(checkLiveGrid(liveGrid(), context())).toEqual({ ok: true, accountId: "acc-1" });
    });

    it("refuses a live grid without its own leverage", () => {
        expect(checkLiveGrid(liveGrid({ leverage: undefined }), context())).toEqual({
            ok: false,
            reason: "leverage-required",
        });
    });

    it("names the first unset limit (decision 6)", () => {
        const limits = { ...readyLimits(), maxDailyLossUsdt: null };

        expect(checkLiveGrid(liveGrid(), context({ limits }))).toEqual({
            ok: false,
            reason: "live-not-ready:limit-unset:maxDailyLossUsdt",
        });
    });

    it("refuses while live grids are switched off", () => {
        const limits = { ...readyLimits(), enabled: false };

        expect(checkLiveGrid(liveGrid(), context({ limits }))).toMatchObject({
            ok: false,
            reason: "live-not-ready:live-grids-off",
        });
    });

    it("checks the grid's budget against the total with the other live grids", () => {
        const limits = { ...readyLimits(), maxLiveGridsTotalBudgetUsdt: new Decimal(1500) };

        expect(checkLiveGrid(liveGrid(), context({ limits, otherLiveBudgets: new Decimal(500) }))).toEqual({
            ok: true,
            accountId: "acc-1",
        });
        expect(
            checkLiveGrid(liveGrid(), context({ limits, otherLiveBudgets: new Decimal("500.01") })),
        ).toEqual({ ok: false, reason: "live-not-ready:budget-above-total-limit" });
    });

    it("checks the grid's leverage against the trader's maximum", () => {
        expect(checkLiveGrid(liveGrid({ leverage: "11" }), context())).toEqual({
            ok: false,
            reason: "live-not-ready:leverage-above-limit",
        });
    });

    it("refuses while no exchange account executes (decision 3)", () => {
        expect(checkLiveGrid(liveGrid(), context({ executing: null }))).toEqual({
            ok: false,
            reason: "account_unavailable",
        });
    });

    it("never binds at a trigger fire: a stored binding must name the executing account", () => {
        const triggered = (boundAccountId?: string) =>
            checkLiveGrid(liveGrid(), context({ bind: false, boundAccountId }));

        expect(triggered("acc-1")).toEqual({ ok: true, accountId: "acc-1" });
        expect(triggered("acc-2")).toEqual({ ok: false, reason: "account_unavailable" });
        expect(triggered(undefined)).toEqual({ ok: false, reason: "account_unavailable" });
    });

    it("refuses an account on any other venue by name (decision 3)", () => {
        expect(checkLiveGrid(liveGrid(), context({ executing: { id: "acc-1", venue: "bitget" } }))).toEqual({
            ok: false,
            reason: "live-venue-unsupported",
        });
    });

    it("refuses while the confirmation policy would ask per order the run needs (decision 11)", () => {
        for (const action of ["place-order", "cancel-order", "close-position"] as const) {
            const policy = { "place-order": false, "cancel-order": false, "close-position": false, [action]: true };

            expect(checkLiveGrid(liveGrid(), context({ policy })), action).toEqual({
                ok: false,
                reason: "live-confirmation-per-order",
            });
        }
    });

    it("refuses when the venue's settings for the symbol are unknown (decision 7)", () => {
        expect(checkLiveGrid(liveGrid(), context({ venue: null }))).toEqual({
            ok: false,
            reason: "live-venue-settings-unknown",
        });
    });

    it("refuses a symbol not in isolated margin, and changes nothing (decision 7)", () => {
        const venue = { marginMode: "CROSS", leverage: new Decimal(5), positionMode: "ONE_WAY" } as const;

        expect(checkLiveGrid(liveGrid(), context({ venue }))).toEqual({
            ok: false,
            reason: "live-margin-not-isolated",
        });
    });

    it("refuses when the account's symbol leverage differs from the grid's (decision 7)", () => {
        const venue = { marginMode: "ISOLATION", leverage: new Decimal(10), positionMode: "ONE_WAY" } as const;

        expect(checkLiveGrid(liveGrid(), context({ venue }))).toEqual({
            ok: false,
            reason: "live-leverage-mismatch",
        });
        // Equal values spelled differently are the same leverage.
        const same = { ...venue, leverage: new Decimal("5.0") };
        expect(checkLiveGrid(liveGrid(), context({ venue: same }))).toMatchObject({ ok: true });
    });

    it("refuses a neutral grid unless the account is in hedge mode (decision 7)", () => {
        const neutral = liveGrid({ side: "neutral" });
        const hedge = { marginMode: "ISOLATION", leverage: new Decimal(5), positionMode: "HEDGE" } as const;

        expect(checkLiveGrid(neutral, context())).toEqual({ ok: false, reason: "live-hedge-mode-required" });
        expect(checkLiveGrid(neutral, context({ venue: hedge }))).toMatchObject({ ok: true });
    });

    it("refuses a paper grid: it has nothing to check here", () => {
        expect(checkLiveGrid(paperGrid(), context())).toEqual({ ok: false, reason: "not-a-live-grid" });
    });
});
