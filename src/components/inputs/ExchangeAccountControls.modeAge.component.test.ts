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

/* BUG-1022 — an idle panel must not blank the margin mode by itself. */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mount, unmount, flushSync } from "svelte";
import { modeStamps } from "../../tests/helpers/reactiveModeStamps.svelte";

vi.mock("../../services/logger", () => ({
    logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
const settings = vi.hoisted(() => ({ apiProvider: "bitunix" as string }));
vi.mock("../../stores/settings.svelte", () => ({ settingsState: settings }));
const paper = vi.hoisted(() => ({ enabled: false }));
vi.mock("../../stores/paperTrading.svelte", () => ({ paperState: paper }));
vi.mock("../../stores/trade.svelte", async () => {
    const { modeStamps: stamps } = await import("../../tests/helpers/reactiveModeStamps.svelte");
    return {
        tradeState: {
            symbol: "BTCUSDT",
            leverage: "20",
            remoteLeverage: undefined,
            remoteMarginMode: "ISOLATION",
            get remoteAccountStateAt() {
                return stamps.margin;
            },
        },
    };
});
vi.mock("../../stores/market.svelte", () => ({ marketState: { symbolMeta: {} } }));
vi.mock("../../stores/account.svelte", async () => {
    const { modeStamps: stamps } = await import("../../tests/helpers/reactiveModeStamps.svelte");
    return {
        accountState: {
            positions: [],
            openOrders: [],
            positionMode: "ONE_WAY",
            get positionModeAt() {
                return stamps.position;
            },
            positionModeVerifying: false,
            marginModeVerifying: false,
            requestSync: vi.fn(),
        },
    };
});
const port = vi.hoisted(() => ({
    fetchLeverageMarginMode: vi.fn(async () => undefined),
    fetchPositionMode: vi.fn(async () => undefined),
}));
const supports = vi.hoisted(() => ({ accountSettings: true }));
vi.mock("../../services/exchange", () => ({
    activeExchange: () => ({ supports, account: port }),
}));
vi.mock("../../locales/i18n", async () => {
    const { readable } = await import("svelte/store");
    const en = (await import("../../locales/locales/en.json")).default;
    return {
        _: readable((key: string) =>
            key.split(".").reduce<unknown>((a, p) => (a as Record<string, unknown>)?.[p], en),
        ),
        locale: readable("en"),
        setLocale: vi.fn(),
    };
});

import ExchangeAccountControls from "./ExchangeAccountControls.svelte";

let host: HTMLElement;
let component: Record<string, unknown> | null = null;
let visibility: DocumentVisibilityState = "visible";

const chip = () => host.querySelector('[data-track-id="btn-mode-chip"]')!.textContent ?? "";

/** The position half is stamped every 5 s, as the account read does. */
async function idle(ms: number, each?: () => void) {
    for (let t = 0; t < ms; t += 5_000) {
        await vi.advanceTimersByTimeAsync(5_000);
        modeStamps.position = Date.now();
        flushSync();
        await Promise.resolve();
        flushSync();
        each?.();
    }
}

async function render() {
    component = mount(ExchangeAccountControls, { target: host }) as never;
    flushSync();
    await Promise.resolve();
    port.fetchLeverageMarginMode.mockClear();
    port.fetchPositionMode.mockClear();
}

beforeEach(() => {
    vi.useFakeTimers({ now: 1_800_000_000_000 });
    paper.enabled = false;
    supports.accountSettings = true;
    visibility = "visible";
    vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
    port.fetchLeverageMarginMode.mockReset().mockImplementation(async () => {
        modeStamps.margin = Date.now();
    });
    port.fetchPositionMode.mockReset().mockResolvedValue(undefined);
    modeStamps.margin = Date.now() - 60_000;
    modeStamps.position = Date.now();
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

describe("BUG-1022 — the older half is read again before it blanks", () => {
    it("never blanks over 180 s of an idle panel", async () => {
        await render();

        await idle(180_000, () => expect(chip()).toContain("Isolated"));

        expect(port.fetchLeverageMarginMode).toHaveBeenCalledWith("BTCUSDT");
        expect(port.fetchLeverageMarginMode.mock.calls.length).toBeLessThanOrEqual(2);
        expect(port.fetchPositionMode).not.toHaveBeenCalled();
    });

    it("blanks a half it cannot read again, says why, and does not hammer the venue", async () => {
        port.fetchLeverageMarginMode.mockRejectedValue(new Error("down"));
        await render();

        await idle(120_000);

        expect(chip()).not.toContain("Isolated");
        expect(host.querySelector(".sr-only")?.textContent).toContain("unknown");
        // From a gap of 90 s on, one try per 10 s.
        expect(port.fetchLeverageMarginMode.mock.calls.length).toBeLessThanOrEqual(10);
        expect(port.fetchLeverageMarginMode.mock.calls.length).toBeGreaterThan(1);
    });

    it.each([
        ["the page is hidden", () => (visibility = "hidden")],
        ["paper trading is on", () => (paper.enabled = true)],
        ["the venue has no account settings", () => (supports.accountSettings = false)],
    ])("reads nothing while %s", async (_name, arrange) => {
        arrange();
        await render();

        await idle(180_000);

        expect(port.fetchLeverageMarginMode).not.toHaveBeenCalled();
    });

    it("reads the position half when that is the older one", async () => {
        modeStamps.margin = Date.now();
        modeStamps.position = Date.now() - 100_000;

        component = mount(ExchangeAccountControls, { target: host }) as never;
        flushSync();
        port.fetchPositionMode.mockClear();
        port.fetchLeverageMarginMode.mockClear();
        modeStamps.margin = Date.now() + 1;
        await vi.advanceTimersByTimeAsync(10_000);
        modeStamps.margin = Date.now() + 2;
        flushSync();

        expect(port.fetchPositionMode).toHaveBeenCalled();
        expect(port.fetchLeverageMarginMode).not.toHaveBeenCalled();
    });

    it("reads nothing once the chip is gone", async () => {
        await render();
        unmount(component!);
        component = null;

        await idle(180_000);

        expect(port.fetchLeverageMarginMode).not.toHaveBeenCalled();
    });
});
