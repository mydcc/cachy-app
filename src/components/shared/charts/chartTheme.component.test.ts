// @vitest-environment happy-dom
/*
 * BUG-1066 — the journal charts draw on a canvas, so they have to re-read the
 * theme themselves when it changes.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount, type Component } from "svelte";

type Scripted = (ctx: { raw: { rawPnl: number } }) => string;
interface Captured {
    data: { datasets: { borderColor: unknown; backgroundColor: unknown }[] };
    options: { scales: { x: { grid: { color: string } } } };
    update: () => void;
}

const charts = vi.hoisted(() => ({
    instances: [] as unknown[],
    defaults: { color: "", borderColor: "", scale: { grid: { color: "" } } },
}));

vi.mock("chart.js", async (original) => {
    const actual = await original<typeof import("chart.js")>();
    class Chart {
        static register() {}
        static defaults = charts.defaults;
        data: unknown;
        options: unknown;
        update = vi.fn();
        destroy = vi.fn();
        constructor(_canvas: unknown, config: { data: unknown; options: unknown }) {
            this.data = config.data;
            this.options = config.options;
            charts.instances.push(this);
        }
    }
    return { ...actual, Chart };
});
vi.mock("../../../lib/chartSetup", () => ({}));

import BarChart from "./BarChart.svelte";
import ScatterChart from "./ScatterChart.svelte";
import { uiState } from "../../../stores/ui.svelte";

const root = document.documentElement;
const tokens = {
    "--success-color": "#010101",
    "--danger-color": "#020202",
    "--text-secondary": "#aaaaaa",
    "--border-color": "#909090",
    "--bg-tertiary": "#000000",
};

let host: HTMLElement;
let component: Record<string, unknown> | null = null;

beforeEach(() => {
    charts.instances.length = 0;
    host = document.createElement("div");
    document.body.appendChild(host);
    uiState.currentTheme = "dark";
});

afterEach(() => {
    if (component) unmount(component);
    component = null;
    host.remove();
    for (const name of Object.keys(tokens)) root.style.removeProperty(name);
});

async function switchTheme() {
    // Past the wrappers' 250 ms throttle window.
    await new Promise((resolve) => setTimeout(resolve, 300));
    for (const [name, value] of Object.entries(tokens)) root.style.setProperty(name, value);
    uiState.currentTheme = "light";
    flushSync();
}

describe("journal charts follow the theme (BUG-1066)", () => {
    it("recolours the trade points, grid and guide lines of the scatter chart", async () => {
        component = mount(ScatterChart as unknown as Component<Record<string, unknown>>, {
            target: host,
            props: {
                data: { scatterPoints: [{ x: 1, y: 2, r: 5, pnl: 1, l: "a", rawPnl: 1 }] },
                showEfficiencyLines: true,
            },
        });
        flushSync();
        const chart = charts.instances[0] as Captured;
        vi.mocked(chart.update).mockClear();
        await switchTheme();

        expect(chart.data.datasets).toHaveLength(4);
        const points = chart.data.datasets[0];
        expect((points.borderColor as Scripted)({ raw: { rawPnl: 1 } })).toBe("#010101");
        expect((points.borderColor as Scripted)({ raw: { rawPnl: -1 } })).toBe("#020202");
        expect((points.backgroundColor as Scripted)({ raw: { rawPnl: -1 } })).toBe("rgba(2, 2, 2, 0.6)");
        expect(chart.data.datasets[1].borderColor).toBe("rgba(170, 170, 170, 0.4)");
        expect(chart.options.scales.x.grid.color).toBe("#909090");
        expect(chart.update).toHaveBeenCalled();
    });

    it("applies the theme to the shared defaults and redraws a bar chart", async () => {
        component = mount(BarChart as unknown as Component<Record<string, unknown>>, {
            target: host,
            props: { data: { labels: [], datasets: [] } },
        });
        flushSync();
        const chart = charts.instances[0] as Captured;
        vi.mocked(chart.update).mockClear();
        await switchTheme();

        expect(charts.defaults.color).toBe("#aaaaaa");
        expect(charts.defaults.scale.grid.color).toBe("#909090");
        expect(chart.update).toHaveBeenCalled();
    });
});
