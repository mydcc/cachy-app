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
import { calculatePerformanceStats } from "../../../lib/calculators/stats";
import type { JournalEntry } from "../../../stores/types";
import { CONSTANTS } from "../../../lib/constants";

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

// BUG-1055 — the live grids the form sees; none unless a test sets them.
const gridStore = vi.hoisted(() => ({ grids: [] as unknown[], states: {} as Record<string, unknown> }));
vi.mock("../../../services/alertEngine/gridStore", async (original) => ({
    ...(await original<object>()),
    readGrids: () => gridStore.grids,
    readGridStates: () => gridStore.states,
}));

import TradeDetailDrawer from "./TradeDetailDrawer.svelte";
import { GRID_STATE_STORAGE_KEY, writeGridState } from "../../../services/alertEngine/gridStore";
import { journalState } from "../../../stores/journal.svelte";
import { modalState } from "../../../stores/modal.svelte";
import { windowManager } from "../../../lib/windows/WindowManager.svelte";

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
    const onClose = vi.fn();

    beforeEach(() => {
        vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
        onUpdateTrade.mockClear();
        onClose.mockClear();
        host = document.createElement("div");
        document.body.appendChild(host);
    });
    afterEach(() => {
        if (mounted) unmount(mounted);
        mounted = null;
        host.remove();
        journalState.entries = [];
        vi.useRealTimers();
    });

    function render(trade: JournalEntry) {
        mounted = mount(TradeDetailDrawer, { target: host, props: { trade, isOpen: true, onClose, onUpdateTrade } });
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
        button().click();
        flushSync();
    };

    // BUG-1014 — an older version stored the venue's funding sign, and the funding among the fees.
    it.each([
        ["an entry from an older version", { totalFees: new Decimal("0.5"), fundingFee: new Decimal("0.5") }],
        ["an entry of this version", { totalFees: new Decimal(0), fundingFee: new Decimal("-0.5"), resultIsNet: true }],
    ])("books received funding as income on %s", (_case, over) => {
        render(marked(over));
        enter("-12.5");
        submit();

        const saved = { ...marked(over), ...onUpdateTrade.mock.calls[0][1] };
        expect([saved.totalNetProfit, saved.totalFees, saved.fundingFee, saved.resultIsNet].map(String)).toEqual(["-12.5", "0", "-0.5", "true"]);
    });

    it.each([
        ["long", "journal.unresolved.explain", "journal.labels.long"],
        ["short", "journal.unresolved.explain", "journal.labels.short"],
        ["unknown", "journal.unresolved.explainDirection", "journal.labels.directionUnknown"],
    ])("says why the result is missing for direction %s (BUG-1048)", (tradeType, text, badge) => {
        render(marked({ tradeType, entryPrice: undefined }));
        expect(host.querySelector('[data-testid="journal-unresolved"] p')?.textContent).toBe(text);
        expect(host.querySelector('[data-testid="trade-detail-direction"]')?.textContent?.trim()).toBe(badge);
    });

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

    it.each([
        ["-1200", "-1,200"],
        ["\u221212.5", "-12.5"],
        ["-0.125", "-0.125"],
        ["-1.2345", "-1.2345"],
        ["-0.001", "-0.001"],
    ])("shows how it understood %s before it books it", (typed, shown) => {
        render(marked());
        enter(typed);
        expect(button().disabled).toBe(false);
        expect(button().textContent).toContain(`${shown} USDT`);
    });

    it("takes no result while a grid has the position open, and warns beside results of a grid", () => {
        const row = marked({ id: "g-1", origin: "bot", isManual: true, venuePositionId: "POS-1", unresolvedSince: undefined });
        journalState.entries = [row];
        render(marked({ tradeId: "POS-1" }));
        expect(host.querySelector('[data-testid="journal-unresolved-grid"]')).not.toBeNull();
        expect(button()).toBeNull();

        const close = { ...row, id: "g-2", status: "Lost" as const, exitOrigin: "bot" as const, totalNetProfit: new Decimal(-20) };
        journalState.entries = [{ ...row, status: "Closed", resultInCloseRow: true }, close];
        flushSync();
        const hint = () => host.querySelector('[data-testid="journal-unresolved-grid-maybe"]');
        expect(button()).not.toBeNull();
        expect(hint()).not.toBeNull();

        journalState.entries = [];
        flushSync();
        expect(button()).not.toBeNull();
        expect(hint()).toBeNull();
    });

    // It would be shown as 0, which means something else beside a grid.
    it("takes no more places than it can show", () => {
        render(marked());
        enter(`0.${"0".repeat(19)}1`);
        expect(button().disabled).toBe(false);
        expect(button().textContent).toContain(`0.${"0".repeat(19)}1 USDT`);
        enter(`0.${"0".repeat(20)}1`);
        expect(button().disabled).toBe(true);
    });

    const gridClose = (entry: JournalEntry): JournalEntry => ({
        ...entry, id: "g-1", origin: "bot", isManual: true, unresolvedSince: undefined, venuePositionId: "POS-1",
        status: "Lost", exitOrigin: "bot", totalNetProfit: new Decimal(-20),
    });

    // Beside a grid's results a 0 says that the grid booked it all; elsewhere it is a result.
    it.each([
        ["unknown", true, "0", { status: "Closed", counted: 1, fees: "0" }],
        ["unknown", true, "-5", { status: "Lost", counted: 2, fees: "1" }],
        ["unknown", false, "0", { status: "Won", counted: 2, fees: "1" }],
        ["long", true, "0", { status: "Closed", counted: 1, fees: "0" }],
        ["short", true, "0", { status: "Closed", counted: 1, fees: "0" }],
        ["short", false, "0", { status: "Won", counted: 2, fees: "1" }],
    ])("counts a trade once: direction %s, beside a grid %s, entered %s (BUG-1048)", (tradeType, besideGrid, amount, expected) => {
        const entry = marked({ tradeId: "POS-1", tradeType, totalFees: new Decimal(1), entryFee: new Decimal(1), resultIsNet: true });
        const close = gridClose(entry);
        journalState.entries = besideGrid ? [close] : [];
        render(entry);
        enter(amount);
        submit();

        const saved = { ...entry, ...onUpdateTrade.mock.calls[0][1] } as JournalEntry;
        expect(saved).toMatchObject({ status: expected.status, exitDate: MARKED });
        expect(saved.unresolvedSince).toBeUndefined();
        expect([String(saved.totalNetProfit), String(saved.totalFees)]).toEqual([amount, expected.fees]);
        expect(calculatePerformanceStats([close, saved])!.totalTrades).toBe(expected.counted);
    });

    it.each([
        ["long", "journal.unresolved.maybeInGrid"],
        ["short", "journal.unresolved.maybeInGrid"],
        ["unknown", "journal.unresolved.maybeInGridDirection"],
    ])("says what to do beside a grid's results for direction %s (BUG-1048)", (tradeType, text) => {
        const entry = marked({ tradeId: "POS-1", tradeType });
        render(entry);
        journalState.entries = [gridClose(entry)];
        flushSync();
        expect(host.querySelector('[data-testid="journal-unresolved-grid-maybe"]')?.textContent?.trim()).toBe(text);
        // The other text asks for the exchange's whole result, which would count the grid's part twice.
        expect(host.querySelector('[data-testid="journal-unresolved"] p')?.textContent).toBe("journal.unresolved.explainGrid");
    });

    describe("BUG-1055 — a live grid may still book it", () => {
        const RUNNING = { status: "active", liveAccountId: "a-1", startedAt: Date.parse("2026-12-24T09:00:00.000Z") };
        const useGrid = (state: Record<string, unknown> = {}, grid: Record<string, unknown> = {}) => {
            gridStore.grids = [{ id: "g-1", symbol: "BTCUSDT", side: "long", consequence_level: "send", ...grid }];
            gridStore.states = { "g-1": { ...RUNNING, ...state } };
        };
        const show = (over: Partial<JournalEntry> = {}) => render(marked({ tradeId: "POS-1", accountId: "a-1", ...over }));
        const warning = () => host.querySelector('[data-testid="journal-unresolved-grid-running"]');
        const changedIn = (tab: string) => {
            if (tab === "another") window.dispatchEvent(new Event("storage"));
            else writeGridState("g-1", { status: "active" } as never);
            flushSync();
        };
        afterEach(() => {
            gridStore.grids = [];
            gridStore.states = {};
            localStorage.removeItem(CONSTANTS.LOCAL_STORAGE_LIVE_GRID_FILL_MARKS_KEY);
            localStorage.removeItem(GRID_STATE_STORAGE_KEY);
        });

        // The grid's own row would come on top of what the trader enters now.
        it.each<[string, Record<string, unknown>, Record<string, unknown>, Partial<JournalEntry>, boolean]>([
            ["runs", {}, {}, {}, true],
            ["runs, the direction unknown", {}, {}, { tradeType: "unknown" }, true],
            ["runs, the entry's account unknown", {}, {}, { accountId: undefined }, true],
            ["holds the other side", {}, {}, { tradeType: "short" }, false],
            ["trades another symbol", {}, { symbol: "ETHUSDT" }, {}, false],
            ["runs on another account", { liveAccountId: "a-2" }, {}, {}, false],
            ["started after it opened", { startedAt: Date.parse("2026-12-24T10:06:00.000Z") }, {}, {}, false],
        ])("warns about counting twice only where it applies: the grid %s", (_case, state, grid, trade, warns) => {
            useGrid(state, grid);
            show(trade);
            expect(warning()?.textContent?.trim()).toBe(warns ? "journal.unresolved.gridMayBook" : undefined);
            const described = host.querySelector("#journal-unresolved-amount")!.getAttribute("aria-describedby");
            expect(described?.split(" ").includes("journal-unresolved-grid-hint")).toBe(warns);
            // The trader still decides.
            enter("-5");
            expect(button().disabled).toBe(false);
        });

        it("warns when the grids cannot be read", () => {
            gridStore.grids = null as never;
            show();
            expect(warning()).not.toBeNull();
        });

        it("warns while a grid that ended long ago owes the journal a fill", () => {
            useGrid({ status: "closed" });
            const fill = { gridId: "g-1", slotIndex: 0, leg: "open", orderId: "o-1", qty: "0.1", price: "50000", at: 1, cumulative: "0.1" };
            localStorage.setItem(
                CONSTANTS.LOCAL_STORAGE_LIVE_GRID_FILL_MARKS_KEY,
                JSON.stringify({ "o-1": { cum: "0.1", notional: "5000", fee: "0", feeThrough: "0", queued: [fill] } }),
            );
            show();
            expect(warning()).not.toBeNull();
        });

        it.each(["long", "unknown"])("asks for nothing else beside the warning, direction %s", (tradeType) => {
            const texts = () => [...host.querySelectorAll('[data-testid="journal-unresolved"] > p')].map((p) => p.textContent?.trim()).filter(Boolean);
            const entry = marked({ tradeId: "POS-1", accountId: "a-1", tradeType });
            useGrid();
            render(entry);
            expect(texts()).toEqual(["journal.unresolved.explainGrid", "journal.unresolved.gridMayBook"]);
            journalState.entries = [gridClose(entry)];
            flushSync();
            expect(texts()).toEqual(["journal.unresolved.explainGrid", "journal.unresolved.gridMayBook"]);
        });

        it.each(["this", "another"])("warns as soon as a grid starts in %s tab, stops when it is gone, and keeps the input", (tab) => {
            show();
            enter("-5");
            expect(warning()).toBeNull();
            useGrid();
            changedIn(tab);
            expect(warning()).not.toBeNull();
            gridStore.grids = [];
            changedIn(tab);
            expect(warning()).toBeNull();
            expect(host.querySelector<HTMLInputElement>("#journal-unresolved-amount")!.value).toBe("-5");
        });

        it("stops warning once the grid has been over for more than ten minutes", () => {
            vi.useFakeTimers({ now: NOW, toFake: ["Date", "setInterval", "clearInterval"] });
            useGrid({ status: "closed", endedAt: NOW - 60_000 });
            show();
            expect(warning()).not.toBeNull();
            vi.advanceTimersByTime(9 * 60_000);
            flushSync();
            expect(warning()).not.toBeNull();
            vi.advanceTimersByTime(60_000);
            flushSync();
            expect(warning()).toBeNull();
            const timers = vi.getTimerCount();
            unmount(mounted!);
            mounted = null;
            expect(vi.getTimerCount()).toBeLessThan(timers);
        });
    });

    it("shows no amount from while the position was open", () => {
        render(marked());
        expect(host.querySelector('[data-testid="trade-detail-net-pnl"]')!.textContent?.trim()).toBe("—");
    });

    it("books the moment it offered, also after midnight", () => {
        render(marked({ unresolvedSince: "someday" }));
        vi.setSystemTime(NOW + 24 * 3600 * 1000);
        enter("-5");
        submit();
        expect(onUpdateTrade.mock.calls[0][1].exitDate).toBe(new Date(NOW).toISOString());
    });

    it.each(["2026-12-25", "2026-12-24"])("books an earlier day where the trader names one (%s)", (day) => {
        render(marked());
        enter("-5", day);
        submit();
        expect(onUpdateTrade.mock.calls[0][1].exitDate.slice(0, 10)).toBe(day);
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

    // BUG-1028 — one rule for every field: a single point or comma is the decimal sign.
    it.each([
        ["-1.200", "-1.2"],
        ["-12,345", "-12.345"],
        ["\u22125", "-5"],
    ])("reads %s as %s", (typed, booked) => {
        render(marked());
        enter(typed);
        submit();
        expect(String(onUpdateTrade.mock.calls[0][1].totalNetProfit)).toBe(booked);
    });

    it.each(["someday", "0", "12/26/2026"])("can be settled when the mark carries no usable date (%s)", (mark) => {
        render(marked({ unresolvedSince: mark }));
        enter("-5");
        submit();
        expect(onUpdateTrade.mock.calls[0][1].exitDate).toBe(new Date(NOW).toISOString());
    });

    describe("a status set by hand (BUG-1014)", () => {
        const open = (over: Partial<JournalEntry> = {}) => marked({ unresolvedSince: undefined, resultIsNet: true, ...over });
        function choose(status: string) {
            host.querySelector<HTMLButtonElement>('[data-testid="trade-detail-status"]')!.click();
            flushSync();
            const option = [...host.querySelectorAll<HTMLElement>('[role="option"]')].find((o) => o.textContent?.trim() === status);
            expect(option).toBeDefined();
            option!.click();
        }
        async function pick(status: string, answer: boolean | string = true, meanwhile = () => {}) {
            const asked = vi.spyOn(modalState, "show").mockImplementation(async () => {
                meanwhile();
                return answer;
            });
            choose(status);
            // Until the answer has been acted on; earlier, "changed nothing" would always hold.
            await new Promise((r) => setTimeout(r, 0));
            const calls = asked.mock.calls.length;
            asked.mockRestore();
            return calls;
        }

        it("asks before it closes a synced open position", async () => {
            render(open());
            expect(await pick("journal.filterClosed")).toBe(1);
            expect(onUpdateTrade).toHaveBeenCalledWith("t-1", { status: "Closed" });
        });

        it("changes nothing when the trader declines", async () => {
            render(open());
            expect(await pick("journal.filterLost", false)).toBe(1);
            expect(onUpdateTrade).not.toHaveBeenCalled();
        });

        it.each([
            ["marked", { unresolvedSince: MARKED }],
            ["closed", { status: "Won" as const }],
            // The drawer reads the trade it shows; another id is another trade.
            ["replaced", { id: "t-2" }],
        ])("changes nothing on a trade a sync %s while the question stood", async (_case, over) => {
            const trade = open();
            render(trade);
            expect(await pick("journal.filterLost", true, () => Object.assign(trade, over))).toBe(1);
            expect(onUpdateTrade).not.toHaveBeenCalled();
        });

        it.each([
            ["a click beside it", () => host.querySelector<HTMLElement>(".drawer-backdrop")!.click()],
            ["the close button", () => host.querySelector<HTMLElement>("#drawer-close-btn")!.click()],
            ["Escape", () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))],
        ])("takes %s as a no to the question, and closes only after it", async (_case, leave) => {
            const questions = () => windowManager.windows.filter((w) => w.windowType === "dialog").length;
            render(open());
            choose("journal.filterLost");
            expect(questions()).toBe(1);

            leave();
            await new Promise((r) => setTimeout(r, 0));
            expect(questions()).toBe(0);
            expect(onClose).not.toHaveBeenCalled();
            expect(onUpdateTrade).not.toHaveBeenCalled();

            leave();
            expect(onClose).toHaveBeenCalledTimes(1);
        });

        it.each([
            ["a trade of the trader's own", { isManual: true, resultIsNet: undefined }],
            ["a closed synced trade", { status: "Won" as const }],
        ])("does not ask for %s", async (_case, over) => {
            render(open(over));
            expect(await pick("journal.filterLost")).toBe(0);
            expect(onUpdateTrade).toHaveBeenCalledWith("t-1", { status: "Lost" });
        });
    });
});
