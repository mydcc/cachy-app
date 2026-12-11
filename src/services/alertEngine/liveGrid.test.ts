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
import type { OrderIntent } from "../orderGate";
import type { GridRuntimeRecord } from "./gridStore";
import {
  liveGridHeldSides,
    checkLiveGrid,
    createLiveGridAdmission,
    deriveLiveGrid,
    type LiveGridAdmissionPorts,
    type LiveGridContext,
} from "./liveGrid";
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
        paperEnabled: false,
        executing: { id: "acc-1", venue: "bitunix" },
        bind: true,
        policy: { "place-order": false, "cancel-order": false },
        venue: { marginMode: "ISOLATION", leverage: new Decimal(5), positionMode: "HEDGE" },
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

    it("keeps a model's authorship on the copy", () => {
        const paper = paperGrid({
            provenance: { source: "model", model: "m-1", created_at_ms: 1 },
        });

        const live = deriveLiveGrid(paper, { id: "live-1", nowMs: 99, paperHash: "a".repeat(64) });

        expect(live.provenance).toEqual({
            source: "model",
            model: "m-1",
            created_at_ms: 99,
            derived_from_hash: "a".repeat(64),
        });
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

    it("never moves a grid to another account: the trader's own start keeps the stored binding", () => {
        const confirmed = (boundAccountId?: string) =>
            checkLiveGrid(liveGrid(), context({ bind: true, boundAccountId }));

        expect(confirmed(undefined)).toEqual({ ok: true, accountId: "acc-1" });
        expect(confirmed("acc-1")).toEqual({ ok: true, accountId: "acc-1" });
        expect(confirmed("acc-2")).toEqual({ ok: false, reason: "account_unavailable" });
    });

    it("refuses a grid that would open through the market at its start (decision 9, review 3 R5)", () => {
        expect(checkLiveGrid(liveGrid({ open_on_start: true }), context())).toEqual({
            ok: false,
            reason: "live-open-on-start-unsupported",
        });
    });

    it("refuses an account on any other venue by name (decision 3)", () => {
        expect(checkLiveGrid(liveGrid(), context({ executing: { id: "acc-1", venue: "bitget" } }))).toEqual({
            ok: false,
            reason: "live-venue-unsupported",
        });
    });

    it("refuses while the confirmation policy would ask per order the run needs (decision 11)", () => {
        for (const action of ["place-order", "cancel-order"] as const) {
            const policy = { "place-order": false, "cancel-order": false, [action]: true };

            expect(checkLiveGrid(liveGrid(), context({ policy })), action).toEqual({
                ok: false,
                reason: "live-confirmation-per-order",
            });
        }
    });

    it("refuses while paper is on, whatever the port says (decision 3)", () => {
        // The runtime binds live accounts only while paper is off; a port that
        // named one anyway must not start a grid that would trade the paper book.
        expect(checkLiveGrid(liveGrid(), context({ paperEnabled: true }))).toEqual({
            ok: false,
            reason: "account_unavailable",
        });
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
        const venue = { marginMode: "ISOLATION", leverage: new Decimal(10), positionMode: "HEDGE" } as const;

        expect(checkLiveGrid(liveGrid(), context({ venue }))).toEqual({
            ok: false,
            reason: "live-leverage-mismatch",
        });
        // Equal values spelled differently are the same leverage.
        const same = { ...venue, leverage: new Decimal("5.0") };
        expect(checkLiveGrid(liveGrid(), context({ venue: same }))).toMatchObject({ ok: true });
    });

    it("refuses every live grid unless the account is in hedge mode (decision 7)", () => {
        const oneWay = { marginMode: "ISOLATION", leverage: new Decimal(5), positionMode: "ONE_WAY" } as const;

        for (const side of ["long", "short", "neutral"] as const) {
            expect(checkLiveGrid(liveGrid({ side }), context({ venue: oneWay }))).toEqual({
                ok: false,
                reason: "live-hedge-mode-required",
            });
        }
    });

    it("refuses a paper grid: it has nothing to check here", () => {
        expect(checkLiveGrid(paperGrid(), context())).toEqual({ ok: false, reason: "not-a-live-grid" });
    });
});

describe("ADR-0031 decision 4 — admitting a live grid's order at the gate", () => {
    function intent(kind: "grid" | "reduce" | "open", overrides: Partial<OrderIntent> = {}): OrderIntent {
        return {
            kind,
            endpoint: "/api/orders",
            payload: {},
            origin: "bot",
            attribution: { botId: "live-1", ruleId: "live-1", strategyHash: "ab".repeat(32) },
            displayed: { provider: "bitunix", accountFingerprint: "fp", accountId: "acc-1", paperMode: false },
            ...overrides,
        } as OrderIntent;
    }

    function admission(overrides: Partial<LiveGridAdmissionPorts> = {}) {
        const record: GridRuntimeRecord = { status: "active", liveAccountId: "acc-1" };
        return createLiveGridAdmission({
            grid: (id) => (id === "live-1" ? liveGrid() : id === "paper-1" ? paperGrid() : undefined),
            record: () => record,
            limits: readyLimits,
            otherLiveBudgets: () => new Decimal(0),
            executingAccount: () => ({ id: "acc-1", venue: "bitunix" }),
            ...overrides,
        });
    }

    it("admits the opening and the close of a running live grid on its bound account", () => {
        const admit = admission();

        expect(admit(intent("grid"))).toBe(true);
        expect(admit(intent("reduce"))).toBe(true);
    });

    it("admits no other kind of bot order", () => {
        expect(admission()(intent("open"))).toBe(false);
    });

    it("admits a cancel of a live grid's own order, running or closed (decision 9)", () => {
        const at = (status: GridRuntimeRecord["status"]) =>
            admission({ record: () => ({ status, liveAccountId: "acc-1" }) });

        expect(admission()(intent("cancel"))).toBe(true);
        expect(at("closed")(intent("cancel"))).toBe(true);
        expect(at("armed")(intent("cancel"))).toBe(true);
        expect(admission({ executingAccount: () => ({ id: "acc-2", venue: "bitunix" }) })(intent("cancel"))).toBe(
            false,
        );
    });

    it("admits nothing whose attribution names another rule than its grid", () => {
        expect(
            admission()(
                intent("grid", { attribution: { botId: "live-1", ruleId: "other", strategyHash: "ab".repeat(32) } }),
            ),
        ).toBe(false);
    });

    it("admits nothing for a paper grid, an unknown grid or an order without a bot", () => {
        const admit = admission();
        const attributed = (botId: string) => ({ botId, ruleId: botId, strategyHash: "ab".repeat(32) });

        expect(admit(intent("grid", { attribution: attributed("paper-1") }))).toBe(false);
        expect(admit(intent("grid", { attribution: attributed("nope") }))).toBe(false);
        expect(admit(intent("grid", { attribution: undefined }))).toBe(false);
    });

    it("admits nothing on any account but the bound, executing one", () => {
        const other = (id: string) => ({ ...intent("reduce").displayed, accountId: id });

        expect(admission({ executingAccount: () => ({ id: "acc-2", venue: "bitunix" }) })(intent("reduce"))).toBe(
            false,
        );
        expect(admission({ executingAccount: () => null })(intent("reduce"))).toBe(false);
        expect(admission()(intent("reduce", { displayed: other("acc-2") }))).toBe(false);
        expect(
            admission({ record: () => ({ status: "active", liveAccountId: "acc-2" }) })(intent("reduce")),
        ).toBe(false);
        expect(admission({ record: () => ({ status: "active" }) })(intent("reduce"))).toBe(false);
        expect(admission({ executingAccount: () => ({ id: "acc-1", venue: "bitget" }) })(intent("grid"))).toBe(
            false,
        );
    });

    it("refuses an opening once readiness fails, but lets the run close", () => {
        const admit = admission({ limits: () => ({ ...readyLimits(), enabled: false }) });

        expect(admit(intent("grid"))).toBe(false);
        expect(admit(intent("reduce"))).toBe(true);
    });

    it("checks the opening's budget, total and leverage too (decision 6)", () => {
        const limits = { ...readyLimits(), maxLiveGridBudgetUsdt: new Decimal(500) };
        const budget = admission({ limits: () => limits, otherLiveBudgets: () => new Decimal(600) });

        // The grid's own budget is 1000: above the per-grid limit and over the total.
        expect(budget(intent("grid"))).toBe(false);
        expect(budget(intent("reduce"))).toBe(true);

        const roomy = admission({ limits: () => ({ ...limits, maxLiveGridBudgetUsdt: new Decimal(100000) }) });
        expect(roomy(intent("grid"))).toBe(true);
    });

    it("admits no opening while the other grids' budgets cannot be read, but lets the run close (M7)", () => {
        const blind = admission({ otherLiveBudgets: () => null });

        // Unread is not zero: counting it as nothing would let this grid
        // open past the total the trader set.
        expect(blind(intent("grid"))).toBe(false);
        expect(blind(intent("reduce"))).toBe(true);
    });

    it("opens only while the run is active and closes only while it runs", () => {
        const at = (status: GridRuntimeRecord["status"]) =>
            admission({ record: () => ({ status, liveAccountId: "acc-1" }) });

        expect(at("paused")(intent("grid"))).toBe(false);
        expect(at("paused")(intent("reduce"))).toBe(true);
        expect(at("stopping")(intent("reduce"))).toBe(true);
        for (const idle of ["armed", "waiting", "closed"] as const) {
            expect(at(idle)(intent("reduce")), idle).toBe(false);
        }
    });

    it("fails closed when the store cannot be read", () => {
        const admit = admission({
            record: () => {
                throw new Error("unreadable");
            },
        });

        expect(admit(intent("reduce"))).toBe(false);
    });
});

describe("FEAT-0879 review 2, N3 — the sides running live grids hold", () => {
  const grid = (id: string, side: "long" | "short" | "neutral", level = "send") =>
    ({ id, symbol: " btcusdt ", side, consequence_level: level }) as unknown as GridDocument;
  const running = (account: string, status = "active") =>
    ({ status, liveAccountId: account }) as unknown as GridRuntimeRecord;

  it("names both sides of a neutral grid and one side of a long", () => {
    const held = liveGridHeldSides(
      [grid("n", "neutral"), grid("l", "long")],
      { n: running("acc-1"), l: running("acc-1") },
      "acc-1",
    );

    expect([...held].sort()).toEqual(["BTCUSDT:long", "BTCUSDT:short"]);
  });

  it("leaves out a grid on another account, a stopped one and a paper one", () => {
    const held = liveGridHeldSides(
      [grid("a", "long"), grid("b", "short"), grid("c", "long", "simulate")],
      { a: running("acc-2"), b: running("acc-1", "stopped"), c: running("acc-1") },
      "acc-1",
    );

    expect([...held]).toEqual([]);
  });
});
