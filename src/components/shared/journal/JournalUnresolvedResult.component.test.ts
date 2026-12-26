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

/**
 * BUG-1047 — the exchange named no result for a closed synced position: the
 * trader books it in the trade's details, and only a result settles the mark.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mount, unmount, flushSync } from "svelte";
import { Decimal } from "decimal.js";
import type { JournalEntry } from "../../../stores/types";

vi.mock("../../../services/dataRepairService", () => ({
    dataRepairService: {
        getRepairDiagnostic: () => ({ atr: { status: "pending" }, mfeMae: { status: "pending" } }),
    },
}));
vi.mock("../../../locales/i18n", () => {
    const store = <T>(value: T) => ({
        subscribe: (run: (v: T) => void) => {
            run(value);
            return () => {};
        },
    });
    return { _: store((key: string) => key), locale: store("en") };
});

import TradeDetailDrawer from "./TradeDetailDrawer.svelte";

const NOW = Date.parse("2026-12-26T18:00:00.000Z");
const MARKED = "2026-12-26T17:00:00.000Z";
const marked = (over: Partial<JournalEntry> = {}) =>
    ({
        id: "t-1",
        date: "2026-12-24T10:00:00.000Z",
        symbol: "BTCUSDT",
        tradeType: "long",
        status: "Open",
        entryPrice: new Decimal(50000),
        stopLossPrice: new Decimal(0),
        totalNetProfit: new Decimal(7),
        totalFees: new Decimal(0),
        notes: "",
        targets: [],
        calculatedTpDetails: [],
        isManual: false,
        unresolvedSince: MARKED,
        ...over,
    }) as JournalEntry;

describe("BUG-1047 — entering the result the exchange did not name", () => {
    let host: HTMLDivElement;
    let mounted: ReturnType<typeof mount> | null = null;
    const onUpdateTrade = vi.fn();

    beforeEach(() => {
        vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
        onUpdateTrade.mockClear();
        host = document.createElement("div");
        document.body.appendChild(host);
    });
    afterEach(() => {
        if (mounted) unmount(mounted);
        mounted = null;
        host.remove();
        vi.useRealTimers();
    });

    function render(trade: JournalEntry) {
        mounted = mount(TradeDetailDrawer, { target: host, props: { trade, isOpen: true, onClose: vi.fn(), onUpdateTrade } });
        flushSync();
    }
    const button = () => host.querySelector<HTMLButtonElement>('[data-testid="journal-unresolved-book"]')!;
    function enter(amount: string, day?: string) {
        const type = (id: string, value: string) => {
            const input = host.querySelector<HTMLInputElement>(`#${id}`)!;
            input.value = value;
            input.dispatchEvent(new Event("input", { bubbles: true }));
        };
        type("journal-unresolved-amount", amount);
        if (day !== undefined) type("journal-unresolved-day", day);
        flushSync();
    }
    const submit = () => {
        host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
        flushSync();
    };

    it("asks for a result instead of a status, and only on a marked trade", () => {
        render(marked());
        expect(button()).not.toBeNull();
        expect(host.querySelector('[data-testid="trade-detail-status"]')).toBeNull();
        unmount(mounted!);
        mounted = null;

        render(marked({ unresolvedSince: undefined }));
        expect(button()).toBeNull();
        expect(host.querySelector('[data-testid="trade-detail-status"]')).not.toBeNull();
    });

    it.each([
        ["-12,50", "-12.5", "Lost"],
        ["8.25", "8.25", "Won"],
        ["0", "0", "Won"],
    ])("books %s as the result of the day it was marked", (typed, amount, status) => {
        render(marked());
        enter(typed);
        submit();

        expect(onUpdateTrade).toHaveBeenCalledTimes(1);
        const [id, saved] = onUpdateTrade.mock.calls[0];
        expect(id).toBe("t-1");
        expect(String(saved.totalNetProfit)).toBe(amount);
        expect(saved).toMatchObject({ status, exitDate: MARKED, date: MARKED, entryDate: "2026-12-24T10:00:00.000Z" });
        // The mark is dropped, not left out: the update is merged into the entry.
        expect(Object.keys(saved)).toContain("unresolvedSince");
        expect(saved.unresolvedSince).toBeUndefined();
    });

    it("shows the amount it understood before it books it", () => {
        render(marked());
        enter("-1.200");
        expect(button().textContent).toContain("-1.2 USDT");
    });

    it("books an earlier day where the trader names one", () => {
        render(marked());
        enter("-5", "2026-12-25");
        submit();
        expect(onUpdateTrade.mock.calls[0][1].exitDate.slice(0, 10)).toBe("2026-12-25");
    });

    it.each([
        ["nothing", "", undefined],
        ["a grouped number", "1.200,50", undefined],
        ["text", "loss", undefined],
        ["a day before it opened", "-5", "2026-12-23"],
        ["a day after the mark", "-5", "2026-12-27"],
        ["no day", "-5", ""],
    ])("books nothing for %s", (_case, amount, day) => {
        render(marked());
        enter(amount, day);
        expect(button().disabled).toBe(true);
        submit();
        expect(onUpdateTrade).not.toHaveBeenCalled();
    });

    it("can be settled when the mark carries no readable date", () => {
        render(marked({ unresolvedSince: "someday" }));
        enter("-5");
        submit();
        expect(onUpdateTrade.mock.calls[0][1].exitDate).toBe(new Date(NOW).toISOString());
    });
});
