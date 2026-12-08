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

/** BUG-0916 — the grid editor reads the fees of the account the grid trades on. */

import { afterEach, describe, expect, it, vi } from "vitest";
import { Decimal } from "decimal.js";

const backtestGridOnCache = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => ({ ok: false, reason: "stub" })));

vi.mock("../services/alertEngine/gridBacktestOnCache", async (original) => ({
    ...(await original<object>()),
    backtestGridOnCache,
}));

import type { GridDocument } from "../lib/rules/types";
import { gridRuntime } from "../services/alertEngine/gridRuntime";
import { gridEditorContext } from "./alerts.svelte";
import { paperState } from "./paperTrading.svelte";
import { settingsState } from "./settings.svelte";
import { tradeState } from "./trade.svelte";

const grid = (consequence_level: "simulate" | "send") =>
    ({ symbol: "BTCUSDT", timeframe: "1h", consequence_level }) as GridDocument;

describe("BUG-0916 — the grid editor's fee rates", () => {
    afterEach(() => {
        tradeState.remoteMakerFee = undefined;
        tradeState.remoteTakerFee = undefined;
        backtestGridOnCache.mockClear();
    });

    const paper = (role: "maker" | "taker") => paperState.numeric(`${role}FeeBps`).div(10_000).toString();

    it("gives a live grid the venue's taker rate and a paper grid the paper setting", () => {
        tradeState.remoteTakerFee = new Decimal("0.09");

        expect(gridEditorContext.feeRate(true).toString()).toBe("0.0009");
        expect(gridEditorContext.feeRate(false).toString()).toBe(paper("taker"));
    });

    it("falls back to the trader's Bitunix setting of the same role", () => {
        const before = settingsState.feeRates;
        settingsState.feeRates = { ...before, bitunix: { ...before.bitunix, maker: "0.011", taker: "0.044" } };
        try {
            expect(gridEditorContext.makerFeeRate(true).toString()).toBe("0.00011");
            expect(gridEditorContext.feeRate(true).toString()).toBe("0.00044");
        } finally {
            settingsState.feeRates = before;
        }
    });

    it("judges a live grid against the book that counts an owed read — BUG-0918", () => {
        const owed = { executingAccount: null, positions: [], orders: [], bookUnreadable: true };
        const read = vi.spyOn(gridRuntime, "liveEditBook").mockReturnValue(owed);

        try {
            expect(gridEditorContext.book(true)).toBe(owed);
        } finally {
            read.mockRestore();
        }
    });

    it("never judges a live grid against the paper book — BUG-0918", () => {
        expect(gridEditorContext.book(true)).toMatchObject({ executingAccount: null, bookUnreadable: true });
    });

    it.each(["send", "simulate"] as const)("backtests a %s grid with its own account's fees", async (level) => {
        tradeState.remoteMakerFee = new Decimal("0.03");
        tradeState.remoteTakerFee = new Decimal("0.09");

        await gridEditorContext.backtest!(grid(level));

        const input = backtestGridOnCache.mock.calls[0][1] as { makerFeeRate: Decimal; takerFeeRate: Decimal };
        expect(input.makerFeeRate.toString()).toBe(level === "send" ? "0.0003" : paper("maker"));
        expect(input.takerFeeRate.toString()).toBe(level === "send" ? "0.0009" : paper("taker"));
    });
});
