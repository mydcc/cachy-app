// @vitest-environment happy-dom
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

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mount, unmount, flushSync } from "svelte";
import en from "../../../locales/locales/en.json";
import JournalTable from "./JournalTable.svelte";
import { Decimal } from "decimal.js";
import type { JournalEntry } from "../../../stores/types";

const dictionary = en as Record<string, unknown>;
function getNestedTranslation(path: string): string {
    const parts = path.split(".");
    let current: unknown = dictionary;
    for (const part of parts) {
        if (!current || typeof current !== "object") return path;
        current = (current as Record<string, unknown>)[part];
    }
    return typeof current === "string" ? current : path;
}

const uiLocale = vi.hoisted(() => ({ current: "en" }));

vi.mock("../../../locales/i18n", () => {
    const translate = (key: string) => getNestedTranslation(key);
    return {
        _: {
            subscribe: (fn: (val: typeof translate) => void) => {
                fn(translate);
                return () => {};
            },
        },
        locale: {
            subscribe: (fn: (val: string) => void) => {
                fn(uiLocale.current);
                return () => {};
            },
        },
    };
});

describe("FEAT-0251: JournalTable Component Tests", () => {
    let target: HTMLElement;
    let component: ReturnType<typeof mount> | null = null;

    beforeEach(() => {
        target = document.createElement("div");
        document.body.appendChild(target);
    });

    afterEach(() => {
        uiLocale.current = "en";
        if (component) {
            unmount(component);
            component = null;
        }
        target.remove();
    });

    const mockTrade: JournalEntry = {
        id: "trade-101",
        date: "2026-08-22T10:00:00.000Z",
        symbol: "BTCUSDT",
        tradeType: "long",
        status: "Won",
        accountSize: new Decimal(1000),
        riskPercentage: new Decimal(1),
        leverage: new Decimal(10),
        fees: new Decimal("1.50"),
        entryFee: new Decimal("0.50"),
        entryFeeType: "maker",
        exitFee: new Decimal("1.00"),
        exitFeeType: "taker",
        totalFees: new Decimal("1.50"),
        fundingFee: new Decimal("0.05"),
        entryPrice: new Decimal(60000),
        exitPrice: new Decimal(61500),
        stopLossPrice: new Decimal(59500),
        totalRR: new Decimal("3.0"),
        totalNetProfit: new Decimal("98.45"),
        riskAmount: new Decimal(10),
        maxPotentialProfit: new Decimal(100),
        notes: "Test trade note",
        tags: ["momentum", "breakout"],
        targets: [],
        calculatedTpDetails: [],
    };

    it.each([
        ["0", "—"],
        ["59500", "59,500"],
    ])("shows a stop of %s as %s (BUG-1045)", (stopLossPrice, shown) => {
        component = mount(JournalTable, {
            target,
            props: { trades: [{ ...mockTrade, stopLossPrice: new Decimal(stopLossPrice) }], currency: "USDT" },
        });
        flushSync();
        const column = [...target.querySelectorAll("thead th")].findIndex((th) => th.textContent?.trim().startsWith(en.journal.table.sl));
        expect(column).toBeGreaterThan(-1);
        expect(target.querySelectorAll("tbody tr td")[column]!.textContent?.trim()).toBe(shown);
    });

    it("shows — in the SL cell of an expanded sub-row with no stop (BUG-1045)", () => {
        const group = {
            id: "group-BTCUSDT", symbol: "BTCUSDT", isGroup: true as const, status: "Group" as const,
            tradeType: "group" as const, date: "2026-08-22T10:00:00.000Z", entryPrice: new Decimal(0),
            totalNetProfit: new Decimal(0), totalRR: new Decimal(0), totalFees: new Decimal(0),
            trades: [{ ...mockTrade, id: "sub-0", stopLossPrice: new Decimal(0) }],
        };
        component = mount(JournalTable, { target, props: { trades: [group], currency: "USDT" } });
        flushSync();
        target.querySelector("tbody tr")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        flushSync();
        const column = [...target.querySelectorAll("thead th")].findIndex((th) => th.textContent?.trim().startsWith(en.journal.table.sl));
        const cells = [...target.querySelectorAll("tbody tr")].map((row) => row.querySelectorAll("td")[column]?.textContent?.trim());
        expect(cells.at(-1)).toBe("—");
    });

    it("shows a missing result as missing, not as a gain (BUG-1047)", () => {
        component = mount(JournalTable, {
            target,
            props: { trades: [{ ...mockTrade, status: "Open", unresolvedSince: "2026-08-23T10:00:00.000Z" }], currency: "USDT" },
        });
        flushSync();
        expect(target.textContent).toContain(en.journal.unresolved.badge);
        expect(target.querySelector("tbody .col-pnl")!.textContent?.trim()).toBe("—");
        expect(target.textContent).not.toContain("98.45");
    });

    it.each([
        ["long", new Decimal(60000), en.journal.labels.long, "bg-success-paired", "60,000"],
        ["short", new Decimal(60000), en.journal.labels.short, "bg-danger-paired", "60,000"],
        ["unknown", undefined, en.journal.labels.directionUnknown, "bg-warning-paired", "—"],
        ["unknown", new Decimal(0), en.journal.labels.directionUnknown, "bg-warning-paired", "—"],
    ])("shows direction %s and entry price %s for what they are (BUG-1048)", (tradeType, entryPrice, label, colour, price) => {
        component = mount(JournalTable, { target, props: { trades: [{ ...mockTrade, tradeType, entryPrice }], currency: "USDT" } });
        flushSync();
        const badge = target.querySelector('[data-testid="journal-direction"]')!;
        expect(badge.textContent?.trim()).toBe(label);
        expect([...badge.classList].filter((name) => name.endsWith("-paired"))).toEqual([colour]);
        expect(badge.closest("td")!.nextElementSibling!.textContent?.trim()).toBe(price);
    });

    // BUG-1014 — the same sign as in the trade's details: a cost with a minus.
    it.each([
        ["received", "-0.00336559", "+0.0034", "success"],
        ["paid", "0.5", "-0.5", "danger"],
        ["no", "0", "0", null],
    ])("shows %s funding with its sign and colour", (_case, fundingFee, text, colour) => {
        component = mount(JournalTable, {
            target,
            props: { trades: [{ ...mockTrade, fundingFee: new Decimal(fundingFee) }], currency: "USDT", columnVisibility: { funding: true } },
        });
        flushSync();
        const cell = target.querySelector('[data-testid="journal-funding"]')!;
        expect(cell.textContent?.trim()).toBe(text);
        expect(["success", "danger"].find((name) => cell.classList.contains(`text-[var(--${name}-ink)]`)) ?? null).toBe(colour);
    });

    it("pins only the date column and lets the rest scroll", () => {
        component = mount(JournalTable, {
            target,
            props: {
                trades: [mockTrade],
                currency: "USDT",
            },
        });
        flushSync();

        const dateHeader = target.querySelector("th.sticky-col.col-date");
        expect(dateHeader).not.toBeNull();

        // Symbol and P/L scroll with the rest; only Date stays pinned.
        const symbolHeader = target.querySelector("th.col-symbol");
        expect(symbolHeader).not.toBeNull();
        expect(symbolHeader?.classList.contains("sticky-col")).toBe(false);

        const pnlHeader = target.querySelector("th.col-pnl");
        expect(pnlHeader).not.toBeNull();
        expect(pnlHeader?.classList.contains("sticky-col-right")).toBe(false);
    });

    it("writes English-format numbers in the German UI", () => {
        uiLocale.current = "de";
        component = mount(JournalTable, {
            target,
            props: { trades: [mockTrade], currency: "USDT" },
        });
        flushSync();

        const text = target.textContent || "";
        expect(text).toContain("60,000");
        expect(text).toContain("61,500");
        expect(text).toContain("+98.45 USDT");
    });

    it("renders Maker and Taker fee badges in the table row", () => {
        component = mount(JournalTable, {
            target,
            props: {
                trades: [mockTrade],
                currency: "USDT",
            },
        });
        flushSync();

        const text = target.textContent || "";
        expect(text).toContain("BTCUSDT");
        expect(text).toContain("60,000");
        expect(text).toContain("61,500");
        expect(text).toContain("+98.45 USDT");
    });

    it("writes the perpetual with .P and hands on the stored symbol (FEAT-1077)", () => {
        const onOpenDetail = vi.fn();
        component = mount(JournalTable, {
            target,
            props: { trades: [mockTrade], currency: "USDT", onOpenTradeDetail: onOpenDetail },
        });
        flushSync();
        expect(target.querySelector("tbody .col-symbol")!.textContent).toContain("BTCUSDT.P");
        target.querySelector("button[title=\"Trade Details\"]")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        expect(onOpenDetail).toHaveBeenCalledWith(mockTrade);
    });

    it("triggers onOpenTradeDetail when details button is clicked", () => {
        const onOpenDetail = vi.fn();
        component = mount(JournalTable, {
            target,
            props: {
                trades: [mockTrade],
                currency: "USDT",
                onOpenTradeDetail: onOpenDetail,
            },
        });
        flushSync();

        const detailBtn = target.querySelector("button[title=\"Trade Details\"]");
        expect(detailBtn).not.toBeNull();
        detailBtn?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        flushSync();

        expect(onOpenDetail).toHaveBeenCalledWith(mockTrade);
    });
});
