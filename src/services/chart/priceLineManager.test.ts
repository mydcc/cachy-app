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

// @vitest-environment happy-dom

import { describe, it, expect, vi, beforeEach, onTestFinished } from "vitest";
import { Decimal } from "decimal.js";
import {
    PriceLineManager,
    type PriceLineHandle,
    type PriceLineHostSeries,
} from "./priceLineManager";

/**
 * A fake series that mirrors just enough of `ISeriesApi<"Candlestick">` for
 * the manager: creates real handle objects (so `applyOptions`/`options()`
 * round-trip), and maps between price and Y with a trivial 1-price-per-px
 * scale so tests can pick coordinates without a real chart.
 */
function makeFakeSeries() {
    const lines = new Map<PriceLineHandle, { price: number; title: string; lineWidth?: number; lineStyle?: number }>();

    const series: PriceLineHostSeries = {
        createPriceLine(options) {
            const state: { price: number; title: string; lineWidth?: number; lineStyle?: number } = {
                price: options.price,
                title: options.title,
                lineWidth: options.lineWidth,
                lineStyle: options.lineStyle,
            };
            const handle: PriceLineHandle = {
                applyOptions(next) {
                    if (next.price !== undefined) state.price = next.price;
                    if (next.title !== undefined) state.title = next.title;
                    if (next.lineWidth !== undefined) state.lineWidth = next.lineWidth;
                    if (next.lineStyle !== undefined) state.lineStyle = next.lineStyle;
                },
                options: () => ({ ...state }),
            };
            lines.set(handle, state);
            return handle;
        },
        removePriceLine(line) {
            lines.delete(line);
        },
        // price === Y: line at price 100 sits at coordinate 100.
        priceToCoordinate: (price) => price,
        coordinateToPrice: (coordinate) => coordinate,
    };

    return { series, lines };
}

type PlanSpec = { orderId: string; triggerPrice: Decimal } | null;
type Overrides = Partial<Parameters<PriceLineManager["update"]>[0]> & { takeProfit?: PlanSpec; stopLoss?: PlanSpec };

/** One take-profit and one stop of the position, each closing all of it. */
function baseInput(overrides: Overrides = {}) {
    const { takeProfit, stopLoss, levels, ...rest } = rawInput(overrides);
    const owner = rest.position ? { side: rest.position.side, entryPrice: rest.position.entryPrice } : null;
    const level = (kind: "takeProfit" | "stopLoss", plan: PlanSpec) =>
        plan ? [{ ...plan, kind, owner, quantity: owner ? new Decimal(1) : null }] : [];
    return {
        ...rest,
        levels: levels ?? [...level("takeProfit", takeProfit ?? null), ...level("stopLoss", stopLoss ?? null)],
    };
}

function rawInput(overrides: Overrides) {
    return {
        position: {
            side: "long" as const,
            entryPrice: new Decimal(100),
            liquidationPrice: new Decimal(80),
            breakEvenPrice: new Decimal(101),
        },
        levels: undefined as Parameters<PriceLineManager["update"]>[0]["levels"] | undefined,
        takeProfit: { orderId: "tp-1", triggerPrice: new Decimal(120) } as PlanSpec,
        stopLoss: { orderId: "sl-1", triggerPrice: new Decimal(90) } as PlanSpec,
        tickSize: new Decimal(1),
        readOnly: false,
        labels: {
            entry: "Entry",
            liquidation: "Liq.",
            breakEven: "B/E",
            takeProfit: "TP",
            stopLoss: "SL",
            buyLimit: "Buy Limit",
            sellLimit: "Sell Limit",
            gridBuyLimit: "Grid Buy Limit",
            gridSellLimit: "Grid Sell Limit",
        },
        colors: {
            entry: "#787b86",
            liquidation: "#ef5350",
            breakEven: "#ffb300",
            takeProfit: "#26a69a",
            stopLoss: "#ef5350",
            pendingOrder: "#787b86",
        },
        ...overrides,
    };
}

function mouseEvent(type: string, clientY: number): MouseEvent {
    return new MouseEvent(type, { clientY, bubbles: true, cancelable: true });
}

describe("PriceLineManager — rendering", () => {
    it("creates Entry, Liquidation, TP and SL lines at their given prices", () => {
        const { series, lines } = makeFakeSeries();
        const manager = new PriceLineManager(series);

        manager.update(baseInput());

        const prices = [...lines.values()].map((l) => l.price).sort((a, b) => a - b);
        expect(prices).toEqual([80, 90, 100, 101, 120]);
    });

    it("renders a Break-Even line at position.breakEvenPrice", () => {
        const { series, lines } = makeFakeSeries();
        const manager = new PriceLineManager(series);

        manager.update(baseInput());

        const beLine = [...lines.values()].find((l) => l.title === "B/E");
        expect(beLine?.price).toBe(101);
    });

    it("omits and removes the Break-Even line when breakEvenPrice is non-finite", () => {
        const { series, lines } = makeFakeSeries();
        const manager = new PriceLineManager(series);

        manager.update(baseInput());
        expect([...lines.values()].some((l) => l.title === "B/E")).toBe(true);

        const base = baseInput();
        manager.update(
            baseInput({
                position: {
                    ...base.position!,
                    breakEvenPrice: new Decimal(Infinity),
                },
            }),
        );
        expect([...lines.values()].some((l) => l.title === "B/E")).toBe(false);
    });

    it("titles the position lines from the labels the host passes, not from hardcoded English", () => {
        const { series, lines } = makeFakeSeries();
        const manager = new PriceLineManager(series);

        manager.update(
            baseInput({
                labels: {
                    entry: "Einstieg",
                    liquidation: "Liquidierung",
                    breakEven: "Break-even",
                    takeProfit: "TP",
                    stopLoss: "SL",
                    buyLimit: "Kauf",
                    sellLimit: "Verkauf",
                    gridBuyLimit: "Grid-Kauf",
                    gridSellLimit: "Grid-Verkauf",
                },
            }),
        );

        const titles = [...lines.values()].map((l) => l.title);
        expect(titles).toContain("Einstieg");
        expect(titles).toContain("Liquidierung");
        expect(titles).toContain("Break-even");
        expect(titles).not.toContain("Entry");
        expect(titles).not.toContain("Liq.");
        expect(titles).not.toContain("B/E");
    });

    it("relabels an existing position line in place when the locale changes", () => {
        const { series, lines } = makeFakeSeries();
        const manager = new PriceLineManager(series);

        manager.update(baseInput());
        const before = lines.size;

        manager.update(
            baseInput({
                labels: {
                    entry: "Einstieg",
                    liquidation: "Liq.",
                    breakEven: "B/E",
                    takeProfit: "TP",
                    stopLoss: "SL",
                    buyLimit: "Kauf",
                    sellLimit: "Verkauf",
                    gridBuyLimit: "Grid-Kauf",
                    gridSellLimit: "Grid-Verkauf",
                },
            }),
        );

        // No new line objects: the title is patched through applyOptions.
        expect(lines.size).toBe(before);
        expect([...lines.values()].map((l) => l.title)).toContain("Einstieg");
        expect([...lines.values()].map((l) => l.title)).not.toContain("Entry");
    });

    it("puts price, percentage distance and projected PnL in the TP/SL titles", () => {
        const { series, lines } = makeFakeSeries();
        const manager = new PriceLineManager(series);

        manager.update(baseInput());

        const titles = [...lines.values()].map((l) => l.title);
        // +20 from a 100 entry, long, size 1 → +20.00% / +20.00
        expect(titles.some((t) => t.includes("TP") && t.includes("+20.00%") && t.includes("+20.00"))).toBe(true);
        // -10 from a 100 entry, long, size 1 → -10.00% / -10.00
        expect(titles.some((t) => t.includes("SL") && t.includes("-10.00%") && t.includes("-10.00"))).toBe(true);
    });

    it("titles the TP/SL and pending-order lines from the labels the host passes", () => {
        const { series, lines } = makeFakeSeries();
        const manager = new PriceLineManager(series);

        manager.update(
            baseInput({
                labels: {
                    entry: "Einstieg",
                    liquidation: "Liq.",
                    breakEven: "B/E",
                    takeProfit: "TP-Gewinn",
                    stopLoss: "SL-Verlust",
                    buyLimit: "Kauf",
                    sellLimit: "Verkauf",
                    gridBuyLimit: "Grid-Kauf",
                    gridSellLimit: "Grid-Verkauf",
                },
                pendingOrders: [
                    { orderId: "o-buy", price: new Decimal(98), side: "buy" },
                    { orderId: "o-sell", price: new Decimal(102), side: "sell" },
                    { orderId: "o-tp", price: new Decimal(130), side: "sell", kind: "takeProfit" },
                    { orderId: "o-sl", price: new Decimal(70), side: "buy", kind: "stopLoss" },
                ],
            }),
        );

        const titles = [...lines.values()].map((l) => l.title);

        // The singleton TP/SL lines and the bracket on a resting order both
        // read the label the host supplied, not a baked-in "TP"/"SL".
        expect(titles).toContain("TP-Gewinn: 120 (+20.00% / +20.00)");
        expect(titles).toContain("SL-Verlust: 90 (-10.00% / -10.00)");
        expect(titles).toContain("TP-Gewinn: 130");
        expect(titles).toContain("SL-Verlust: 70");

        // Resting entry orders: the side word comes from the host too.
        expect(titles).toContain("Kauf: 98");
        expect(titles).toContain("Verkauf: 102");

        expect(titles.some((t) => t.startsWith("TP: ") || t.startsWith("SL: "))).toBe(false);
        expect(titles.some((t) => t.startsWith("Buy") || t.startsWith("Sell"))).toBe(false);
    });

    it("extends label precision instead of reading '+0.00%' on micro distances", () => {
        const { series, lines } = makeFakeSeries();
        const manager = new PriceLineManager(series);

        // Entry 100 -> TP 100.001: a real, non-zero bracket of +0.001%
        // (+0.001 PnL at size 1). The old toFixed(2) labels collapsed this
        // to "+0.00% / +0.00".
        manager.update(
            baseInput({
                position: {
                    side: "long",
                    entryPrice: new Decimal(100),
                    liquidationPrice: new Decimal(80),
                    breakEvenPrice: new Decimal("100.0005"),
                },
                takeProfit: { orderId: "tp-micro", triggerPrice: new Decimal("100.001") },
            }),
        );

        const tpTitle = [...lines.values()].find((l) => l.title.startsWith("TP"))!.title;
        expect(tpTitle).toContain("+0.001%");
        expect(tpTitle).toContain("+0.001");
        expect(tpTitle).not.toContain("+0.00%");
    });

    it("removes a line when its plan disappears", () => {
        const { series, lines } = makeFakeSeries();
        const manager = new PriceLineManager(series);

        manager.update(baseInput());
        expect(lines.size).toBe(5);

        manager.update(baseInput({ takeProfit: null }));
        expect(lines.size).toBe(4);
    });

    it("clears every line on destroy", () => {
        const { series, lines } = makeFakeSeries();
        const manager = new PriceLineManager(series);

        manager.update(baseInput());
        manager.destroy();

        expect(lines.size).toBe(0);
    });

    it("clears pending-order lines on destroy, which needs the labels update() supplied", () => {
        const { series, lines } = makeFakeSeries();
        const manager = new PriceLineManager(series);

        // destroy() reads the labels off lastInput instead of taking its own
        // parameter, so it has to be exercised with pending-order lines
        // actually present — otherwise the branch is never reached.
        manager.update(
            baseInput({
                pendingOrders: [
                    { orderId: "o-buy", price: new Decimal(98), side: "buy" },
                    { orderId: "o-sell", price: new Decimal(102), side: "sell" },
                ],
            }),
        );
        expect(lines.size).toBe(7);

        manager.destroy();

        expect(lines.size).toBe(0);
    });

    it("does not throw when destroy() runs before any update()", () => {
        const { series } = makeFakeSeries();
        const manager = new PriceLineManager(series);

        // No update() means no lastInput, so the guarded sync is skipped and
        // `this.lastInput.labels` must never be dereferenced. A line-count
        // assertion here would be vacuous — nothing was ever created.
        expect(() => manager.destroy()).not.toThrow();
    });
});

describe("PriceLineManager — hover and drag", () => {
    let container: HTMLDivElement;

    beforeEach(() => {
        container = document.createElement("div");
        vi.spyOn(container, "getBoundingClientRect").mockReturnValue({
            top: 0,
            left: 0,
            bottom: 300,
            right: 300,
            width: 300,
            height: 300,
            x: 0,
            y: 0,
            toJSON: () => ({}),
        } as DOMRect);
    });

    it("shows a resize cursor when the mouse is within range of a draggable line", () => {
        const { series } = makeFakeSeries();
        const manager = new PriceLineManager(series);
        manager.attach(container);
        manager.update(baseInput());

        // SL line sits at price/coordinate 90.
        container.dispatchEvent(mouseEvent("mousemove", 90));
        expect(container.style.cursor).toBe("ns-resize");

        container.dispatchEvent(mouseEvent("mousemove", 200));
        expect(container.style.cursor).toBe("");
    });

    it("does not offer a drag cursor when the exchange doesn't support TP/SL edits", () => {
        const { series } = makeFakeSeries();
        const manager = new PriceLineManager(series);
        manager.attach(container);
        manager.update(baseInput({ readOnly: true }));

        container.dispatchEvent(mouseEvent("mousemove", 90));
        expect(container.style.cursor).toBe("");
    });

    it("drags the SL line, snapping to tick size, and reports the drop price", () => {
        const { series, lines } = makeFakeSeries();
        const onDrop = vi.fn();
        const manager = new PriceLineManager(series, { onDrop });
        manager.attach(container);
        manager.update(baseInput({ tickSize: new Decimal("0.5") }));

        container.dispatchEvent(mouseEvent("mousedown", 90));
        container.dispatchEvent(mouseEvent("mousemove", 95.2));

        const slLine = [...lines.entries()].find(([, l]) => l.title.startsWith("SL"))![0];
        // 95.2 snapped to the nearest 0.5 → 95.
        expect(slLine.options().price).toBe(95);

        window.dispatchEvent(new MouseEvent("mouseup"));
        expect(onDrop).toHaveBeenCalledTimes(1);
        const [kind, orderId, price] = onDrop.mock.calls[0];
        expect(kind).toBe("stopLoss");
        expect(orderId).toBe("sl-1");
        expect(price.toNumber()).toBe(95);
    });

    it("restores the original price and does not drop when Escape cancels the drag", () => {
        const { series, lines } = makeFakeSeries();
        const onDrop = vi.fn();
        const onDragCancel = vi.fn();
        const manager = new PriceLineManager(series, { onDrop, onDragCancel });
        manager.attach(container);
        manager.update(baseInput());

        container.dispatchEvent(mouseEvent("mousedown", 90));
        container.dispatchEvent(mouseEvent("mousemove", 70));

        const slLine = [...lines.entries()].find(([, l]) => l.title.startsWith("SL"))![0];
        expect(slLine.options().price).toBe(70);

        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));

        expect(slLine.options().price).toBe(90);
        expect(onDragCancel).toHaveBeenCalledWith("stopLoss");
        expect(onDrop).not.toHaveBeenCalled();
    });

    it("reports the exact snapped Decimal on drop instead of re-reading the float from the line", () => {
        const { series, lines } = makeFakeSeries();
        const onDrop = vi.fn();
        const manager = new PriceLineManager(series, { onDrop });
        manager.attach(container);
        manager.update(baseInput({ tickSize: new Decimal("0.001") }));

        // TP line sits at price/coordinate 120. A drag to a coordinate that
        // carries binary-float noise must drop the decimal-exact snapped
        // value, not the noise round-tripped through Number.
        container.dispatchEvent(mouseEvent("mousedown", 120));
        container.dispatchEvent(mouseEvent("mousemove", 120.14500000000002));

        const tpLine = [...lines.entries()].find(([, l]) => l.title.startsWith("TP"))![0];
        expect(tpLine.options().price).toBe(120.145);

        window.dispatchEvent(new MouseEvent("mouseup"));
        expect(onDrop).toHaveBeenCalledTimes(1);
        const [kind, orderId, price] = onDrop.mock.calls[0];
        expect(kind).toBe("takeProfit");
        expect(orderId).toBe("tp-1");
        expect(price).toBeInstanceOf(Decimal);
        expect(price.toString()).toBe("120.145");
    });

    it("keeps the last valid snapped price when a move would snap onto zero", () => {
        const { series, lines } = makeFakeSeries();
        const onDrop = vi.fn();
        const onDragMove = vi.fn();
        const manager = new PriceLineManager(series, { onDrop, onDragMove });
        manager.attach(container);
        manager.update(
            baseInput({
                position: null,
                takeProfit: { orderId: "tp-tiny", triggerPrice: new Decimal("0.4") },
                stopLoss: null,
                tickSize: new Decimal("0.5"),
            }),
        );

        // TP at 0.4, tick 0.5: dragging towards 0.2 would snap to 0, which
        // the exchange would reject as a trigger price — the move is
        // ignored and the line stays put.
        container.dispatchEvent(mouseEvent("mousedown", 0.4));
        container.dispatchEvent(mouseEvent("mousemove", 0.2));

        const tpLine = [...lines.entries()].find(([, l]) => l.title.startsWith("TP"))![0];
        expect(tpLine.options().price).toBe(0.4);
        expect(onDragMove).not.toHaveBeenCalled();

        window.dispatchEvent(new MouseEvent("mouseup"));
        expect(onDrop).toHaveBeenCalledTimes(1);
        const [, , price] = onDrop.mock.calls[0];
        expect(price.toString()).toBe("0.4");
    });

    it("ignores a mousedown that isn't near any draggable line", () => {
        const { series } = makeFakeSeries();
        const onDragStart = vi.fn();
        const manager = new PriceLineManager(series, { onDragStart });
        manager.attach(container);
        manager.update(baseInput());

        container.dispatchEvent(mouseEvent("mousedown", 200));
        container.dispatchEvent(mouseEvent("mousemove", 210));

        expect(onDragStart).not.toHaveBeenCalled();
    });

    it("leaves a line the user is dragging alone when an external update arrives mid-drag", () => {
        const { series, lines } = makeFakeSeries();
        const manager = new PriceLineManager(series);
        manager.attach(container);
        manager.update(baseInput());

        container.dispatchEvent(mouseEvent("mousedown", 90));
        container.dispatchEvent(mouseEvent("mousemove", 70));

        // A store push lands mid-drag with the SL plan still at its old price.
        manager.update(baseInput());

        const slLine = [...lines.entries()].find(([, l]) => l.title.startsWith("SL"))![0];
        expect(slLine.options().price).toBe(70);
    });
});

describe("PriceLineManager — pending (unfilled) orders", () => {
    it("renders a line for a resting limit order even without an open position", () => {
        const { series, lines } = makeFakeSeries();
        const manager = new PriceLineManager(series);

        manager.update(
            baseInput({
                position: null,
                takeProfit: null,
                stopLoss: null,
                pendingOrders: [{ orderId: "o-1", price: new Decimal(65000), side: "buy" }],
            }),
        );

        expect(lines.size).toBe(1);
        const [, line] = [...lines.entries()][0];
        expect(line.price).toBe(65000);
        expect(line.title).toContain("Buy");
    });

    it("moves an existing pending-order line instead of recreating it", () => {
        const { series, lines } = makeFakeSeries();
        const manager = new PriceLineManager(series);

        manager.update(
            baseInput({
                position: null,
                takeProfit: null,
                stopLoss: null,
                pendingOrders: [{ orderId: "o-1", price: new Decimal(100), side: "sell" }],
            }),
        );
        const [handle] = [...lines.keys()];

        manager.update(
            baseInput({
                position: null,
                takeProfit: null,
                stopLoss: null,
                pendingOrders: [{ orderId: "o-1", price: new Decimal(105), side: "sell" }],
            }),
        );

        expect(lines.has(handle)).toBe(true);
        expect(lines.get(handle)!.price).toBe(105);
    });

    it("removes a pending-order line once the order is filled or cancelled", () => {
        const { series, lines } = makeFakeSeries();
        const manager = new PriceLineManager(series);

        manager.update(baseInput({ pendingOrders: [{ orderId: "o-1", price: new Decimal(100), side: "buy" }] }));
        expect(lines.size).toBe(6); // entry, liq, B/E, TP, SL + pending order

        manager.update(baseInput({ pendingOrders: [] }));
        expect(lines.size).toBe(5);
    });

    it("marks a live grid's order, not a manual one at the same price, and lets neither be dragged (BUG-1035)", () => {
        const { series, lines } = makeFakeSeries();
        const onDragStart = vi.fn();
        const onDrop = vi.fn();
        const manager = new PriceLineManager(series, { onDragStart, onDrop });
        const container = document.createElement("div");
        vi.spyOn(container, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 400));
        manager.attach(container);
        onTestFinished(() => manager.detach());
        const show = (grid: boolean) =>
            manager.update(
                baseInput({
                    position: null,
                    takeProfit: { orderId: "tp-1", triggerPrice: new Decimal(200) },
                    stopLoss: null,
                    pendingOrders: [
                        { orderId: "g-1", price: new Decimal(95), side: "sell", grid },
                        { orderId: "m-1", price: new Decimal(95), side: "sell" },
                        { orderId: "g-2", price: new Decimal(90), side: "buy", grid },
                    ],
                }),
            );
        const resting = () => [...lines.values()].filter((line) => line.price < 200);
        const drawn = () => resting().map((line) => [line.title, line.lineStyle]);

        show(true);
        expect(drawn()).toEqual([["Grid Sell Limit", 1], ["Sell Limit: 95", 2], ["Grid Buy Limit", 1]]);

        container.dispatchEvent(mouseEvent("mousedown", 95));
        container.dispatchEvent(mouseEvent("mousemove", 98));
        window.dispatchEvent(mouseEvent("mouseup", 98));
        expect(onDragStart).not.toHaveBeenCalled();
        expect(onDrop).not.toHaveBeenCalled();
        expect(resting().map((line) => line.price)).toEqual([95, 95, 90]);
        // The same movement does drag a line that can be.
        container.dispatchEvent(mouseEvent("mousedown", 200));
        container.dispatchEvent(mouseEvent("mousemove", 203));
        window.dispatchEvent(mouseEvent("mouseup", 203));
        expect(onDrop).toHaveBeenCalledWith("takeProfit", "tp-1", new Decimal(203));

        // The client id can arrive with a later push.
        show(false);
        expect(drawn()[0]).toEqual(["Sell Limit: 95", 2]);
        show(true);
        expect(drawn()[0]).toEqual(["Grid Sell Limit", 1]);
    });

    it("renders every grid level, distinguishes filled levels, keeps them read-only, and removes them on stop", () => {
        const { series, lines } = makeFakeSeries();
        const onDrop = vi.fn();
        const manager = new PriceLineManager(series, { onDrop });
        const container = document.createElement("div");
        vi.spyOn(container, "getBoundingClientRect").mockReturnValue({
            top: 0,
            left: 0,
            right: 400,
            bottom: 400,
            width: 400,
            height: 400,
            x: 0,
            y: 0,
            toJSON: () => ({}),
        });
        manager.attach(container);

        manager.update(
            baseInput({
                position: null,
                takeProfit: null,
                stopLoss: null,
                gridLevels: [
                    { id: "g:0", price: new Decimal(90), filled: false, title: "Grid 90" },
                    { id: "g:1", price: new Decimal(95), filled: true, title: "Grid 95 (filled)" },
                    { id: "g:2", price: new Decimal(100), filled: false, title: "Grid 100" },
                ],
            }),
        );

        expect(lines.size).toBe(3);
        const titles = [...lines.values()].map((l) => l.title);
        expect(titles).toEqual(["Grid 90", "Grid 95 (filled)", "Grid 100"]);
        // One pixel each, filled or resting.
        expect([...lines.values()].map((l) => l.lineWidth)).toEqual([1, 1, 1]);

        // Grid levels are read-only — mousedown + mousemove + mouseup on price 95 does not drag/drop
        container.dispatchEvent(mouseEvent("mousedown", 95));
        container.dispatchEvent(mouseEvent("mousemove", 98));
        window.dispatchEvent(mouseEvent("mouseup", 98));
        expect(onDrop).not.toHaveBeenCalled();

        // Stopping the grid passes empty gridLevels and removes all lines
        manager.update(
            baseInput({
                position: null,
                takeProfit: null,
                stopLoss: null,
                gridLevels: [],
            }),
        );
        expect(lines.size).toBe(0);
    });

    it("restoreLine snaps a dropped TP or SL line back synchronously to its pre-drag resting price", () => {
        const { series, lines } = makeFakeSeries();
        const onDrop = vi.fn();
        const manager = new PriceLineManager(series, { onDrop });
        const container = document.createElement("div");
        vi.spyOn(container, "getBoundingClientRect").mockReturnValue({
            top: 0,
            left: 0,
            right: 400,
            bottom: 400,
            width: 400,
            height: 400,
            x: 0,
            y: 0,
            toJSON: () => ({}),
        });
        manager.attach(container);
        manager.update(baseInput());

        // Drag SL from 90 (baseInput resting price) to 97 and drop
        container.dispatchEvent(mouseEvent("mousedown", 90));
        container.dispatchEvent(mouseEvent("mousemove", 97));
        window.dispatchEvent(mouseEvent("mouseup", 97));
        expect(onDrop).toHaveBeenCalledWith("stopLoss", "sl-1", new Decimal(97));

        const slBeforeRestore = [...lines.values()].find((l) => l.title.startsWith("SL"));
        expect(slBeforeRestore?.price).toBe(97);

        manager.restoreLine("stopLoss");
        const slAfterRestore = [...lines.values()].find((l) => l.title.startsWith("SL"));
        expect(slAfterRestore?.price).toBe(90);

        // If the resting TP leg was removed from lastInput mid-drag, restoreLine removes the ghost line
        container.dispatchEvent(mouseEvent("mousedown", 120));
        container.dispatchEvent(mouseEvent("mousemove", 125));
        manager.update(baseInput({ takeProfit: null }));
        window.dispatchEvent(mouseEvent("mouseup", 125));
        manager.restoreLine("takeProfit");
        expect([...lines.values()].find((l) => l.title.startsWith("TP"))).toBeUndefined();
    });
});

describe("PriceLineManager — several levels on a symbol (BUG-1058 / BUG-1059)", () => {
    const owner = { side: "long" as const, entryPrice: new Decimal(100) };
    const level = (orderId: string, kind: "takeProfit" | "stopLoss", price: number, quantity: number | null = 1) => ({
        orderId,
        kind,
        triggerPrice: new Decimal(price),
        owner,
        quantity: quantity === null ? null : new Decimal(quantity),
    });
    const four = [
        level("tp-a", "takeProfit", 120),
        level("tp-b", "takeProfit", 140),
        level("sl-a", "stopLoss", 90),
        level("sl-b", "stopLoss", 60),
    ];

    function setup(levels: Parameters<PriceLineManager["update"]>[0]["levels"]) {
        const { series, lines } = makeFakeSeries();
        const onDrop = vi.fn();
        const manager = new PriceLineManager(series, { onDrop });
        const container = document.createElement("div");
        document.body.appendChild(container);
        manager.attach(container);
        onTestFinished(() => {
            manager.destroy();
            container.remove();
        });
        manager.update(baseInput({ position: null, levels }));
        const titles = () => [...lines.values()].map((l) => l.title).sort();
        const mouse = (type: string, y: number) =>
            (type === "mouseup" ? window : container).dispatchEvent(new MouseEvent(type, { clientY: y }));
        const drag = (from: number, to: number) => {
            mouse("mousedown", from);
            mouse("mousemove", to);
            mouse("mouseup", to);
        };
        return { manager, lines, onDrop, titles, drag, mouse };
    }

    it("draws every level as its own line", () => {
        expect(setup(four).titles()).toEqual([
            "SL: 60 (-40.00% / -40.00)",
            "SL: 90 (-10.00% / -10.00)",
            "TP: 120 (+20.00% / +20.00)",
            "TP: 140 (+40.00% / +40.00)",
        ]);
    });

    it("changes only the plan of the dragged line", () => {
        const { drag, onDrop, titles } = setup(four);

        drag(140, 150);

        expect(onDrop).toHaveBeenCalledTimes(1);
        expect(onDrop).toHaveBeenCalledWith("takeProfit", "tp-b", new Decimal(150));
        expect(titles()).toContain("TP: 120 (+20.00% / +20.00)");
    });

    it("removes the line of a removed plan and keeps the others", () => {
        const { manager, titles } = setup(four);

        manager.update(baseInput({ position: null, levels: four.slice(1) }));

        expect(titles()).toHaveLength(3);
        expect(titles().join()).not.toContain("TP: 120");
    });

    it("names both levels at one price and sends nothing on a drag there", () => {
        const { drag, onDrop, titles } = setup([
            level("tp-a", "takeProfit", 120),
            level("tp-b", "takeProfit", 120, 0.5),
            level("sl-a", "stopLoss", 117),
        ]);
        expect(titles()).toContain("TP: 120 (+20.00% / +20.00) · TP: 120 (+20.00% / +10.00)");

        // The stop 3 px away must not be taken instead.
        drag(120, 130);

        expect(onDrop).not.toHaveBeenCalled();
    });

    it("takes neither of two lines the mouse is in reach of", () => {
        const { drag, onDrop } = setup([level("sl-a", "stopLoss", 90), level("sl-b", "stopLoss", 94)]);

        drag(91, 80);
        expect(onDrop).not.toHaveBeenCalled();

        // Out of the other line's reach, the line can be dragged as usual.
        drag(86, 80);
        expect(onDrop).toHaveBeenCalledWith("stopLoss", "sl-a", new Decimal(80));
    });

    it("shows the price alone where the amount is unknown", () => {
        const unknown = { ...level("sl-a", "stopLoss", 90), owner: null };

        expect(setup([unknown, level("tp-a", "takeProfit", 120, null)]).titles()).toEqual(["SL: 90", "TP: 120"]);
    });

    it("moves percentage and amount with the dragged line, and back on Escape", () => {
        const { mouse, titles } = setup([level("tp-a", "takeProfit", 120, 0.5)]);

        mouse("mousedown", 120);
        mouse("mousemove", 130);
        expect(titles()).toEqual(["TP: 130 (+30.00% / +15.00)"]);

        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
        expect(titles()).toEqual(["TP: 120 (+20.00% / +10.00)"]);
    });

    it("names the side of a level where given", () => {
        expect(setup([{ ...level("sl-a", "stopLoss", 90), sideName: "Short" }]).titles()[0]).toContain("SL Short: 90");
    });
});
