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
    options: {
        color?: string;
        marker?: number;
        plugins: { legend: { labels?: { color: string } } };
        scales: {
            x: { grid: { color: string }; ticks: { color: string } };
            r: { pointLabels: { color: string } };
        };
    };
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
vi.mock("../../../locales/i18n", () => ({
    _: {
        subscribe(run: (translate: (key: string) => string) => void) {
            run((key) => key);
            return () => {};
        },
    },
}));

import BarChart from "./BarChart.svelte";
import BubbleChart from "./BubbleChart.svelte";
import LineChart from "./LineChart.svelte";
import RadarChart from "./RadarChart.svelte";
import ScatterChart from "./ScatterChart.svelte";
import JournalCharts from "../journal/JournalCharts.svelte";
import { uiState } from "../../../stores/ui.svelte";
import { reactiveProps } from "../../../tests/helpers/reactiveProps.svelte";

const root = document.documentElement;
const tokens = {
    "--success-color": "#010101",
    "--danger-color": "#020202",
    "--accent-color": "#030303",
    "--text-secondary": "#aaaaaa",
    "--border-color": "#909090",
    "--bg-secondary": "#000000",
};

let host: HTMLElement;
let component: Record<string, unknown> | null = null;

beforeEach(() => {
    vi.useFakeTimers();
    charts.instances.length = 0;
    charts.defaults.color = "";
    charts.defaults.borderColor = "";
    charts.defaults.scale.grid.color = "";
    host = document.createElement("div");
    document.body.appendChild(host);
    uiState.currentTheme = "dark";
});

afterEach(() => {
    if (component) unmount(component);
    component = null;
    host.remove();
    for (const name of Object.keys(tokens)) root.style.removeProperty(name);
    vi.useRealTimers();
});

function render(chart: unknown, props: Record<string, unknown>): Captured[] {
    component = mount(chart as Component<Record<string, unknown>>, { target: host, props });
    flushSync();
    return charts.instances as Captured[];
}

// Past the wrappers' 250 ms throttle window.
const settle = () => vi.advanceTimersByTimeAsync(300);

async function switchTheme(overrides: Record<string, string> = {}) {
    await settle();
    // Only a redraw caused by the switch may count.
    for (const chart of charts.instances as Captured[]) vi.mocked(chart.update).mockClear();
    for (const [name, value] of Object.entries({ ...tokens, ...overrides })) {
        root.style.setProperty(name, value);
    }
    uiState.currentTheme = "light";
    flushSync();
    await settle();
}

const empty = { labels: [], datasets: [] };
const points = { scatterPoints: [{ x: 1, y: 2, r: 5, pnl: 1, l: "a", rawPnl: 1 }] };

describe("journal charts follow the theme (BUG-1066)", () => {
    it("recolours the trade points, grid and guide lines of the scatter chart", async () => {
        const [chart] = render(ScatterChart, { data: points, showEfficiencyLines: true });
        await switchTheme();

        expect(chart.data.datasets).toHaveLength(4);
        const trades = chart.data.datasets[0];
        expect((trades.borderColor as Scripted)({ raw: { rawPnl: 1 } })).toBe("#010101");
        expect((trades.borderColor as Scripted)({ raw: { rawPnl: -1 } })).toBe("#020202");
        expect((trades.backgroundColor as Scripted)({ raw: { rawPnl: -1 } })).toBe("rgba(2, 2, 2, 0.6)");
        expect(chart.data.datasets[1].borderColor).toBe("rgba(170, 170, 170, 0.2)");
        expect(chart.options.scales.x.grid.color).toBe("#909090");
        expect(chart.update).toHaveBeenCalled();
    });

    it("keeps the grid faint where the border is the tile colour", async () => {
        const [chart] = render(ScatterChart, { data: points });
        await switchTheme({ "--border-color": "#000000" });

        expect(chart.options.scales.x.grid.color).toBe("rgba(170, 170, 170, 0.2)");
    });

    it.each([
        ["bar", BarChart, { data: empty }, (c: Captured) => c.options.color],
        ["line", LineChart, { data: empty }, (c: Captured) => c.options.color],
        ["bubble", BubbleChart, { data: empty }, (c: Captured) => c.options.scales.x.ticks.color],
        ["radar", RadarChart, { data: {} }, (c: Captured) => c.options.scales.r.pointLabels.color],
    ])("redraws the %s chart in the new text colour", async (_name, component_, props, textColor) => {
        const [chart] = render(component_, props);
        await switchTheme();

        expect(textColor(chart)).toBe("#aaaaaa");
        expect(chart.update).toHaveBeenCalled();
    });

    it("applies the theme to the shared Chart.js defaults", async () => {
        render(BarChart, { data: empty });
        await switchTheme();

        expect(charts.defaults.color).toBe("#aaaaaa");
        expect(charts.defaults.scale.grid.color).toBe("#909090");
    });

    it("recolours the doughnut legend that JournalCharts passes in", async () => {
        render(JournalCharts, { activePreset: "quality" });
        const chart = (charts.instances as Captured[]).find((c) => c.options.plugins.legend.labels);
        await switchTheme();

        expect(chart?.options.plugins.legend.labels?.color).toBe("#aaaaaa");
        expect(chart?.options.color).toBe("#aaaaaa");
        expect(chart?.update).toHaveBeenCalled();
    });

    it("still follows caller options after an update the throttle delayed", async () => {
        const props = reactiveProps({ data: empty as object, options: { marker: 1 } });
        const [chart] = render(BarChart, props);
        // Inside the throttle window, so the update runs late.
        props.data = { labels: ["a"], datasets: [] };
        flushSync();
        await settle();
        props.options = { marker: 2 };
        flushSync();
        await settle();

        expect(chart.options.marker).toBe(2);
    });
});
