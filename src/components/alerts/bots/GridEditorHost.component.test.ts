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
 * FEAT-0850 — the one grid editor host the desk and the composer share. It
 * writes through the real `saveGridEdit` against the real grid store, so a
 * conflict or a refused start is the one the trader would see.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "svelte";
import { Decimal } from "decimal.js";
import en from "../../../locales/locales/en.json";
import { ruleSchema } from "../../../lib/rules/ruleSchema";
import type { GridDocument } from "../../../lib/rules/types";
import { PAPER_ACCOUNT } from "../../../services/alertEngine/botAccount";
import type { GridEditorContext } from "../../../services/alertEngine/editGrid";
import { GRIDS_STORAGE_KEY, readGrids } from "../../../services/alertEngine/gridStore";

vi.mock("../../../services/logger", () => ({
    logger: { debug: vi.fn(), error: vi.fn(), log: vi.fn(), warn: vi.fn() },
}));

vi.mock("../../../locales/i18n", async () => {
    const { readable } = await import("svelte/store");
    const translate = (key: string, options?: { values?: Record<string, unknown> }) => {
        let value: unknown = en;
        for (const part of key.split(".")) {
            value = (value as Record<string, unknown> | undefined)?.[part];
        }
        if (typeof value !== "string") return key;
        return Object.entries(options?.values ?? {}).reduce(
            (text, [name, replacement]) => text.replaceAll(`{${name}}`, String(replacement)),
            value,
        );
    };
    return { _: readable(translate), locale: readable("en") };
});

import { logger } from "../../../services/logger";
import GridEditorHost from "./GridEditorHost.svelte";

const WASM_JS = pathToFileURL(resolve(process.cwd(), "static/wasm/technicals_wasm.js")).href;
const WASM_BINARY = resolve(process.cwd(), "static/wasm/technicals_wasm_bg.wasm");

beforeAll(async () => {
    const mod = (await import(/* @vite-ignore */ WASM_JS)) as {
        default: (binary: BufferSource) => Promise<unknown>;
    };
    await mod.default(readFileSync(WASM_BINARY));
    ruleSchema.setLoader(async () => mod as never);
    await ruleSchema.load();
});

function text(key: string): string {
    return key
        .split(".")
        .reduce<unknown>((node, part) => (node as Record<string, unknown>)?.[part], en) as string;
}

function storedGrid(overrides: Partial<GridDocument> = {}): GridDocument {
    return {
        kind: "grid",
        schema_version: 1,
        id: "grid-1",
        name: "BTC ladder",
        symbol: "BTCUSDT",
        side: "long",
        evaluation_timeframe: "1h",
        lower_price: "40000",
        upper_price: "44000",
        level_count: 4,
        spacing: "arithmetic",
        sizing: { basis: "quote_budget", amount: "4000" },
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
    };
}

function context(overrides: Partial<GridEditorContext> = {}): GridEditorContext {
    return {
        feeRate: () => new Decimal("0.0006"),
        makerFeeRate: () => new Decimal("0.0002"),
        equity: new Decimal("10000"),
        paperEnabled: true,
        book: () => ({ executingAccount: PAPER_ACCOUNT, positions: [], orders: [] }),
        candlesFor: () => [],
        stepsFor: () => ({}),
        leverageFor: () => new Decimal(1),
        // FEAT-0874: known tiers, so a start with a price stop needs no confirmation.
        tiersFor: () => [
            { level: 1, startValue: null, endValue: null, leverage: 125, maintenanceMarginRate: new Decimal("0.004") },
        ],
        start: vi.fn(async () => ({ ok: true }) as never),
        changed: vi.fn(),
        ...overrides,
    };
}

function setInput(input: HTMLInputElement, value: string): void {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
}

function ensureDialogMethods(dialog: HTMLDialogElement): void {
    if (typeof dialog.showModal !== "function") {
        Object.defineProperty(dialog, "showModal", {
            configurable: true,
            value: () => dialog.setAttribute("open", ""),
        });
    }
    if (typeof dialog.close !== "function") {
        Object.defineProperty(dialog, "close", {
            configurable: true,
            value: () => dialog.removeAttribute("open"),
        });
    }
}

function button(host: HTMLElement, testId: string): HTMLButtonElement {
    const found = host.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`);
    expect(found, `${testId} is missing`).not.toBeNull();
    return found!;
}

describe("GridEditorHost (FEAT-0850)", () => {
    let host: HTMLElement;
    let component: ReturnType<typeof mount> | null = null;

    beforeEach(() => {
        localStorage.clear();
        host = document.createElement("div");
        document.body.appendChild(host);
    });

    afterEach(() => {
        if (component) unmount(component);
        component = null;
        host.remove();
    });

    // 5 % per leg is wider than any spacing of the stored grid, so the fee warning shows which rate was read.
    it.each([
        { level: "simulate", warned: false },
        { level: "send", warned: true },
    ] as const)("calculates a $level grid with its own account's fee — BUG-0916", ({ level, warned }) => {
        component = mount(GridEditorHost, {
            target: host,
            props: {
                grid: storedGrid({ consequence_level: level }),
                context: context({ feeRate: (live) => new Decimal(live ? "0.05" : "0.0006") }),
                onsaved: vi.fn(),
                oncancel: vi.fn(),
            },
        });
        flushSync();

        expect(host.textContent?.includes("does not exceed the round-trip taker fee")).toBe(warned);
    });

    it("writes a new grid to the store and reports it saved", () => {
        localStorage.setItem(GRIDS_STORAGE_KEY, "[]");
        const ctx = context();
        const onsaved = vi.fn();
        component = mount(GridEditorHost, {
            target: host,
            props: { grid: null, context: ctx, onsaved, oncancel: vi.fn() },
        });
        flushSync();
        setInput(host.querySelector<HTMLInputElement>("#grid-create-lower")!, "40000");
        setInput(host.querySelector<HTMLInputElement>("#grid-create-upper")!, "44000");
        setInput(host.querySelector<HTMLInputElement>("#grid-create-levels")!, "4");
        setInput(host.querySelector<HTMLInputElement>("#grid-create-budget")!, "4000");
        setInput(host.querySelector<HTMLInputElement>("#grid-create-stopout-0-value")!, "38000");

        button(host, "grid-editor-save").click();
        flushSync();

        expect(host.querySelector("[data-testid=\"grid-editor-refusal\"]")?.textContent ?? "").toBe("");
        expect(readGrids()).toHaveLength(1);
        expect(onsaved).toHaveBeenCalledWith(readGrids()[0], false);
        expect(ctx.changed).toHaveBeenCalled();
    });

    it("refuses an edit whose grid changed in another tab and writes nothing", () => {
        const opened = storedGrid();
        const elsewhere = storedGrid({ name: "Changed elsewhere" });
        localStorage.setItem(GRIDS_STORAGE_KEY, JSON.stringify([elsewhere]));
        const onsaved = vi.fn();
        component = mount(GridEditorHost, {
            target: host,
            props: { grid: opened, context: context(), onsaved, oncancel: vi.fn() },
        });
        flushSync();

        button(host, "grid-editor-save").click();
        flushSync();

        expect(host.querySelector('[data-testid="grid-editor-refusal"]')?.textContent).toContain(
            text("settings.automation.grid.changedElsewhere"),
        );
        expect(onsaved).not.toHaveBeenCalled();
        expect(readGrids()[0].name).toBe("Changed elsewhere");
    });

    it("logs a write that failed for a reason other than a refusal", () => {
        localStorage.setItem(GRIDS_STORAGE_KEY, "{");
        vi.mocked(logger.error).mockClear();
        component = mount(GridEditorHost, {
            target: host,
            props: { grid: storedGrid(), context: context(), onsaved: vi.fn(), oncancel: vi.fn() },
        });
        flushSync();

        button(host, "grid-editor-save").click();
        flushSync();

        expect(logger.error).toHaveBeenCalledWith(
            "alerts",
            "grid edit could not be written",
            expect.objectContaining({ name: "GridStoreUnreadableError" }),
        );
    });

    it("refuses an edit while the grid still holds a position", () => {
        localStorage.setItem(GRIDS_STORAGE_KEY, JSON.stringify([storedGrid()]));
        const onsaved = vi.fn();
        const ctx = context({
            book: () => ({
                executingAccount: PAPER_ACCOUNT,
                positions: [
                    { symbol: "BTCUSDT", side: "long", origin: "bot", botId: "grid-1" } as never,
                ],
                orders: [],
            }),
        });
        component = mount(GridEditorHost, {
            target: host,
            props: { grid: storedGrid(), context: ctx, onsaved, oncancel: vi.fn() },
        });
        flushSync();

        button(host, "grid-editor-save").click();
        flushSync();

        expect(onsaved).not.toHaveBeenCalled();
        expect(host.querySelector('[data-testid="grid-editor-refusal"]')?.textContent).toContain(
            text("settings.automation.grid.editWhileRunning"),
        );
    });

    it("offers Save & start only when startable and paper trading is on", () => {
        localStorage.setItem(GRIDS_STORAGE_KEY, JSON.stringify([storedGrid()]));
        component = mount(GridEditorHost, {
            target: host,
            props: {
                grid: storedGrid(),
                context: context(),
                startable: false,
                onsaved: vi.fn(),
                oncancel: vi.fn(),
            },
        });
        flushSync();
        expect(host.querySelector('[data-testid="grid-editor-save-start"]')).toBeNull();
        unmount(component);

        component = mount(GridEditorHost, {
            target: host,
            props: {
                grid: storedGrid(),
                context: context({ paperEnabled: false }),
                onsaved: vi.fn(),
                oncancel: vi.fn(),
            },
        });
        flushSync();
        expect(host.querySelector('[data-testid="grid-editor-save-start"]')).toBeNull();
    });

    it("keeps the written grid as the baseline when the start is refused", async () => {
        localStorage.setItem(GRIDS_STORAGE_KEY, JSON.stringify([storedGrid()]));
        const start = vi
            .fn()
            .mockResolvedValueOnce({ ok: false, reason: "insufficient-balance" })
            .mockResolvedValueOnce({ ok: true });
        const onsaved = vi.fn();
        component = mount(GridEditorHost, {
            target: host,
            props: { grid: storedGrid(), context: context({ start }), onsaved, oncancel: vi.fn() },
        });
        flushSync();
        setInput(host.querySelector<HTMLInputElement>("#grid-edit-grid-1-budget")!, "3000");
        const dialog = host.querySelector<HTMLDialogElement>('[data-testid="grid-start-confirm"]')!;
        ensureDialogMethods(dialog);

        button(host, "grid-editor-save-start").click();
        flushSync();
        host.querySelector<HTMLButtonElement>("#grid-edit-grid-1-start-confirm-execute")!.click();
        await vi.waitFor(() =>
            expect(host.textContent).toContain(text("botsList.grid.refusal.balance")),
        );
        expect(readGrids()[0].sizing.amount).toBe("3000");
        expect(onsaved).not.toHaveBeenCalled();

        // The second press compares against what the first one wrote, so it
        // is not mistaken for a change from another tab.
        host.querySelector<HTMLButtonElement>("#grid-edit-grid-1-start-confirm-execute")!.click();
        await vi.waitFor(() => expect(onsaved).toHaveBeenCalledTimes(1));
        expect(onsaved.mock.calls[0][1]).toBe(true);
        expect(start).toHaveBeenCalledTimes(2);
    });

    it("BUG-1034: says a refused start with the gate's values", async () => {
        localStorage.setItem(GRIDS_STORAGE_KEY, JSON.stringify([storedGrid()]));
        const reason = "orderGate.riskLimit";
        const start = vi.fn().mockResolvedValue({
            ok: false,
            reason,
            refusal: { reason, field: "maxPositionSize", values: { field: "maxPositionSize", limit: "137", actual: "912" } },
        });
        component = mount(GridEditorHost, {
            target: host,
            props: { grid: storedGrid(), context: context({ start }), onsaved: vi.fn(), oncancel: vi.fn() },
        });
        flushSync();
        const dialog = host.querySelector<HTMLDialogElement>('[data-testid="grid-start-confirm"]')!;
        ensureDialogMethods(dialog);

        button(host, "grid-editor-save-start").click();
        flushSync();
        host.querySelector<HTMLButtonElement>("#grid-edit-grid-1-start-confirm-execute")!.click();

        await vi.waitFor(() => expect(host.textContent).toContain("137"));
        expect(host.textContent).toContain("912");
    });
});
