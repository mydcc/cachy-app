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

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "svelte";
import { Decimal } from "decimal.js";
import en from "../../../locales/locales/en.json";
import de from "../../../locales/locales/de.json";
import GridBotEditor from "./GridBotEditor.svelte";
import { uiState } from "../../../stores/ui.svelte";
import { resolvePlurals } from "../../../tests/helpers/i18nMessages";
import type { EvaluationCandle, GridDocument } from "../../../lib/rules/types";

function lookup(bundle: Record<string, unknown>, key: string): string {
    return key
        .split(".")
        .reduce<unknown>((acc, part) => (acc as Record<string, unknown>)?.[part], bundle) as string;
}

function makeTranslator(bundle: Record<string, unknown>) {
    return (key: string, values?: Record<string, unknown>) => {
        const template = resolvePlurals(lookup(bundle, key) ?? key, values);
        return Object.entries(values ?? {}).reduce(
            (text, [name, val]) => text.replaceAll(`{${name}}`, String(val)),
            template,
        );
    };
}

/** What a figure says, visible or in its tooltip: text plus every `aria-label` and `title` inside. */
function spoken(el: Element | null): string {
    if (el === null) return "";
    const attrs = [el, ...el.querySelectorAll("[aria-label],[title]")].flatMap((node) => [
        node.getAttribute("aria-label") ?? "",
        node.getAttribute("title") ?? "",
    ]);
    return [el.textContent ?? "", ...attrs].join(" ");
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

function fillCreateGrid(host: HTMLElement): void {
    setInput(host.querySelector<HTMLInputElement>("#grid-create-lower")!, "40000");
    setInput(host.querySelector<HTMLInputElement>("#grid-create-upper")!, "44000");
    setInput(host.querySelector<HTMLInputElement>("#grid-create-levels")!, "4");
    setInput(host.querySelector<HTMLInputElement>("#grid-create-budget")!, "4000");
    setInput(host.querySelector<HTMLInputElement>("#grid-create-stopout-0-value")!, "38000");
    // FEAT-0876: a grid needs a leverage; one prefilled from the account stays.
    const leverage = host.querySelector<HTMLInputElement>("#grid-create-leverage")!;
    if (leverage.value === "") setInput(leverage, "10");
}

describe("GridBotEditor — FEAT-0819 stage 5 + FEAT-0820", () => {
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

    const editableGrid: GridDocument = {
        kind: "grid",
        schema_version: 1,
        id: "grid-edit",
        name: "Editable grid",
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
        leverage: "10",
    };

    it("offers the known symbols in the symbol field as a searchable list", () => {
        component = mount(GridBotEditor, {
            target: host,
            props: {
                grid: null,
                symbols: ["BTCUSDT", "ETHUSDT"],
                feeRate: new Decimal("0.0006"),
                accountEquity: new Decimal("10000"),
                t: makeTranslator(en as Record<string, unknown>),
                onsave: vi.fn(() => null),
                oncancel: vi.fn(),
            },
        });
        flushSync();

        const input = host.querySelector<HTMLInputElement>("#grid-create-symbol")!;
        const list = host.querySelector(`#${input.getAttribute("list")}`);
        expect(list, "the symbol field has no list").not.toBeNull();
        expect([...list!.querySelectorAll("option")].map((o) => o.getAttribute("value"))).toEqual([
            "BTCUSDT",
            "ETHUSDT",
        ]);
    });

    it("opens the GridBot explainer from its title", () => {
        const open = vi.spyOn(uiState, "toggleGridbotModal").mockResolvedValue(undefined);
        component = mount(GridBotEditor, {
            target: host,
            props: {
                grid: null,
                feeRate: new Decimal("0.0006"),
                accountEquity: new Decimal("10000"),
                t: makeTranslator(en as Record<string, unknown>),
                onsave: vi.fn(() => null),
                oncancel: vi.fn(),
            },
        });
        flushSync();

        const button = host.querySelector<HTMLButtonElement>('[data-testid="grid-editor-gridbot-help"]');
        expect(button, "the editor title carries no explainer button").not.toBeNull();
        expect(button!.getAttribute("aria-label")).toBe("How does the GridBot work?");
        button!.click();
        expect(open).toHaveBeenCalledWith(true);
        open.mockRestore();
    });

    it("carries its help texts in tooltips, not as running copy", () => {
        component = mount(GridBotEditor, {
            target: host,
            props: {
                grid: null,
                leverageFor: () => new Decimal("10"),
                feeRate: new Decimal("0.0006"),
                accountEquity: new Decimal("10000"),
                t: makeTranslator(en as Record<string, unknown>),
                onsave: vi.fn(() => null),
                oncancel: vi.fn(),
            },
        });
        flushSync();

        for (const key of ["leverageHint", "openOnStartHintLong", "trailingHintLong"]) {
            const text = lookup(en as Record<string, unknown>, `settings.automation.grid.${key}`);
            const tips = [...host.querySelectorAll(".info-tip")].filter((el) => el.getAttribute("aria-label") === text);
            expect(tips, `${key} has no info tip`).toHaveLength(1);
            const asCopy = [...host.querySelectorAll("p, span, label")].filter(
                (el) => el.children.length === 0 && el.textContent?.trim() === text,
            );
            expect(asCopy, `${key} is still visible copy`).toHaveLength(0);
        }
    });

    it("saves an edited live grid as live, never as paper in place (ADR-0031 decision 2)", () => {
        const onsave = vi.fn((_doc: GridDocument) => null);
        component = mount(GridBotEditor, {
            target: host,
            props: {
                grid: { ...editableGrid, consequence_level: "send" },
                feeRate: new Decimal("0.0006"),
                accountEquity: new Decimal("10000"),
                t: makeTranslator(en as Record<string, unknown>),
                onsave,
                oncancel: vi.fn(),
            },
        });
        flushSync();

        host.querySelector<HTMLButtonElement>('[data-testid="grid-editor-save"]')!.click();
        flushSync();

        expect(onsave).toHaveBeenCalledTimes(1);
        expect(onsave.mock.calls[0][0].consequence_level).toBe("send");
    });

    it.each([
        { level: "simulate", paperFigures: true },
        { level: "send", paperFigures: false },
    ] as const)(
        "measures only a paper grid against the paper account ($level) — BUG-0915",
        ({ level, paperFigures }) => {
            component = mount(GridBotEditor, {
                target: host,
                props: {
                    grid: { ...editableGrid, consequence_level: level, leverage: "10" },
                    feeRate: new Decimal("0.0006"),
                    accountEquity: new Decimal("10000"),
                    t: makeTranslator(en as Record<string, unknown>),
                    onsave: vi.fn(() => null),
                    oncancel: vi.fn(),
                },
            });
            flushSync();

            const text = host.querySelector('[data-testid="grid-bot-editor"]')!.innerHTML;
            expect(text.includes("% of paper account")).toBe(paperFigures);
            expect(text.includes("The paper account itself never liquidates")).toBe(paperFigures);
        },
    );

    it.each([
        { mode: "create", grid: null },
        { mode: "edit", grid: editableGrid },
    ])(
        "groups fields and keeps behavior hints in the start confirmation in $mode mode",
        ({ grid }) => {
            const onsaveandstart = vi.fn(async () => null);
            component = mount(GridBotEditor, {
                target: host,
                props: {
                    // FEAT-0876: the account's leverage prefills the grid's own.
                    leverageFor: () => new Decimal("10"),
                    grid,
                    feeRate: new Decimal("0.0006"),
                    accountEquity: new Decimal("10000"),
                    t: makeTranslator(en as Record<string, unknown>),
                    onsave: vi.fn(() => null),
                    onsaveandstart,
                    oncancel: vi.fn(),
                },
            });
            flushSync();

            expect(host.querySelector('[data-testid="grid-paper-only"]')).toBeNull();
            expect(host.querySelector('[data-testid="grid-trend-filter-hint"]')).toBeNull();
            expect(host.querySelector('[data-testid="grid-stop-out-hint"]')).toBeNull();
            const legends = [...host.querySelectorAll("legend")].map((legend) => legend.textContent?.trim());
            expect(legends).toEqual([
                lookup(en as Record<string, unknown>, "settings.automation.grid.groupMarket"),
                lookup(en as Record<string, unknown>, "settings.automation.grid.groupLadder"),
                lookup(en as Record<string, unknown>, "settings.automation.grid.startTriggerTitle"),
                lookup(en as Record<string, unknown>, "settings.automation.grid.openOnStartTitle"),
                lookup(en as Record<string, unknown>, "settings.automation.grid.trailingTitle"),
                lookup(en as Record<string, unknown>, "settings.automation.grid.trendFilterTitle"),
                lookup(en as Record<string, unknown>, "settings.automation.grid.stopOutTitle"),
            ]);
            const fieldsets = [...host.querySelectorAll("fieldset")];
            const prefix = grid === null ? "grid-create" : `grid-edit-${grid.id}`;
            expect(fieldsets[0].contains(host.querySelector(`#${prefix}-name`))).toBe(true);
            expect(fieldsets[1].contains(host.querySelector(`#${prefix}-lower`))).toBe(true);
            expect(fieldsets[2].querySelector('[data-testid="grid-trigger-add"]')).not.toBeNull();
            expect(fieldsets[3].querySelector('[data-testid="grid-open-on-start"]')).not.toBeNull();
            expect(fieldsets[4].querySelector('[data-testid="grid-trailing"]')).not.toBeNull();
            expect(fieldsets[5].querySelector('[data-testid="grid-trend-add"]')).not.toBeNull();
            expect(fieldsets[6].contains(host.querySelector(`#${prefix}-stopout-0-value`))).toBe(true);

            if (grid === null) {
                setInput(host.querySelector<HTMLInputElement>("#grid-create-lower")!, "40000");
                setInput(host.querySelector<HTMLInputElement>("#grid-create-upper")!, "44000");
                setInput(host.querySelector<HTMLInputElement>("#grid-create-levels")!, "4");
                setInput(host.querySelector<HTMLInputElement>("#grid-create-budget")!, "4000");
                setInput(host.querySelector<HTMLInputElement>("#grid-create-stopout-0-value")!, "38000");
            }

            const dialog = host.querySelector<HTMLDialogElement>('[data-testid="grid-start-confirm"]');
            expect(dialog, "the start confirmation is missing").not.toBeNull();
            ensureDialogMethods(dialog!);
            host.querySelector<HTMLButtonElement>('[data-testid="grid-editor-save-start"]')!.click();
            flushSync();
            expect(dialog!.open).toBe(true);
            expect(dialog!.getAttribute("data-open")).toBe("true");
            // FEAT-0980 — the answer names the grid it starts; a hint shows only for what the grid has.
            const fact = (name: string) =>
                dialog!.querySelector(`[data-testid="grid-start-fact-${name}"]`)?.textContent?.trim();
            expect(fact("mode")).toBe(lookup(en as Record<string, unknown>, "settings.automation.grid.startConfirmPaper"));
            expect(fact("symbol")).toBe("BTCUSDT");
            expect(fact("side")).toBe(lookup(en as Record<string, unknown>, "settings.automation.grid.sideLong"));
            expect(fact("range")).toBe("40000 – 44000 · 4 levels");
            expect(fact("budget")).toBe("4,000 USDT");
            expect(fact("leverage")).toBe("10x");
            expect(dialog.textContent).not.toContain(
                lookup(en as Record<string, unknown>, "settings.automation.grid.trendFilterHint"),
            );
            expect(dialog.textContent).toContain(
                lookup(en as Record<string, unknown>, "settings.automation.grid.stopOutHint"),
            );

            dialog!.dispatchEvent(new Event("cancel", { cancelable: true }));
            flushSync();
            expect(dialog!.open).toBe(false);
            expect(dialog!.getAttribute("data-open")).toBe("false");
            expect(onsaveandstart).not.toHaveBeenCalled();
        },
    );

    it("names the trend filter in the start confirmation only for a grid that has one (FEAT-0980)", () => {
        component = mount(GridBotEditor, {
            target: host,
            props: {
                grid: {
                    ...editableGrid,
                    trend_filter: {
                        kind: "compare",
                        left: { kind: "price", field: "close" },
                        op: "gt",
                        right: { kind: "constant", value: "41000" },
                        timeframe: "1h",
                    },
                },
                feeRate: new Decimal("0.0006"),
                accountEquity: new Decimal("10000"),
                t: makeTranslator(en as Record<string, unknown>),
                onsave: vi.fn(() => null),
                onsaveandstart: vi.fn(async () => null),
                oncancel: vi.fn(),
            },
        });
        flushSync();

        const dialog = host.querySelector<HTMLDialogElement>('[data-testid="grid-start-confirm"]')!;
        ensureDialogMethods(dialog);
        host.querySelector<HTMLButtonElement>('[data-testid="grid-editor-save-start"]')!.click();
        flushSync();

        expect(dialog.open).toBe(true);
        expect(dialog.querySelector('[data-testid="grid-start-hint-trend"]')?.textContent).toBe(
            lookup(en as Record<string, unknown>, "settings.automation.grid.trendFilterHint"),
        );
    });

    it("names a relative range with its own stop, and its stop-out, in the start confirmation (FEAT-0980)", () => {
        const { lower_price: _lower, upper_price: _upper, ...rest } = editableGrid;
        component = mount(GridBotEditor, {
            target: host,
            props: {
                grid: {
                    ...rest,
                    relative_range: { below_pct: "5", above_pct: "5", stop_pct: "8" },
                    stop_out: [],
                },
                feeRate: new Decimal("0.0006"),
                accountEquity: new Decimal("10000"),
                t: makeTranslator(en as Record<string, unknown>),
                onsave: vi.fn(() => null),
                onsaveandstart: vi.fn(async () => null),
                oncancel: vi.fn(),
            },
        });
        flushSync();

        const dialog = host.querySelector<HTMLDialogElement>('[data-testid="grid-start-confirm"]')!;
        ensureDialogMethods(dialog);
        host.querySelector<HTMLButtonElement>('[data-testid="grid-editor-save-start"]')!.click();
        flushSync();

        expect(dialog.open, "the relative grid did not reach the confirmation").toBe(true);
        expect(dialog.querySelector('[data-testid="grid-start-fact-range"]')?.textContent?.trim()).toBe(
            "5 % below to 5 % above the start, stop 8 % · 4 levels",
        );
        expect(dialog.querySelector('[data-testid="grid-start-hint-stop-out"]')).not.toBeNull();
        expect(dialog.querySelector('[data-testid="grid-start-hint-trend"]')).toBeNull();
    });

    it("keeps the start confirmation open and reports a rejected start", async () => {
        const onsaveandstart = vi.fn().mockRejectedValue(new Error("start failed"));
        component = mount(GridBotEditor, {
            target: host,
            props: {
                // FEAT-0876: the account's leverage prefills the grid's own.
                leverageFor: () => new Decimal("10"),
                // Known tiers: the liquidation gate is clear, so the start goes through.
                tiersFor: () => [
                    { level: 1, startValue: null, endValue: null, leverage: 125, maintenanceMarginRate: new Decimal("0.004") },
                ],
                grid: null,
                feeRate: new Decimal("0.0006"),
                accountEquity: new Decimal("10000"),
                t: makeTranslator(en as Record<string, unknown>),
                onsave: vi.fn(() => null),
                onsaveandstart,
                oncancel: vi.fn(),
            },
        });
        flushSync();
        fillCreateGrid(host);
        const dialog = host.querySelector<HTMLDialogElement>('[data-testid="grid-start-confirm"]');
        ensureDialogMethods(dialog!);

        host.querySelector<HTMLButtonElement>('[data-testid="grid-editor-save-start"]')!.click();
        flushSync();
        host.querySelector<HTMLButtonElement>("#grid-create-start-confirm-execute")!.click();

        await vi.waitFor(() => expect(host.textContent).toContain(
            lookup(en as Record<string, unknown>, "settings.automation.grid.startFailed"),
        ));
        expect(onsaveandstart).toHaveBeenCalledTimes(1);
        expect(dialog!.open).toBe(true);
        // The refusal has to sit inside the modal: everything outside it is
        // inert and behind the backdrop while the dialog is open.
        expect(dialog!.querySelector('[data-testid="grid-start-refusal"]')).not.toBeNull();
        expect(host.querySelector('[data-testid="grid-editor-refusal"]')).toBeNull();
    });

    it("fails visibly instead of opening a non-modal start confirmation", () => {
        const onsaveandstart = vi.fn(async () => null);
        component = mount(GridBotEditor, {
            target: host,
            props: {
                // FEAT-0876: the account's leverage prefills the grid's own.
                leverageFor: () => new Decimal("10"),
                grid: null,
                feeRate: new Decimal("0.0006"),
                accountEquity: new Decimal("10000"),
                t: makeTranslator(en as Record<string, unknown>),
                onsave: vi.fn(() => null),
                onsaveandstart,
                oncancel: vi.fn(),
            },
        });
        flushSync();
        fillCreateGrid(host);
        const dialog = host.querySelector<HTMLDialogElement>('[data-testid="grid-start-confirm"]');
        Object.defineProperty(dialog!, "showModal", { configurable: true, value: undefined });

        host.querySelector<HTMLButtonElement>('[data-testid="grid-editor-save-start"]')!.click();
        flushSync();

        expect(onsaveandstart).not.toHaveBeenCalled();
        expect(dialog!.open).toBe(false);
        expect(host.textContent).toContain(
            lookup(en as Record<string, unknown>, "settings.automation.grid.startFailed"),
        );
    });

    it("reuses the generated grid id when create-and-start is retried", async () => {
        const onsaveandstart = vi
            .fn()
            .mockResolvedValueOnce("start refused")
            .mockResolvedValueOnce(null);
        component = mount(GridBotEditor, {
            target: host,
            props: {
                // FEAT-0876: the account's leverage prefills the grid's own.
                leverageFor: () => new Decimal("10"),
                // Known tiers: the liquidation gate is clear, so the start goes through.
                tiersFor: () => [
                    { level: 1, startValue: null, endValue: null, leverage: 125, maintenanceMarginRate: new Decimal("0.004") },
                ],
                grid: null,
                feeRate: new Decimal("0.0006"),
                accountEquity: new Decimal("10000"),
                candlesFor: () => [],
                stepsFor: () => ({ priceStep: new Decimal("0.1"), quantityStep: new Decimal("0.001") }),
                t: makeTranslator(en as Record<string, unknown>),
                onsave: vi.fn(() => null),
                onsaveandstart,
                oncancel: vi.fn(),
            },
        });
        flushSync();
        setInput(host.querySelector<HTMLInputElement>("#grid-create-lower")!, "40000");
        setInput(host.querySelector<HTMLInputElement>("#grid-create-upper")!, "44000");
        setInput(host.querySelector<HTMLInputElement>("#grid-create-levels")!, "4");
        setInput(host.querySelector<HTMLInputElement>("#grid-create-budget")!, "4000");
        setInput(host.querySelector<HTMLInputElement>("#grid-create-stopout-0-value")!, "38000");

        const start = host.querySelector<HTMLButtonElement>('[data-testid="grid-editor-save-start"]')!;
        const confirm = () => {
            const dialog = host.querySelector<HTMLDialogElement>('[data-testid="grid-start-confirm"]');
            ensureDialogMethods(dialog!);
            start.click();
            flushSync();
            host.querySelector<HTMLButtonElement>("#grid-create-start-confirm-execute")!.click();
        };
        confirm();
        await vi.waitFor(() => expect(host.textContent).toContain("start refused"));
        flushSync();
        confirm();
        await vi.waitFor(() => expect(onsaveandstart).toHaveBeenCalledTimes(2));
        flushSync();

        expect(onsaveandstart).toHaveBeenCalledTimes(2);
        const first = onsaveandstart.mock.calls[0][0] as GridDocument;
        const second = onsaveandstart.mock.calls[1][0] as GridDocument;
        expect(first.id).toMatch(/^grid-/);
        expect(second.id).toBe(first.id);
    });

    it("warns when spacing does not exceed round-trip fee, shows inward tick rounding, offers explicit ATR suggestion, and displays pre-start budget & worst-case loss", () => {
        const candles: EvaluationCandle[] = Array.from({ length: 20 }, (_, i) => ({
            open_time_ms: (i + 1) * 3_600_000,
            open: "95000",
            high: "96000",
            low: "94000",
            close: "95000",
            volume: "5",
        }));
        const onsave = vi.fn(() => null);

        component = mount(GridBotEditor, {
            target: host,
            props: {
                // FEAT-0876: the account's leverage prefills the grid's own.
                leverageFor: () => new Decimal("10"),
                grid: null,
                feeRate: new Decimal("0.0006"),
                accountEquity: new Decimal("10000"),
                candlesFor: () => candles,
                stepsFor: () => ({ priceStep: new Decimal("10"), quantityStep: new Decimal("0.001") }),
                t: makeTranslator(en as Record<string, unknown>),
                onsave,
                oncancel: vi.fn(),
            },
        });
        flushSync();

        // Tight range with unaligned bounds triggers both inward tick rounding and fee warning
        setInput(host.querySelector<HTMLInputElement>("#grid-create-lower")!, "100003");
        setInput(host.querySelector<HTMLInputElement>("#grid-create-upper")!, "100197");
        setInput(host.querySelector<HTMLInputElement>("#grid-create-levels")!, "5");
        setInput(host.querySelector<HTMLInputElement>("#grid-create-budget")!, "1000");
        setInput(host.querySelector<HTMLInputElement>("#grid-create-stopout-0-value")!, "99000");

        const stepNotice = host.querySelector<HTMLElement>('[data-testid="grid-step-rounding-notice"]');
        expect(stepNotice).not.toBeNull();
        expect(stepNotice!.textContent).toContain("100,010");
        expect(stepNotice!.textContent).toContain("100,190");

        const feeWarning = host.querySelector<HTMLElement>('[data-testid="grid-fee-warning"]');
        expect(feeWarning).not.toBeNull();
        expect(feeWarning!.textContent).toContain("0.120%");

        // Widen range to 90000 - 100000: fee warning clears, ATR suggestion offers 5 levels (not auto-applied!)
        setInput(host.querySelector<HTMLInputElement>("#grid-create-levels")!, "8");
        setInput(host.querySelector<HTMLInputElement>("#grid-create-lower")!, "90000");
        setInput(host.querySelector<HTMLInputElement>("#grid-create-upper")!, "100000");
        setInput(host.querySelector<HTMLInputElement>("#grid-create-stopout-0-value")!, "85000");

        expect(host.querySelector('[data-testid="grid-fee-warning"]')).toBeNull();
        expect(host.querySelector<HTMLInputElement>("#grid-create-levels")!.value).toBe("8");

        const atrBanner = host.querySelector<HTMLElement>('[data-testid="grid-atr-suggestion"]');
        expect(atrBanner).not.toBeNull();
        expect(atrBanner!.textContent).toContain("2,000.00");
        host.querySelector<HTMLButtonElement>('[data-testid="grid-atr-apply"]')!.click();
        flushSync();
        expect(host.querySelector<HTMLInputElement>("#grid-create-levels")!.value).toBe("5");

        // Pre-start budget and worst-case loss (quote amount + % of paper account)
        const prestart = host.querySelector<HTMLElement>('[data-testid="grid-prestart-summary"]');
        expect(prestart).not.toBeNull();
        expect(prestart!.textContent).toContain("USDT");
        expect(prestart!.textContent).toContain("% of paper account");

        // Save produces a valid GridDocument with quote_budget sizing and mandatory stop_out
        host.querySelector<HTMLButtonElement>('[data-testid="grid-editor-save"]')!.click();
        flushSync();
        expect(onsave).toHaveBeenCalledTimes(1);
        const saved = onsave.mock.calls[0][0] as GridDocument;
        expect(saved.kind).toBe("grid");
        expect(saved.sizing).toEqual({ basis: "quote_budget", amount: "1000" });
        expect(saved.level_count).toBe(5);
        expect(saved.stop_out).toHaveLength(1);
    });

    it("moves focus to the refused input and ties it to the message (FEAT-0981)", () => {
        const onsave = vi.fn(() => null);
        component = mount(GridBotEditor, {
            target: host,
            props: {
                leverageFor: () => new Decimal("10"),
                grid: null,
                feeRate: new Decimal("0.0006"),
                accountEquity: new Decimal("10000"),
                t: makeTranslator(en as Record<string, unknown>),
                onsave,
                oncancel: vi.fn(),
            },
        });
        flushSync();

        // An upper edge below the lower one: the range is refused.
        setInput(host.querySelector<HTMLInputElement>("#grid-create-lower")!, "100000");
        setInput(host.querySelector<HTMLInputElement>("#grid-create-upper")!, "90000");
        const save = host.querySelector<HTMLButtonElement>('[data-testid="grid-editor-save"]')!;
        save.focus();
        save.click();
        flushSync();

        expect(onsave).not.toHaveBeenCalled();
        const refusal = host.querySelector<HTMLElement>('[data-testid="grid-editor-refusal"]')!;
        const focused = document.activeElement as HTMLElement;
        expect(focused, "focus stayed on the save button").not.toBe(save);
        expect(focused.getAttribute("aria-invalid")).toBe("true");
        expect(focused.getAttribute("aria-describedby")).toBe(refusal.id);
        expect(refusal.id).not.toBe("");
        // Inputs the refusal is not about do not point at it.
        expect(host.querySelectorAll(`[aria-describedby="${refusal.id}"]`)).toHaveLength(1);
    });

    it("moves focus to the refused input after a refused save-and-start too (FEAT-0981)", () => {
        const onsaveandstart = vi.fn(async () => null);
        component = mount(GridBotEditor, {
            target: host,
            props: {
                leverageFor: () => new Decimal("10"),
                grid: null,
                feeRate: new Decimal("0.0006"),
                accountEquity: new Decimal("10000"),
                t: makeTranslator(en as Record<string, unknown>),
                onsave: vi.fn(() => null),
                onsaveandstart,
                oncancel: vi.fn(),
            },
        });
        flushSync();

        setInput(host.querySelector<HTMLInputElement>("#grid-create-lower")!, "100000");
        setInput(host.querySelector<HTMLInputElement>("#grid-create-upper")!, "90000");
        const start = host.querySelector<HTMLButtonElement>('[data-testid="grid-editor-save-start"]')!;
        start.focus();
        start.click();
        flushSync();

        expect(onsaveandstart).not.toHaveBeenCalled();
        const refusal = host.querySelector<HTMLElement>('[data-testid="grid-editor-refusal"]')!;
        const focused = document.activeElement as HTMLElement;
        expect(focused, "focus stayed on the save-and-start button").not.toBe(start);
        expect(focused.getAttribute("aria-invalid")).toBe("true");
        expect(focused.getAttribute("aria-describedby")).toBe(refusal.id);
    });

    it("refuses saving when mandatory stop-out rules are removed, in both EN and DE locales", () => {
        const onsave = vi.fn(() => null);
        component = mount(GridBotEditor, {
            target: host,
            props: {
                // FEAT-0876: the account's leverage prefills the grid's own.
                leverageFor: () => new Decimal("10"),
                grid: null,
                feeRate: new Decimal("0.0006"),
                accountEquity: new Decimal("10000"),
                t: makeTranslator(de as Record<string, unknown>),
                onsave,
                oncancel: vi.fn(),
            },
        });
        flushSync();

        setInput(host.querySelector<HTMLInputElement>("#grid-create-lower")!, "90000");
        setInput(host.querySelector<HTMLInputElement>("#grid-create-upper")!, "100000");

        // Remove the default stop-out row
        const removeButtons = [...host.querySelectorAll("button")].filter(
            (btn) => btn.textContent?.trim() === lookup(de as Record<string, unknown>, "settings.automation.grid.stopOutRemove"),
        );
        expect(removeButtons).toHaveLength(1);
        removeButtons[0].click();
        flushSync();

        host.querySelector<HTMLButtonElement>('[data-testid="grid-editor-save"]')!.click();
        flushSync();

        expect(onsave).not.toHaveBeenCalled();
        const refusal = host.querySelector<HTMLElement>('[data-testid="grid-editor-refusal"]');
        expect(refusal).not.toBeNull();
        // FEAT-0981 — no row is left to focus, so the stop-out section takes focus and names the refusal.
        expect(document.activeElement?.id).toBe("grid-create-stopout");
        expect(document.activeElement?.getAttribute("aria-describedby")).toBe(refusal!.id);
        expect(refusal!.textContent).toContain(
            lookup(de as Record<string, unknown>, "settings.automation.grid.stopOutRequired"),
        );
    });

    describe("FEAT-0851 — relative range and start trigger", () => {
        function mountCreate(onsave = vi.fn(() => null), candles: EvaluationCandle[] = []) {
            component = mount(GridBotEditor, {
                target: host,
                props: {
                    // FEAT-0876: the account's leverage prefills the grid's own.
                    leverageFor: () => new Decimal("10"),
                    grid: null,
                    feeRate: new Decimal("0"),
                    accountEquity: new Decimal("10000"),
                    candlesFor: () => candles,
                    t: makeTranslator(en as Record<string, unknown>),
                    onsave,
                    onsaveandstart: vi.fn(async () => null),
                    oncancel: vi.fn(),
                },
            });
            flushSync();
            return onsave;
        }

        function chooseRelative(): void {
            const select = host.querySelector<HTMLSelectElement>("#grid-create-range-mode")!;
            select.value = "relative";
            select.dispatchEvent(new Event("change", { bubbles: true }));
            flushSync();
        }

        it.each([".5", ",5"])("BUG-1028: completes %s on leaving and saves it as 0.5", (typed) => {
            const onsave = mountCreate();
            chooseRelative();
            const below = host.querySelector<HTMLInputElement>("#grid-create-below")!;
            setInput(below, typed);
            below.dispatchEvent(new Event("blur"));
            flushSync();
            expect(below.value).toBe("0.5");

            setInput(host.querySelector<HTMLInputElement>("#grid-create-above")!, "6");
            setInput(host.querySelector<HTMLInputElement>("#grid-create-stop")!, "9");
            setInput(host.querySelector<HTMLInputElement>("#grid-create-levels")!, "4");
            setInput(host.querySelector<HTMLInputElement>("#grid-create-budget")!, "4000");
            host.querySelector<HTMLButtonElement>('[data-testid="grid-editor-save"]')!.click();
            flushSync();

            expect(onsave).toHaveBeenCalledTimes(1);
            const doc = onsave.mock.calls[0][0] as GridDocument;
            expect(doc.relative_range?.below_pct).toBe("0.5");
        });

        it("BUG-1028: keeps unreadable text, marks it and saves nothing", () => {
            const onsave = mountCreate();
            chooseRelative();
            const below = host.querySelector<HTMLInputElement>("#grid-create-below")!;
            setInput(below, "1.000,5");
            below.dispatchEvent(new Event("blur"));
            flushSync();
            setInput(host.querySelector<HTMLInputElement>("#grid-create-above")!, "6");
            setInput(host.querySelector<HTMLInputElement>("#grid-create-stop")!, "9");
            setInput(host.querySelector<HTMLInputElement>("#grid-create-levels")!, "4");
            setInput(host.querySelector<HTMLInputElement>("#grid-create-budget")!, "4000");
            host.querySelector<HTMLButtonElement>('[data-testid="grid-editor-save"]')!.click();
            flushSync();

            expect(below.value).toBe("1.000,5");
            expect(below.dataset.unreadable).toBe("true");
            expect(onsave).not.toHaveBeenCalled();
        });

        it("writes a relative range and a start trigger instead of prices, and drops an empty stop-out row", () => {
            const onsave = mountCreate();
            chooseRelative();
            expect(host.querySelector("#grid-create-lower")).toBeNull();
            setInput(host.querySelector<HTMLInputElement>("#grid-create-below")!, "4");
            setInput(host.querySelector<HTMLInputElement>("#grid-create-above")!, "6");
            setInput(host.querySelector<HTMLInputElement>("#grid-create-stop")!, "9");
            setInput(host.querySelector<HTMLInputElement>("#grid-create-levels")!, "4");
            setInput(host.querySelector<HTMLInputElement>("#grid-create-budget")!, "4000");
            host.querySelector<HTMLButtonElement>('[data-testid="grid-trigger-add"]')!.click();
            flushSync();
            setInput(host.querySelector<HTMLInputElement>("#grid-create-trigger-value")!, "60000");

            host.querySelector<HTMLButtonElement>('[data-testid="grid-editor-save"]')!.click();
            flushSync();

            expect(host.querySelector('[data-testid="grid-editor-refusal"]')).toBeNull();
            expect(onsave).toHaveBeenCalledTimes(1);
            const doc = onsave.mock.calls[0][0] as GridDocument;
            expect(doc.relative_range).toEqual({ below_pct: "4", above_pct: "6", stop_pct: "9" });
            expect(doc.lower_price).toBeUndefined();
            expect(doc.upper_price).toBeUndefined();
            expect(doc.stop_out).toEqual([]);
            expect(doc.start_trigger).toMatchObject({
                kind: "compare",
                op: "gte",
                right: { kind: "constant", value: "60000" },
            });
            // The arm label replaces the start label once a trigger is set.
            expect(
                host.querySelector('[data-testid="grid-editor-save-start"]')?.textContent?.trim(),
            ).toBe(lookup(en as Record<string, unknown>, "settings.automation.grid.saveAndArm"));
        });

        it("refuses a long stop that does not lie below the lower edge", () => {
            const onsave = mountCreate();
            chooseRelative();
            setInput(host.querySelector<HTMLInputElement>("#grid-create-below")!, "5");
            setInput(host.querySelector<HTMLInputElement>("#grid-create-stop")!, "5");

            host.querySelector<HTMLButtonElement>('[data-testid="grid-editor-save"]')!.click();
            flushSync();

            expect(onsave).not.toHaveBeenCalled();
            expect(host.querySelector('[data-testid="grid-editor-refusal"]')?.textContent?.trim()).toBe(
                lookup(en as Record<string, unknown>, "settings.automation.grid.relativeStopInvalidLong"),
            );
        });

        it("estimates the range at the current price and says the run anchors on a closed candle", () => {
            const candles: EvaluationCandle[] = [
                { open_time_ms: 0, open: "50000", high: "50000", low: "50000", close: "50000", volume: "1" },
            ];
            mountCreate(vi.fn(() => null), candles);
            chooseRelative();
            const estimate = host.querySelector('[data-testid="grid-relative-estimate"]')?.textContent ?? "";
            expect(estimate).toContain("47500 – 52500");
            expect(estimate).toContain("stop 45000");
            // The price is the forming candle's close, so the label must not call
            // it a close, and the run anchors on a different (closed) candle.
            expect(estimate).toContain("current price");
            expect(estimate).toContain("last closed candle");
        });
    });

    describe("FEAT-0871 — a neutral grid", () => {
        function mountNeutral(onsave = vi.fn((_doc: GridDocument) => null as string | null)) {
            const close = "42100";
            const candles: EvaluationCandle[] = [
                { open_time_ms: 3_600_000, open: close, high: close, low: close, close, volume: "1" },
            ];
            component = mount(GridBotEditor, {
                target: host,
                props: {
                    // FEAT-0876: the account's leverage prefills the grid's own.
                    leverageFor: () => new Decimal("10"),
                    grid: null,
                    feeRate: new Decimal("0.0006"),
                    accountEquity: new Decimal("10000"),
                    candlesFor: () => candles,
                    t: makeTranslator(en as Record<string, unknown>),
                    onsave,
                    oncancel: vi.fn(),
                },
            });
            flushSync();
            fillCreateGrid(host);
            const side = host.querySelector<HTMLSelectElement>("#grid-create-side")!;
            side.value = "neutral";
            side.dispatchEvent(new Event("change", { bubbles: true }));
            flushSync();
            host.querySelector<HTMLButtonElement>('[data-testid="grid-stopout-add"]')!.click();
            flushSync();
            const op = host.querySelector<HTMLSelectElement>("#grid-create-stopout-1-op")!;
            op.value = "gte";
            op.dispatchEvent(new Event("change", { bubbles: true }));
            setInput(host.querySelector<HTMLInputElement>("#grid-create-stopout-1-value")!, "46000");
            flushSync();
            return onsave;
        }

        it("FEAT-0982: announces the liquidation warning of each direction", () => {
            mountNeutral();
            setInput(host.querySelector<HTMLInputElement>("#grid-create-leverage")!, "100");

            expect(host.querySelectorAll('[data-testid="grid-liquidation-warning"]')).toHaveLength(2);
            const status = host.querySelector('[data-testid="grid-liquidation-status"]')!.textContent ?? "";
            expect(status.split(lookup(en as Record<string, unknown>, "settings.automation.grid.liquidationInsideRange"))).toHaveLength(3);
            expect(status).toContain(lookup(en as Record<string, unknown>, "settings.automation.grid.directionShort"));
        });

        it("refuses to save an absolute neutral grid with a price stop on one side only", () => {
            const onsave = vi.fn((_doc: GridDocument) => null as string | null);
            const candles: EvaluationCandle[] = [
                { open_time_ms: 3_600_000, open: "42100", high: "42100", low: "42100", close: "42100", volume: "1" },
            ];
            component = mount(GridBotEditor, {
                target: host,
                props: {
                    // FEAT-0876: the account's leverage prefills the grid's own.
                    leverageFor: () => new Decimal("10"),
                    grid: null,
                    feeRate: new Decimal("0.0006"),
                    accountEquity: new Decimal("10000"),
                    candlesFor: () => candles,
                    t: makeTranslator(en as Record<string, unknown>),
                    onsave,
                    oncancel: vi.fn(),
                },
            });
            flushSync();
            fillCreateGrid(host);
            const side = host.querySelector<HTMLSelectElement>("#grid-create-side")!;
            side.value = "neutral";
            side.dispatchEvent(new Event("change", { bubbles: true }));
            flushSync();

            host.querySelector<HTMLButtonElement>('[data-testid="grid-editor-save"]')!.click();
            flushSync();
            expect(onsave).not.toHaveBeenCalled();
            expect(host.querySelector('[data-testid="grid-editor-refusal"]')?.textContent?.trim()).toBe(
                lookup(en as Record<string, unknown>, "settings.automation.grid.stopOutBothSidesNeutral"),
            );
        });

        it("shows the buffer line and the worst case of each side, and saves a neutral grid", () => {
            const onsave = mountNeutral();

            expect(spoken(host.querySelector('[data-testid="grid-buffer-line"]'))).toContain(
                "Buffer line at 42,000",
            );
            const long = spoken(host.querySelector('[data-testid="grid-worst-case-long"]'));
            const short = spoken(host.querySelector('[data-testid="grid-worst-case-short"]'));
            // The test translator leaves ICU plurals unresolved; the app resolves them.
            expect(long).toContain("Long side");
            expect(long).toContain("38,000");
            expect(short).toContain("Short side");
            expect(short).toContain("46,000");
            // Nothing lies on the losing side of the price a neutral grid splits at.
            expect(host.querySelector("#grid-create-open-on-start")).toBeNull();
            // Nor a profitable direction to trail in (FEAT-0872).
            expect(host.querySelector("#grid-create-trailing")).toBeNull();

            host.querySelector<HTMLButtonElement>('[data-testid="grid-editor-save"]')!.click();
            flushSync();
            const saved = onsave.mock.calls[0][0] as GridDocument;
            expect(saved.side).toBe("neutral");
            expect(saved.stop_out).toHaveLength(2);
            expect("open_on_start" in saved).toBe(false);
            expect("trailing" in saved).toBe(false);
        });
    });

    describe("FEAT-0872 — trailing", () => {
        function mountTrailing(onsave = vi.fn((_doc: GridDocument) => null as string | null)) {
            const close = "42500";
            const candles: EvaluationCandle[] = [
                { open_time_ms: 3_600_000, open: close, high: close, low: close, close, volume: "1" },
            ];
            component = mount(GridBotEditor, {
                target: host,
                props: {
                    // FEAT-0876: the account's leverage prefills the grid's own.
                    leverageFor: () => new Decimal("10"),
                    grid: null,
                    feeRate: new Decimal("0.0006"),
                    accountEquity: new Decimal("10000"),
                    candlesFor: () => candles,
                    t: makeTranslator(en as Record<string, unknown>),
                    onsave,
                    oncancel: vi.fn(),
                },
            });
            flushSync();
            fillCreateGrid(host);
            return onsave;
        }

        function turnOn(): void {
            const box = host.querySelector<HTMLInputElement>("#grid-create-trailing")!;
            box.checked = true;
            box.dispatchEvent(new Event("change", { bubbles: true }));
            flushSync();
        }

        const save = () => {
            host.querySelector<HTMLButtonElement>('[data-testid="grid-editor-save"]')!.click();
            flushSync();
        };

        it("is off by default and saves no trailing field", () => {
            const onsave = mountTrailing();
            expect(host.querySelector<HTMLInputElement>("#grid-create-trailing")!.checked).toBe(false);
            expect(host.querySelector("#grid-create-trail-limit")).toBeNull();
            save();
            expect("trailing" in (onsave.mock.calls[0][0] as GridDocument)).toBe(false);
        });

        it("shows how far the range can move and saves both bounds", () => {
            const onsave = mountTrailing();
            turnOn();
            setInput(host.querySelector<HTMLInputElement>("#grid-create-trail-max")!, "5");
            setInput(host.querySelector<HTMLInputElement>("#grid-create-trail-limit")!, "50000");
            flushSync();
            // 40000–44000 in steps of 1000: the limit allows six, max_shifts five.
            expect(host.querySelector('[data-testid="grid-trail-reach"]')!.textContent).toContain(
                "At most 5 steps; the range then spans about 45,000 – 49,000",
            );
            save();
            const saved = onsave.mock.calls[0][0] as GridDocument;
            expect(saved.trailing).toEqual({ max_shifts: 5, limit_price: "50000" });
        });

        it("refuses a limit that does not lie beyond the range in the direction it trails", () => {
            const onsave = mountTrailing();
            turnOn();
            setInput(host.querySelector<HTMLInputElement>("#grid-create-trail-limit")!, "43000");
            flushSync();
            save();
            expect(onsave).not.toHaveBeenCalled();
            expect(host.querySelector('[data-testid="grid-editor-refusal"]')?.textContent?.trim()).toBe(
                lookup(en as Record<string, unknown>, "settings.automation.grid.trailingLimitInvalidLong"),
            );
        });

        it("refuses a step count outside 1 to 1000", () => {
            const onsave = mountTrailing();
            turnOn();
            setInput(host.querySelector<HTMLInputElement>("#grid-create-trail-max")!, "0");
            setInput(host.querySelector<HTMLInputElement>("#grid-create-trail-limit")!, "50000");
            flushSync();
            save();
            expect(onsave).not.toHaveBeenCalled();
            expect(host.querySelector('[data-testid="grid-editor-refusal"]')?.textContent).toContain("1 to 1,000");
        });

        it("drops trailing when the grid becomes neutral", () => {
            const onsave = mountTrailing();
            turnOn();
            setInput(host.querySelector<HTMLInputElement>("#grid-create-trail-limit")!, "50000");
            const side = host.querySelector<HTMLSelectElement>("#grid-create-side")!;
            side.value = "neutral";
            side.dispatchEvent(new Event("change", { bubbles: true }));
            flushSync();
            host.querySelector<HTMLButtonElement>('[data-testid="grid-stopout-add"]')!.click();
            flushSync();
            const op = host.querySelector<HTMLSelectElement>("#grid-create-stopout-1-op")!;
            op.value = "gte";
            op.dispatchEvent(new Event("change", { bubbles: true }));
            setInput(host.querySelector<HTMLInputElement>("#grid-create-stopout-1-value")!, "46000");
            flushSync();
            save();
            expect("trailing" in (onsave.mock.calls[0][0] as GridDocument)).toBe(false);
        });
    });

    describe("FEAT-0870 — open position on start", () => {
        function mountAt(close: string, onsave = vi.fn(() => null)) {
            const candles: EvaluationCandle[] = [
                { open_time_ms: 3_600_000, open: close, high: close, low: close, close, volume: "1" },
            ];
            component = mount(GridBotEditor, {
                target: host,
                props: {
                    // FEAT-0876: the account's leverage prefills the grid's own.
                    leverageFor: () => new Decimal("10"),
                    grid: null,
                    feeRate: new Decimal("0.0006"),
                    accountEquity: new Decimal("10000"),
                    candlesFor: () => candles,
                    t: makeTranslator(en as Record<string, unknown>),
                    onsave,
                    oncancel: vi.fn(),
                },
            });
            flushSync();
            fillCreateGrid(host);
            return onsave;
        }

        function checkOpenOnStart(): void {
            const box = host.querySelector<HTMLInputElement>("#grid-create-open-on-start")!;
            box.checked = true;
            box.dispatchEvent(new Event("change", { bubbles: true }));
            flushSync();
        }

        it("is off by default and saves no open_on_start field", () => {
            const onsave = mountAt("42500");
            expect(host.querySelector<HTMLInputElement>("#grid-create-open-on-start")!.checked).toBe(false);
            expect(host.querySelector('[data-testid="grid-immediate-entry"]')).toBeNull();

            host.querySelector<HTMLButtonElement>('[data-testid="grid-editor-save"]')!.click();
            flushSync();
            const saved = onsave.mock.calls[0][0] as GridDocument;
            expect("open_on_start" in saved).toBe(false);
        });

        it("shows what opens at once at the current price and saves the option", () => {
            const onsave = mountAt("42500");
            checkOpenOnStart();

            const entry = host.querySelector<HTMLElement>('[data-testid="grid-immediate-entry"]');
            expect(entry).not.toBeNull();
            expect(spoken(entry)).toContain("taker fee");
            expect(spoken(entry)).not.toContain("nothing opens");
            expect(spoken(entry)).toContain("Estimated at the last closed candle");

            host.querySelector<HTMLButtonElement>('[data-testid="grid-editor-save"]')!.click();
            flushSync();
            const saved = onsave.mock.calls[0][0] as GridDocument;
            expect(saved.open_on_start).toBe(true);
        });

        it("says nothing opens when the price is above every long level", () => {
            mountAt("45000");
            checkOpenOnStart();
            expect(spoken(host.querySelector('[data-testid="grid-immediate-entry"]'))).toContain(
                "nothing opens at once",
            );
        });

        it("counts the levels that rest now and the ones that wait for the price", () => {
            // Lines 40000…44000, long: the levels opening at 40000, 41000 and
            // 42000 rest below 42500; the one at 43000 waits (BUG-0875).
            mountAt("42500");
            const split = () => host.querySelector('[data-testid="grid-level-split"]')?.textContent?.trim();
            expect(split()).toBe("4 levels · 3 resting · 1 waiting");

            checkOpenOnStart();
            expect(split()).toBe("4 levels · 3 resting · 1 taken at start");
        });

        it("is paper only: a live grid offers it disabled and never saves it", () => {
            const onsave = vi.fn(() => null);
            component = mount(GridBotEditor, {
                target: host,
                props: {
                    grid: { ...editableGrid, consequence_level: "send", open_on_start: true },
                    feeRate: new Decimal("0.0006"),
                    accountEquity: new Decimal("10000"),
                    t: makeTranslator(en as Record<string, unknown>),
                    onsave,
                    oncancel: vi.fn(),
                },
            });
            flushSync();

            const box = host.querySelector<HTMLInputElement>("#grid-edit-grid-edit-open-on-start")!;
            expect(box.disabled).toBe(true);
            expect(host.querySelector('[data-testid="grid-open-on-start-paper-only"]')?.textContent).toContain(
                "paper only",
            );
            host.querySelector<HTMLButtonElement>('[data-testid="grid-editor-save"]')!.click();
            flushSync();
            expect(onsave).toHaveBeenCalledTimes(1);
            expect("open_on_start" in (onsave.mock.calls[0][0] as GridDocument)).toBe(false);
        });
    });

    describe("FEAT-0874 — the liquidation gate of a start", () => {
        const knownTiers = [
            { level: 1, startValue: null, endValue: null, leverage: 125, maintenanceMarginRate: new Decimal("0.004") },
        ];

        function mountGate(
            leverage: string,
            tiers: typeof knownTiers | undefined,
            onsaveandstart = vi.fn(async (_doc: GridDocument, _options?: { confirmLiquidationRisk?: boolean }) => null as string | null),
        ) {
            component = mount(GridBotEditor, {
                target: host,
                props: {
                    grid: null,
                    feeRate: new Decimal("0.0006"),
                    accountEquity: new Decimal("10000"),
                    leverageFor: () => new Decimal(leverage),
                    tiersFor: () => tiers,
                    t: makeTranslator(en as Record<string, unknown>),
                    onsave: vi.fn(() => null),
                    onsaveandstart,
                    oncancel: vi.fn(),
                },
            });
            flushSync();
            fillCreateGrid(host);
            return onsaveandstart;
        }

        function openStart(): HTMLDialogElement {
            const dialog = host.querySelector<HTMLDialogElement>('[data-testid="grid-start-confirm"]')!;
            ensureDialogMethods(dialog);
            host.querySelector<HTMLButtonElement>('[data-testid="grid-editor-save-start"]')!.click();
            flushSync();
            return dialog;
        }

        it("refuses a start that liquidates before the stop and applies the safe leverage in one click", () => {
            mountGate("50", knownTiers);

            const gate = host.querySelector('[data-testid="grid-liquidation-gate"]');
            expect(gate?.textContent).toContain("liquidated before its stop fires");
            // FEAT-0982 review — the refusal is also in the polite status, statically worded.
            expect(host.querySelector('[data-testid="grid-liquidation-status"]')?.textContent).toContain(
                lookup(en as Record<string, unknown>, "settings.automation.grid.liquidationGateBeforeStopShort"),
            );
            expect(gate?.getAttribute("role")).toBeNull();
            const apply = host.querySelector<HTMLButtonElement>('[data-testid="grid-apply-safe-leverage"]')!;
            const safe = /Use (\d+)x/.exec(apply.textContent ?? "")?.[1];
            expect(safe).toBeDefined();
            expect(Number(safe)).toBeLessThan(50);

            const dialog = openStart();
            expect(host.querySelector<HTMLButtonElement>("#grid-create-start-confirm-execute")!.disabled).toBe(true);
            dialog.close();

            apply.click();
            flushSync();
            expect(host.querySelector<HTMLInputElement>("#grid-create-leverage")!.value).toBe(safe);
            expect(host.querySelector('[data-testid="grid-liquidation-gate"]')).toBeNull();
        });

        it("FEAT-0982: announces a leverage above the tier's limit, as warning and as refused start", () => {
            mountGate("50", [{ ...knownTiers[0], leverage: 20 }]);

            const status = host.querySelector('[data-testid="grid-liquidation-status"]')!.textContent;
            expect(status).toContain(
                lookup(en as Record<string, unknown>, "settings.automation.grid.liquidationAboveMaxShort"),
            );
            expect(status).toContain(
                lookup(en as Record<string, unknown>, "settings.automation.grid.liquidationGateAboveLimitShort"),
            );
        });

        it("FEAT-0982: marks the editor busy while the start runs", async () => {
            let finish: (error: null) => void = () => {};
            mountGate(
                "2",
                knownTiers,
                vi.fn(
                    (_doc: GridDocument, _options?: { confirmLiquidationRisk?: boolean }) =>
                        new Promise<string | null>((resolve) => (finish = resolve)),
                ),
            );
            const editor = host.querySelector('[data-testid="grid-bot-editor"]')!;
            openStart();
            expect(editor.getAttribute("aria-busy")).toBe("false");

            host.querySelector<HTMLButtonElement>("#grid-create-start-confirm-execute")!.click();
            flushSync();

            expect(editor.getAttribute("aria-busy")).toBe("true");
            finish(null);
            await vi.waitFor(() => expect(editor.getAttribute("aria-busy")).toBe("false"));
        });

        it("starts without a confirmation when the liquidation lies beyond the stop", async () => {
            const onsaveandstart = mountGate("2", knownTiers);
            openStart();

            expect(host.querySelector('[data-testid="grid-liquidation-risk"]')).toBeNull();
            host.querySelector<HTMLButtonElement>("#grid-create-start-confirm-execute")!.click();
            await vi.waitFor(() => expect(onsaveandstart).toHaveBeenCalledTimes(1));
            expect(onsaveandstart.mock.calls[0][1]).toBeUndefined();
        });

        it("needs the named risk accepted when the tiers are unknown, and passes the acceptance on", async () => {
            const onsaveandstart = mountGate("2", undefined);
            openStart();

            const risk = host.querySelector('[data-testid="grid-liquidation-risk"]');
            expect(risk?.textContent).toContain("maintenance tiers are not loaded");
            const execute = host.querySelector<HTMLButtonElement>("#grid-create-start-confirm-execute")!;
            expect(execute.disabled).toBe(true);

            const accept = host.querySelector<HTMLInputElement>('[data-testid="grid-liquidation-risk-accept"]')!;
            accept.checked = true;
            accept.dispatchEvent(new Event("change", { bubbles: true }));
            flushSync();
            expect(execute.disabled).toBe(false);
            execute.click();

            await vi.waitFor(() => expect(onsaveandstart).toHaveBeenCalledTimes(1));
            expect(onsaveandstart.mock.calls[0][1]).toEqual({ confirmLiquidationRisk: true });
        });
    });

    describe("FEAT-0867 / FEAT-0869 — the liquidation estimate at the grid's own leverage", () => {
        // A grid stored before every grid had to state its leverage.
        const storedGrid: GridDocument = {
            kind: "grid",
            schema_version: 1,
            id: "grid-old",
            name: "Old grid",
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
        };

        function mountAt(
            leverage: string,
            onsave = vi.fn((_doc: GridDocument) => null as string | null),
        ) {
            component = mount(GridBotEditor, {
                target: host,
                props: {
                    grid: null,
                    feeRate: new Decimal("0.0006"),
                    accountEquity: new Decimal("10000"),
                    leverageFor: () => new Decimal(leverage),
                    t: makeTranslator(en as Record<string, unknown>),
                    onsave,
                    oncancel: vi.fn(),
                },
            });
            flushSync();
            fillCreateGrid(host);
            return onsave;
        }

        function save(): void {
            host.querySelector<HTMLButtonElement>('[data-testid="grid-editor-save"]')!.click();
            flushSync();
        }

        it("warns when a highly levered ladder liquidates inside its range", () => {
            mountAt("50");

            // 43 000 x (1 - 1/50) is about 42 166 with the fee taken from margin:
            // liquidated before the 42 000 level fills.
            const estimate = spoken(host.querySelector('[data-testid="grid-liquidation"]'));
            expect(estimate).toContain("after 1 of 4 opening levels");
            const warning = host.querySelector('[data-testid="grid-liquidation-warning"]');
            expect(warning?.textContent).toContain(
                lookup(en as Record<string, unknown>, "settings.automation.grid.liquidationInsideRange"),
            );
            expect(warning?.textContent).toContain("stop-out at 38,000");
            // No tiers were supplied, so the estimate says it assumes no maintenance.
            expect(estimate).toContain(
                lookup(en as Record<string, unknown>, "settings.automation.grid.liquidationMaintenanceUnknown"),
            );
        });

        it("FEAT-0982: announces the warning set once, in a status region that typing does not reword", () => {
            mountAt("50");

            const warning = host.querySelector('[data-testid="grid-liquidation-warning"]');
            expect(warning?.getAttribute("role")).toBeNull();
            const status = host.querySelector('[data-testid="grid-liquidation-status"]')!;
            const before = status.textContent?.trim();
            expect(before).toContain(
                lookup(en as Record<string, unknown>, "settings.automation.grid.liquidationInsideRange"),
            );

            // Still inside the range at 49x: the estimate moves, the warning set does not.
            setInput(host.querySelector<HTMLInputElement>("#grid-create-leverage")!, "49");
            expect(host.querySelector('[data-testid="grid-liquidation-status"]')).toBe(status);
            expect(status.textContent?.trim()).toBe(before);
        });

        it("FEAT-0982: has its status region before there is anything to announce", () => {
            component = mount(GridBotEditor, {
                target: host,
                props: {
                    grid: null,
                    feeRate: new Decimal("0.0006"),
                    accountEquity: new Decimal("10000"),
                    leverageFor: () => new Decimal("50"),
                    t: makeTranslator(en as Record<string, unknown>),
                    onsave: vi.fn(() => null),
                    oncancel: vi.fn(),
                },
            });
            flushSync();
            const status = host.querySelector('[data-testid="grid-liquidation-status"]')!;
            expect(status, "no status region before the preview").not.toBeNull();
            expect(status.textContent?.trim()).toBe("");

            fillCreateGrid(host);

            expect(host.querySelector('[data-testid="grid-liquidation-status"]')).toBe(status);
            expect(status.textContent).toContain(lookup(en as Record<string, unknown>, "settings.automation.grid.liquidationInsideRange"));
            expect(host.querySelector("h3")).not.toBeNull();
            expect(host.querySelector('[data-testid="grid-start-confirm"] h5')).toBeNull();
        });

        it("FEAT-0982: gives every operator select an accessible name", () => {
            mountAt("10");
            const label = lookup(en as Record<string, unknown>, "dashboard.alerts.combo.relationLabel");
            expect(host.querySelector("#grid-create-stopout-0-op")?.getAttribute("aria-label")).toBe(`${label} 1`);
            host.querySelector<HTMLButtonElement>('[data-testid="grid-stopout-add"]')!.click();
            flushSync();
            expect(host.querySelector("#grid-create-stopout-1-op")?.getAttribute("aria-label")).toBe(`${label} 2`);

            host.querySelector<HTMLButtonElement>('[data-testid="grid-trigger-add"]')!.click();
            flushSync();
            expect(host.querySelector("#grid-create-trigger-op")?.getAttribute("aria-label")).toBe(
                `${lookup(en as Record<string, unknown>, "settings.automation.grid.startTriggerTitle")} – ${label}`,
            );

            host.querySelector<HTMLButtonElement>('[data-testid="grid-trend-add"]')!.click();
            flushSync();
            expect(host.querySelector("#grid-create-trend-op")?.getAttribute("aria-label")).toBe(
                `${lookup(en as Record<string, unknown>, "settings.automation.grid.trendFilterTitle")} – ${label}`,
            );
        });

        it("shows the estimate without a warning when the liquidation lies beyond the stop-out", () => {
            mountAt("2");

            expect(spoken(host.querySelector('[data-testid="grid-liquidation"]'))).toContain(
                "after 4 of 4 opening levels",
            );
            expect(host.querySelector('[data-testid="grid-liquidation-warning"]')).toBeNull();
        });

        it("estimates at the leverage typed into the grid, not the account's", () => {
            mountAt("2");
            expect(spoken(host.querySelector('[data-testid="grid-liquidation"]'))).toContain(
                "after 4 of 4 opening levels",
            );

            setInput(host.querySelector<HTMLInputElement>("#grid-create-leverage")!, "50");

            const estimate = spoken(host.querySelector('[data-testid="grid-liquidation"]'));
            expect(estimate).toContain("after 1 of 4 opening levels");
            expect(estimate).toContain("at 50x");
        });

        it("writes the stated leverage into the document", () => {
            const onsave = mountAt("10");
            setInput(host.querySelector<HTMLInputElement>("#grid-create-leverage")!, "7");
            save();

            expect(onsave).toHaveBeenCalledTimes(1);
            expect((onsave.mock.calls[0][0] as GridDocument).leverage).toBe("7");
        });

        it("prefills the account's leverage and writes it into the document — FEAT-0876", () => {
            const onsave = mountAt("12");
            expect(host.querySelector<HTMLInputElement>("#grid-create-leverage")!.value).toBe("12");
            save();

            expect(onsave).toHaveBeenCalledTimes(1);
            expect((onsave.mock.calls[0][0] as GridDocument).leverage).toBe("12");
        });

        it("refuses to save a grid without a leverage — FEAT-0876", () => {
            const onsave = mountAt("10");
            const input = host.querySelector<HTMLInputElement>("#grid-create-leverage")!;
            setInput(input, "");
            save();

            expect(onsave).not.toHaveBeenCalled();
            expect(input.getAttribute("aria-invalid")).toBe("true");
            expect(host.textContent).toContain(
                lookup(en as Record<string, unknown>, "settings.automation.grid.leverageRequired"),
            );
        });

        it("prefills a stored grid without a leverage with the account's — FEAT-0876", () => {
            const onsave = vi.fn((_doc: GridDocument) => null as string | null);
            component = mount(GridBotEditor, {
                target: host,
                props: {
                    grid: { ...storedGrid, id: "grid-old" },
                    feeRate: new Decimal("0.0006"),
                    accountEquity: new Decimal("10000"),
                    leverageFor: () => new Decimal("8"),
                    t: makeTranslator(en as Record<string, unknown>),
                    onsave,
                    oncancel: vi.fn(),
                },
            });
            flushSync();

            expect(host.querySelector<HTMLInputElement>("#grid-edit-grid-old-leverage")!.value).toBe("8");
            host.querySelector<HTMLButtonElement>('[data-testid="grid-editor-save"]')!.click();
            flushSync();
            expect((onsave.mock.calls[0][0] as GridDocument).leverage).toBe("8");
        });

        it.each(["0", "126", "2.5", "x"])("refuses leverage %s and saves nothing", (value) => {
            const onsave = mountAt("10");
            const input = host.querySelector<HTMLInputElement>("#grid-create-leverage")!;
            setInput(input, value);
            save();

            expect(onsave).not.toHaveBeenCalled();
            expect(input.getAttribute("aria-invalid")).toBe("true");
            expect(host.textContent).toContain("Leverage must be a whole number from 1 to 125");
        });
    });
});
