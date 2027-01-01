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

/** BUG-1060 — the pending list follows the venue without a click. */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mount, unmount, flushSync } from "svelte";
import en from "../../locales/locales/en.json";
import de from "../../locales/locales/de.json";

const locale = vi.hoisted(() => ({ current: "en" as "en" | "de" }));
const fetchOrders = vi.hoisted(() => vi.fn());

vi.mock("../../services/logger", () => ({
    logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("../../services/exchange", () => ({
    activeExchange: () => ({ trading: { fetchTpSlOrders: fetchOrders } }),
    isExchangeUnsupportedError: () => false,
}));
vi.mock("../../stores/settings/activeAccount", () => ({ activeAccountLabel: () => "Main" }));
vi.mock("./TpSlEditModal.svelte", () => ({ default: () => {} }));
vi.mock("../../locales/i18n", async () => {
    const { readable } = await import("svelte/store");
    const translate = (key: string, options?: { values?: Record<string, unknown> }) => {
        const bundle = locale.current === "de" ? de : en;
        const template = key
            .split(".")
            .reduce<unknown>((acc, part) => (acc as Record<string, unknown>)?.[part], bundle) as string;
        return Object.entries(options?.values ?? {}).reduce(
            (text, [name, value]) => text.replaceAll(`{${name}}`, String(value)),
            template ?? key,
        );
    };
    return { _: readable(translate), locale: readable("en"), setLocale: vi.fn() };
});

import TpSlList from "./TpSlList.svelte";
import { tpSlState } from "../../stores/tpsl.svelte";

const plan = (triggerPrice: string) => ({
    orderId: "1-sl",
    symbol: "BTCUSDT",
    planType: "LOSS",
    triggerPrice,
    status: "NEW",
});

let host: HTMLElement;
let component: Record<string, unknown> | null = null;
let visibility: DocumentVisibilityState = "visible";

const text = () => host.textContent ?? "";
const status = () => Array.from(host.querySelectorAll('[role="status"]'), (e) => e.textContent?.trim()).join(" | ");
async function after(ms: number): Promise<void> {
    await vi.advanceTimersByTimeAsync(ms);
    flushSync();
}
async function render(isActive = true): Promise<void> {
    component = mount(TpSlList, { target: host, props: { isActive } });
    flushSync();
    await after(0);
}

beforeEach(() => {
    vi.useFakeTimers({ now: 1_800_000_000_000 });
    locale.current = "en";
    visibility = "visible";
    vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
    tpSlState.reset();
    fetchOrders.mockReset().mockResolvedValue([plan("41000")]);
    host = document.createElement("div");
    document.body.appendChild(host);
});

afterEach(() => {
    if (component) unmount(component);
    component = null;
    host.remove();
    vi.restoreAllMocks();
    vi.useRealTimers();
});

describe("TpSlList — the pending list follows the venue (BUG-1060)", () => {
    it("shows a change the socket writes to the store, without a click", async () => {
        await render();
        expect(text()).toContain("41,000");

        tpSlState.updateFromWs({ orderId: "1", symbol: "BTCUSDT", status: "NEW", slPrice: "39000" });
        flushSync();

        expect(text()).toContain("39,000");
    });

    it("shows a change the socket never reports within 2 s", async () => {
        await render();
        fetchOrders.mockResolvedValue([plan("38000")]);

        await after(2_000);

        expect(text()).toContain("38,000");
    });

    it("reads at most once a second", async () => {
        await render();
        fetchOrders.mockClear();

        await after(5_000);

        expect(fetchOrders.mock.calls.length).toBeGreaterThanOrEqual(4);
        expect(fetchOrders.mock.calls.length).toBeLessThanOrEqual(5);
    });

    it("reads nothing on another tab, on a hidden page or after it is gone", async () => {
        await render(false);
        await after(5_000);
        expect(fetchOrders).not.toHaveBeenCalled();
        unmount(component!);

        await render();
        fetchOrders.mockClear();
        visibility = "hidden";
        await after(5_000);
        expect(fetchOrders).not.toHaveBeenCalled();

        visibility = "visible";
        unmount(component!);
        component = null;
        await after(5_000);
        expect(fetchOrders).not.toHaveBeenCalled();
    });

    it("reads nothing on a timer while the history is shown", async () => {
        await render();
        const history = Array.from(host.querySelectorAll("button")).find(
            (b) => b.textContent?.trim() === en.dashboard.tpslManager.history,
        )!;
        history.click();
        await after(0);
        fetchOrders.mockClear();

        await after(5_000);

        expect(fetchOrders).not.toHaveBeenCalled();
    });

    it.each(["en", "de"] as const)("says in %s that the list is not updated, and from when it is", async (lang) => {
        locale.current = lang;
        await render();
        expect(status()).toBe("");
        const asOf = new Date(tpSlState.dataAt!).toLocaleTimeString(undefined, {
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
        });
        fetchOrders.mockRejectedValue(new Error("down"));

        await after(3_000);

        const bundle = lang === "de" ? de : en;
        expect(status()).toContain(bundle.dashboard.tpslManager.notUpdated.replace("{time}", asOf));
        expect(status()).toContain(bundle.apiErrors.failedToLoadOrders);
        // The rows that were read stay listed.
        expect(text()).toContain("41,000");

        fetchOrders.mockResolvedValue([plan("41000")]);
        await after(2_000);
        expect(status()).toBe("");
    });
});
