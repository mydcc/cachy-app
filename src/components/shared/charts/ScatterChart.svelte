<!--
  Copyright (C) 2026 MYDCT

  This program is free software: you can redistribute it and/or modify
  it under the terms of the GNU Affero General Public License as published by
  the Free Software Foundation, either version 3 of the License, or
  (at your option) any later version.

  This program is distributed in the hope that it will be useful,
  but WITHOUT ANY WARRANTY; without even the implied warranty of
  MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
  GNU Affero General Public License for more details.

  You should have received a copy of the GNU Affero General Public License
  along with this program.  If not, see <https://www.gnu.org/licenses/>.
-->

<script lang="ts">
  import { untrack } from "svelte";
  import {
    Chart,
    Tooltip as ChartTooltip,
    Legend,
    PointElement,
    LineElement,
    LinearScale,
    ScatterController,
    type TooltipItem,
  } from "chart.js";
  import annotationPlugin from "chartjs-plugin-annotation";
  import InfoTip from "../InfoTip.svelte";
  import { throttle } from "lodash-es";
  import { applyChartDefaults, themedChartColors } from "../../../lib/chart/chartJsTheme";
  import { uiState } from "../../../stores/ui.svelte";

  Chart.register(
    LinearScale,
    PointElement,
    LineElement,
    ScatterController,
    ChartTooltip,
    Legend,
    annotationPlugin,
  );

  // From getExecutionEfficiencyData (lib/calculators/charts.ts).
  interface ScatterPoint {
    x: number;
    y: number;
    r: number;
    pnl: number;
    l: string;
    rawPnl: number;
  }

  interface Props {
    data: { scatterPoints?: ScatterPoint[] } | undefined;
    title?: string;
    xLabel?: string;
    yLabel?: string;
    description?: string;
    showEfficiencyLines?: boolean;
  }

  let {
    data,
    title = "",
    xLabel = "",
    yLabel = "",
    description = "",
    showEfficiencyLines = false,
  }: Props = $props();

  let canvas: HTMLCanvasElement;
  let chart: Chart | null = null;

  let theme = $derived(themedChartColors(uiState.currentTheme));
  $effect.pre(() => applyChartDefaults(theme));

  // Prepare datasets
  let chartData = $derived.by(() => {
    const { success, danger, successFill, dangerFill } = theme;
    const points = data?.scatterPoints || [];

    // Scatter Dataset
    const scatterDataset = {
      label: "Trades",
      data: points, // {x, y, r, pnl, l}
      backgroundColor: (ctx: { raw?: ScatterPoint }) => {
        const val = ctx.raw?.rawPnl ?? 0;
        return val >= 0 ? successFill : dangerFill;
      },
      borderColor: (ctx: { raw?: ScatterPoint }) => {
        const val = ctx.raw?.rawPnl ?? 0;
        return val >= 0 ? success : danger;
      },
      pointRadius: 5,
      type: "scatter",
    };

    // Mixes a scatter dataset with line-type efficiency overlays below;
    // Chart.js's per-type dataset generics don't accommodate a
    // heterogeneous array like this without a disproportionate amount of
    // union/type-guard machinery for a lint pass. Left any, same treatment
    // as WindowBase.component in an earlier pass.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const datasets: any[] = [scatterDataset];

    return {
      datasets,
    };
  });

  let options = $derived({
    responsive: true,
    maintainAspectRatio: false,
    plugins: {
      legend: {
        display: false,
      },
      title: {
        display: !!title,
        text: title,
        color: theme.text,
      },
      tooltip: {
        callbacks: {
          label: function (context: TooltipItem<"scatter">) {
            return (context.raw as ScatterPoint | undefined)?.l || "";
          },
        },
      },
      annotation: showEfficiencyLines
        ? {
            annotations: {
              line1: {
                type: "line" as const,
                scaleID: "x",
                value: 0,
                endValue: 100, // Dynamic?
                borderColor: theme.guide,
                borderWidth: 1,
                label: {
                  content: "1:1",
                  display: true,
                  position: "end" as const,
                },
                // This draws a vertical/horizontal line usually.
                // Diagonal lines are harder with simple annotation config unless using points.
                // But we can use the 'line' type with xMin, yMin, xMax, yMax coordinates if supported.
                // Let's rely on dataset lines instead if we want diagonals, or configure annotation carefully.
                // Actually, adding "dummy" line datasets is often easier for diagonals.
              },
            },
          }
        : {},
    },
    scales: {
      x: {
        title: {
          display: !!xLabel,
          text: xLabel,
          color: theme.muted,
        },
        grid: {
          color: theme.grid,
        },
        ticks: {
          color: theme.text,
        },
        beginAtZero: true,
      },
      y: {
        title: {
          display: !!yLabel,
          text: yLabel,
          color: theme.muted,
        },
        grid: {
          color: theme.grid,
        },
        ticks: {
          color: theme.text,
        },
        beginAtZero: true,
      },
    },
  });

  // Helper to add diagonal lines to chartData if needed
  let finalChartData = $derived.by(() => {
    // A copy: chartData is derived and must not be changed from here.
    const d = { datasets: [...chartData.datasets] };
    if (showEfficiencyLines) {
      // datasets[0] is always the scatter dataset constructed above.
      const scatterDataset = d.datasets[0] as { data: ScatterPoint[] };
      // Find max extent to draw lines
      const maxX = Math.max(
        ...(scatterDataset.data.map((p) => p.x) || [0]),
        1,
      );
      const maxY = Math.max(
        ...(scatterDataset.data.map((p) => p.y) || [0]),
        1,
      );
      const limit = Math.max(maxX, maxY) * 1.1;

      // Line 1:1 (y=x)
      d.datasets.push({
        type: "line",
        label: "1:1",
        data: [
          { x: 0, y: 0 },
          { x: limit, y: limit },
        ],
        borderColor: theme.guide,
        borderWidth: 1,
        pointRadius: 0,
        borderDash: [5, 5],
      });

      // Line 2:1 (y=2x) - Reward is 2x Risk
      d.datasets.push({
        type: "line",
        label: "2:1",
        data: [
          { x: 0, y: 0 },
          { x: limit / 2, y: limit },
        ],
        borderColor: theme.guide,
        borderWidth: 1,
        pointRadius: 0,
        borderDash: [5, 5],
      });

      // Line 0.5:1 (y=0.5x)
      d.datasets.push({
        type: "line",
        label: "0.5:1",
        data: [
          { x: 0, y: 0 },
          { x: limit, y: limit / 2 },
        ],
        borderColor: theme.guide,
        borderWidth: 1,
        pointRadius: 0,
        borderDash: [5, 5],
      });
    }
    return d;
  });

  $effect(() => {
    if (canvas) {
      chart = new Chart(canvas, {
        type: "scatter", // Base type
        data: untrack(() => finalChartData),
        options: untrack(() => options),
      });

      return () => {
        if (chart) {
          chart.destroy();
          chart = null;
        }
      };
    }
  });

  // Throttled chart update (max 4 updates/sec)
  const throttledChartUpdate = throttle(() => {
    if (chart) {
      chart.data = finalChartData;
      chart.options = options;
      chart.update();
    }
  }, 250);

  $effect(() => {
    // Read here: inside the throttle a delayed call would track nothing.
    void finalChartData;
    void options;
    throttledChartUpdate();
  });
</script>

<div class="w-full h-full min-h-[var(--chart-min-height-tall)] relative">
  {#if description}
    <div class="absolute bottom-[-10px] left-[-10px] z-10 p-2">
      <InfoTip text={description} />
    </div>
  {/if}
  <canvas bind:this={canvas}></canvas>
</div>
