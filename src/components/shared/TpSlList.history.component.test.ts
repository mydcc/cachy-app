// @vitest-environment happy-dom
/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "svelte";
import en from "../../locales/locales/en.json";

vi.mock("../../services/logger", () => ({
    logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const fetchTpSlOrders = vi.hoisted(() => vi.fn());
const pending = vi.hoisted(() => [] as unknown[]);
vi.mock("../../services/exchange", () => ({
    activeExchange: () => ({ trading: { fetchTpSlOrders } }),
    isExchangeUnsupportedError: () => false,
}));
vi.mock("../../services/orderGate", () => ({ OrderRefusedError: class extends Error {} }));
vi.mock("../../stores/tpsl.svelte", () => ({
    tpSlState: { orders: pending, error: null, hasStaleSymbols: false, ensureFresh: vi.fn(async () => undefined), invalidate: vi.fn() },
}));
vi.mock("../../stores/settings/activeAccount", () => ({ activeAccountLabel: () => "" }));
vi.mock("./TpSlEditModal.svelte", () => ({ default: () => ({}) }));
vi.mock("../../locales/i18n", async () => {
    const { readable } = await import("svelte/store");
    const lookup = (key: string) =>
        key.split(".").reduce<unknown>((acc, part) => (acc as Record<string, unknown>)?.[part], en) as string;
    return { _: readable((key: string) => lookup(key) ?? key), locale: readable("en") };
});

import TpSlList from "./TpSlList.svelte";
import { TpSlPartialReadError } from "../../services/tpslNormalize";

const status = en.dashboard.tpslManager.status;
const leg = (row: string, planType: "PROFIT" | "LOSS", state: string) => ({
    orderId: `${row}-${planType}`,
    sourceOrderId: row,
    symbol: "BTCUSDT",
    planType,
    triggerPrice: planType === "PROFIT" ? "70000" : "60000",
    status: state,
});

let host: HTMLElement;
let component: ReturnType<typeof mount> | null = null;

beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
});

afterEach(() => {
    if (component) unmount(component);
    component = null;
    host.remove();
});

async function showHistory(orders: unknown[]) {
    fetchTpSlOrders.mockResolvedValue(orders);
    component = mount(TpSlList, { target: host, props: { isActive: true } });
    flushSync();
    Array.from(host.querySelectorAll("button"))
        .find((b) => b.textContent?.trim() === en.dashboard.tpslManager.history)!
        .click();
    await vi.waitFor(() => expect(host.querySelector('[data-testid="tpsl-history-row"]')).not.toBeNull());
    return Array.from(host.querySelectorAll('[data-testid="tpsl-history-row"]'), (row) => row.textContent ?? "");
}

describe("TP/SL history (BUG-1017)", () => {
    it("shows one card per row and does not claim which of two levels filled", async () => {
        const rows = await showHistory([leg("1", "PROFIT", "FILLED"), leg("1", "LOSS", "FILLED")]);

        expect(rows).toHaveLength(1);
        expect(rows[0]).toContain("TP");
        expect(rows[0]).toContain("SL");
        expect(rows[0].split(status.filledUnnamed)).toHaveLength(2);
    });

    it.each([
        ["FILLED", status.filled],
        ["CANCELED", status.canceled],
        ["SYSTEM_CANCELED", status.systemCanceled],
        ["SOMETHING_NEW", "SOMETHING_NEW"],
    ])("says %s in words", async (state, words) => {
        const rows = await showHistory([leg("1", "LOSS", state)]);

        expect(rows[0]).toContain(words);
        if (state === "FILLED") expect(rows[0]).not.toContain(status.filledUnnamed);
    });
});

const tab = (name: string) =>
    Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.trim() === name)!;

describe("TP/SL history rows (BUG-1017)", () => {
    it("keeps two venue rows apart, and groups by orderId where no row id is given", async () => {
        const rows = await showHistory([
            leg("1", "PROFIT", "CANCELED"),
            leg("2", "LOSS", "CANCELED"),
            { orderId: "3", symbol: "ETHUSDT", planType: "LOSS", triggerPrice: "1" },
            { id: "4", symbol: "XRPUSDT", planType: "LOSS", triggerPrice: "1" },
        ]);

        expect(rows).toHaveLength(4);
    });

    it.each([
        ["CANCELED", status.canceled],
        ["SYSTEM_CANCELED", status.systemCanceled],
    ])("says of two levels %s, not that one filled", async (state, words) => {
        const rows = await showHistory([leg("1", "PROFIT", state), leg("1", "LOSS", state)]);

        expect(rows[0]).toContain(words);
        expect(rows[0]).not.toContain(status.filledUnnamed);
    });

    it("shows each level's symbol, price and amount, and the row's date", async () => {
        const ctime = new Date(2026, 2, 4, 5, 6).getTime();
        const rows = await showHistory([
            { ...leg("1", "PROFIT", "CANCELED"), symbol: "ETHUSDT", qty: "11", ctime },
            { ...leg("1", "LOSS", "CANCELED"), symbol: "ETHUSDT", amount: "22" },
            { ...leg("2", "LOSS", "CANCELED"), createTime: new Date(2026, 6, 8, 9, 10).getTime() },
        ]);

        for (const shown of ["ETHUSDT", "70,000", "60,000", "11", "22", "4.3"]) {
            expect(rows[0].replace(/\s+/g, " ")).toContain(shown);
        }
        expect(rows[1]).toContain("8.7");
    });
});

describe("TP/SL history still being read (BUG-1017)", () => {
    const late = leg("9", "LOSS", "FILLED");

    function deferred() {
        let resolve!: (rows: unknown[]) => void;
        let reject!: (e: unknown) => void;
        const promise = new Promise<unknown[]>((res, rej) => {
            resolve = res;
            reject = rej;
        });
        return { promise, resolve, reject };
    }

    async function leaveWhileReading() {
        const read = deferred();
        pending.splice(0, pending.length, { ...leg("5", "LOSS", "NEW"), symbol: "PENDINGUSDT" });
        fetchTpSlOrders.mockReset().mockReturnValue(read.promise);
        component = mount(TpSlList, { target: host, props: { isActive: true } });
        flushSync();
        tab(en.dashboard.tpslManager.history).click();
        flushSync();
        tab(en.dashboard.tpslManager.pending).click();
        flushSync();
        return read;
    }

    const settled = async () => {
        await new Promise((done) => setTimeout(done, 0));
        flushSync();
    };

    function expectOnlyPending() {
        expect(host.textContent).toContain("PENDINGUSDT");
        expect(host.textContent).not.toContain("BTCUSDT");
        expect(host.textContent).not.toContain(en.dashboard.tpslManager.incomplete);
        expect(host.querySelector(".animate-spin")).toBeNull();
    }

    afterEach(() => pending.splice(0, pending.length));

    it("shows the pending plans at once", async () => {
        await leaveWhileReading();
        expectOnlyPending();
    });

    it.each<[string, (read: ReturnType<typeof deferred>) => void]>([
        ["rows", (read) => read.resolve([late])],
        ["a partial read", (read) => read.reject(new TpSlPartialReadError([late] as never, ["BTCUSDT"]))],
        ["an error", (read) => read.reject(new Error("history failed"))],
    ])("lets %s arriving afterwards change nothing", async (_name, answer) => {
        const read = await leaveWhileReading();
        answer(read);
        await settled();

        expectOnlyPending();
        expect(host.textContent).not.toContain("history failed");
    });

    it("lets an older history read neither write nor end the newer one", async () => {
        const first = await leaveWhileReading();
        fetchTpSlOrders.mockReturnValue(deferred().promise);
        tab(en.dashboard.tpslManager.history).click();
        flushSync();
        first.resolve([late]);
        await settled();

        expect(host.querySelector(".animate-spin")).not.toBeNull();
        expect(host.textContent).not.toContain("BTCUSDT");
    });
});
