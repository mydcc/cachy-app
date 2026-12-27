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
vi.mock("../../services/exchange", () => ({
    activeExchange: () => ({ trading: { fetchTpSlOrders } }),
    isExchangeUnsupportedError: () => false,
}));
vi.mock("../../services/orderGate", () => ({ OrderRefusedError: class extends Error {} }));
vi.mock("../../stores/tpsl.svelte", () => ({
    tpSlState: { orders: [], error: null, ensureFresh: vi.fn(async () => undefined), invalidate: vi.fn() },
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
