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

/*
 * BUG-0513 — the shared close-all flow both buttons use.
 *
 * Pins the panic semantics: the dialog is unconditional and states count
 * plus total notional, cancel runs nothing, an empty book toasts instead of
 * sending, and a second invocation while one runs is refused.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { Decimal } from "decimal.js";
import { confirmAndCloseAllPositions } from "./closeAllFlow";

const showMock = vi.hoisted(() => vi.fn());
vi.mock("./modal.svelte", () => ({ modalState: { show: showMock } }));

const positionsMock = vi.hoisted(() => ({ list: [] as never[] }));
vi.mock("./account.svelte", () => ({
    accountState: {
        get positions() {
            return positionsMock.list;
        },
    },
}));

const toastMock = vi.hoisted(() => ({ showToast: vi.fn(), showError: vi.fn() }));
vi.mock("./ui.svelte", () => ({ uiState: toastMock }));

const invalidateMock = vi.hoisted(() => vi.fn());
vi.mock("./tpsl.svelte", () => ({ tpSlState: { invalidate: invalidateMock } }));

const closeAllMock = vi.hoisted(() => vi.fn());
vi.mock("../services/exchange", () => ({
    activeExchange: () => ({ trading: { closeAllPositions: closeAllMock } }),
}));

vi.mock("../services/logger", () => ({
    logger: { warn: vi.fn(), error: vi.fn(), log: vi.fn() },
}));

vi.mock("../locales/i18n", async () => {
    const { readable: r } = await import("svelte/store");
    return {
        _: r((key: string, options?: { values?: Record<string, unknown> }) => {
            const values = options?.values
                ? ` ${JSON.stringify(options.values)}`
                : "";
            return `${key}${values}`;
        }),
    };
});

function position(symbol: string) {
    return {
        symbol,
        side: "long",
        size: new Decimal(1),
        entryPrice: new Decimal(50000),
        markPrice: new Decimal(51000),
    };
}

beforeEach(() => {
    vi.clearAllMocks();
    positionsMock.list = [];
});

describe("closeAllFlow", () => {
    it("confirms with count and notional, then runs the flatten", async () => {
        positionsMock.list = [position("BTCUSDT"), position("ETHUSDT")] as never[];
        showMock.mockResolvedValue(true);
        closeAllMock.mockResolvedValue({});

        const outcome = await confirmAndCloseAllPositions();

        expect(outcome).toEqual({ confirmed: 2 });
        expect(showMock).toHaveBeenCalledTimes(1);
        const [title, render] = showMock.mock.calls[0];
        const message = render();
        expect(title).toBe("trade.closeAllConfirmTitle");
        expect(message).toBe(
            'common.accountLine {"account":"Bitunix"}<br><br>trade.closeAllConfirmAccountWideMessage {"count":"2","notional":"102,000.00"}<br><br>trade.closeAllNotionalAtMark',
        );
        expect(closeAllMock).toHaveBeenCalledTimes(1);
        expect(closeAllMock).toHaveBeenCalledWith(
            undefined,
            expect.objectContaining({ onProgress: expect.any(Function) }),
        );
        expect(invalidateMock).toHaveBeenCalledTimes(1);
        expect(toastMock.showToast).toHaveBeenCalledWith(
            expect.stringContaining("trade.closeAllSuccess"),
            "success",
        );
    });

    it("FEAT-0986: uses symbol-scoped confirmation copy and scoped notional when symbol is provided", async () => {
        positionsMock.list = [position("BTCUSDT"), position("ETHUSDT")] as never[];
        showMock.mockResolvedValue(true);
        closeAllMock.mockResolvedValue({});

        const outcome = await confirmAndCloseAllPositions("  BTCUSDT  ");

        expect(outcome).toEqual({ confirmed: 1 });
        expect(showMock).toHaveBeenCalledTimes(1);
        const [title, render, type] = showMock.mock.calls[0];
        const message = render();
        expect(title).toBe("trade.closeAllConfirmTitle");
        expect(message).toBe(
            'common.accountLine {"account":"Bitunix"}<br><br>trade.closeAllConfirmMessage {"count":"1","notional":"51,000.00"}<br><br>trade.closeAllNotionalAtMark',
        );
        expect(type).toBe("confirm");
        expect(closeAllMock).toHaveBeenCalledWith(
            "BTCUSDT",
            expect.objectContaining({ onProgress: expect.any(Function) }),
        );
    });

    it("FEAT-0986: reports actual service closedCount in account-wide success toast while preserving confirmed count", async () => {
        positionsMock.list = [position("BTCUSDT")] as never[];
        showMock.mockResolvedValue(true);
        closeAllMock.mockResolvedValueOnce({ closedCount: 3, responses: [{}, {}, {}] });

        const outcome = await confirmAndCloseAllPositions();

        expect(outcome).toEqual({ confirmed: 1 });
        expect(toastMock.showToast).toHaveBeenCalledWith(
            'trade.closeAllSuccess {"count":"3"}',
            "success",
        );
    });

    it("runs nothing when the trader cancels", async () => {
        positionsMock.list = [position("BTCUSDT")] as never[];
        showMock.mockResolvedValue(false);

        expect(await confirmAndCloseAllPositions()).toBeNull();
        expect(closeAllMock).not.toHaveBeenCalled();
        expect(invalidateMock).not.toHaveBeenCalled();
    });

    it("toasts instead of sending when scoped to a symbol that is not open", async () => {
        expect(await confirmAndCloseAllPositions("BTCUSDT")).toBeNull();
        expect(showMock).not.toHaveBeenCalled();
        expect(closeAllMock).not.toHaveBeenCalled();
        expect(toastMock.showToast).toHaveBeenCalledWith(
            expect.stringContaining("trade.closeAllEmpty"),
            "info",
        );
    });

    it("BUG-0970: still confirms and calls fresh-read flatten on account-wide when local cache is empty", async () => {
        showMock.mockResolvedValue(true);
        closeAllMock.mockResolvedValueOnce({ closedCount: 0, responses: [] });

        expect(await confirmAndCloseAllPositions()).toBeNull();
        expect(showMock).toHaveBeenCalledTimes(1);
        expect(showMock.mock.calls[0][0]).toBe("trade.closeAllConfirmTitle");
        expect((showMock.mock.calls[0][1] as () => string)()).toBe(
            'common.accountLine {"account":"Bitunix"}<br><br>trade.closeAllConfirmVerifyMessage',
        );
        expect(closeAllMock).toHaveBeenCalledWith(
            undefined,
            expect.objectContaining({ onProgress: expect.any(Function) }),
        );
        expect(toastMock.showToast).toHaveBeenCalledWith(
            expect.stringContaining("trade.closeAllEmpty"),
            "info",
        );

        vi.clearAllMocks();
        showMock.mockResolvedValue(true);
        closeAllMock.mockResolvedValueOnce({ closedCount: 2, responses: [{}, {}] });

        const outcome = await confirmAndCloseAllPositions();
        expect(outcome).toEqual({ confirmed: 2 });
        expect(toastMock.showToast).toHaveBeenCalledWith(
            'trade.closeAllSuccess {"count":"2"}',
            "success",
        );
    });

    it("BUG-0970: refuses whitespace-only symbol without widening to account-wide or opening a modal", async () => {
        closeAllMock.mockRejectedValueOnce(new Error("trade.closeAllFailed"));

        expect(await confirmAndCloseAllPositions("   ")).toBeNull();
        expect(showMock).not.toHaveBeenCalled();
        expect(closeAllMock).toHaveBeenCalledWith("   ", expect.any(Object));
    });

    it("refuses a second run while one is in flight", async () => {
        positionsMock.list = [position("BTCUSDT")] as never[];
        let release!: (value: boolean) => void;
        showMock.mockImplementation(
            () => new Promise<boolean>((resolve) => {
                release = resolve;
            }),
        );
        closeAllMock.mockResolvedValue({});

        const first = confirmAndCloseAllPositions();
        // The dialog is showing for the first run …
        expect(showMock).toHaveBeenCalledTimes(1);
        // … so the second run is refused without a second dialog.
        await expect(confirmAndCloseAllPositions()).resolves.toBeNull();
        expect(showMock).toHaveBeenCalledTimes(1);

        release(true);
        await expect(first).resolves.toEqual({ confirmed: 1 });
        expect(closeAllMock).toHaveBeenCalledTimes(1);
    });

    it("resolves null without a second toast when the run fails", async () => {
        positionsMock.list = [position("BTCUSDT")] as never[];
        showMock.mockResolvedValue(true);
        closeAllMock.mockRejectedValue(new Error("trade.closeAllFailed"));

        expect(await confirmAndCloseAllPositions()).toBeNull();
        // The service owns failure reporting — the flow stays quiet …
        expect(toastMock.showToast).not.toHaveBeenCalledWith(
            expect.anything(),
            "success",
        );
        // … but reconciles TP/SL hygiene: legs that did close before the
        // failure must not keep cached stops.
        expect(invalidateMock).toHaveBeenCalledTimes(1);
    });

    it("prices notional off entry when the mark is the zero default", async () => {
        positionsMock.list = [
            {
                symbol: "BTCUSDT",
                side: "long",
                size: new Decimal(2),
                entryPrice: new Decimal(50000),
                markPrice: new Decimal(0),
            },
        ] as never[];
        showMock.mockResolvedValue(true);
        closeAllMock.mockResolvedValue({});

        await confirmAndCloseAllPositions();

        const message = (showMock.mock.calls[0][1] as () => string)();
        // 2 × 50000 entry, not 2 × 0 mark.
        expect(message).toContain("100,000");
    });

    it("surfaces exact multi-symbol close progress counts and symbols via info toasts and manages beforeunload", async () => {
        positionsMock.list = [position("BTCUSDT"), position("ETHUSDT")] as never[];
        showMock.mockResolvedValue(true);
        const addSpy = vi.fn();
        const removeSpy = vi.fn();
        const origWindow = globalThis.window;
        Object.defineProperty(globalThis, "window", {
            configurable: true,
            value: {
                addEventListener: addSpy,
                removeEventListener: removeSpy,
            },
        });
        closeAllMock.mockImplementation(
            async (
                _sym?: string,
                opts?: { onProgress?: (p: { completed: number; total: number; currentSymbol?: string }) => void },
            ) => {
                opts?.onProgress?.({ completed: 0, total: 2, currentSymbol: "BTCUSDT" });
                opts?.onProgress?.({ completed: 1, total: 2, currentSymbol: "ETHUSDT" });
                return { closedCount: 2, responses: [{}, {}] };
            },
        );

        try {
            await confirmAndCloseAllPositions();

            expect(toastMock.showToast).toHaveBeenCalledWith(
                'trade.closeAllProgress {"completed":"1","total":"2","symbol":"BTCUSDT"}',
                "info",
            );
            expect(toastMock.showToast).toHaveBeenCalledWith(
                'trade.closeAllProgress {"completed":"2","total":"2","symbol":"ETHUSDT"}',
                "info",
            );
            expect(addSpy).toHaveBeenCalledWith("beforeunload", expect.any(Function));
            const handler = addSpy.mock.calls[0][1];
            expect(removeSpy).toHaveBeenCalledWith("beforeunload", handler);
        } finally {
            if (origWindow === undefined) {
                delete (globalThis as { window?: unknown }).window;
            } else {
                Object.defineProperty(globalThis, "window", {
                    configurable: true,
                    value: origWindow,
                });
            }
        }
    });
});

describe("closeAllFlow dialog figures (BUG-1023, BUG-1018)", () => {
    it("states the current book when a position closes while the dialog is open", async () => {
        positionsMock.list = [position("BTCUSDT"), position("ETHUSDT")] as never[];
        let answer!: (value: boolean) => void;
        showMock.mockReturnValue(new Promise<boolean>((resolve) => (answer = resolve)));
        closeAllMock.mockResolvedValue({});

        const pending = confirmAndCloseAllPositions();
        const render = showMock.mock.calls[0][1] as () => string;
        expect(render()).toContain('"count":"2","notional":"102,000.00"');

        positionsMock.list = [position("ETHUSDT")] as never[];
        expect(render()).toContain('"count":"1","notional":"51,000.00"');

        answer(true);
        await expect(pending).resolves.toEqual({ confirmed: 1 });
    });

    it.each([
        ["a mark price", new Decimal(51000), "trade.closeAllNotionalAtMark", "51,000.00"],
        ["no mark price", new Decimal(0), 'trade.closeAllNotionalAtEntry {"count":"1"}', "50,000.00"],
    ])("says which price the notional stands on with %s", async (_name, markPrice, basis, notional) => {
        positionsMock.list = [{ ...position("BTCUSDT"), markPrice }] as never[];
        showMock.mockResolvedValue(false);

        await confirmAndCloseAllPositions();

        const message = (showMock.mock.calls[0][1] as () => string)();
        expect(message).toContain(basis);
        expect(message).toContain(notional);
    });
});
