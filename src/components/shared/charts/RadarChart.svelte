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
    RadialLinearScale,
    PointElement,
    LineElement,
    Filler,
    RadarController,
    type TooltipItem,
  } from "chart.js";
  import InfoTip from "../InfoTip.svelte";
  import { throttle } from "lodash-es";
  import { applyChartDefaults, themedChartColors } from "../../../lib/chart/chartJsTheme";
  import { uiState } from "../../../stores/ui.svelte";

  // Register necessary components for Radar
  Chart.register(
    RadarController,
    RadialLinearScale,
    PointElement,
    LineElement,
    Filler,
    ChartTooltip,
    Legend,
  );

  interface Props {
    data: { labels?: string[]; data?: number[] };
    title?: string;
    description?: string;
    labels?: string[];
  }

  let { data, title = "", description = "", labels = [] }: Props = $props();

  let canvas: HTMLCanvasElement;
  let chart: Chart | null = null;

  let theme = $derived(themedChartColors(uiState.currentTheme));
  $effect.pre(() => applyChartDefaults(theme));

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
          label: function (context: TooltipItem<"radar">) {
            // If raw values are attached, show them?
            // Currently data is normalized 0-100.
            return `${context.label}: ${(context.raw as number).toFixed(1)}/100`;
          },
        },
      },
    },
    scales: {
      r: {
        angleLines: {
          color: theme.grid,
        },
        grid: {
          color: theme.grid,
        },
        pointLabels: {
          color: theme.text,
          font: {
            size: 11,
          },
        },
        ticks: {
          display: false, // Hide 0-100 ticks to keep it clean
          backdropColor: "transparent",
        },
        min: 0,
        max: 100,
      },
    },
  });

  // Construct chart data format
  // Data hues resolve the active theme tokens (FEAT-0344) instead of
  // hardcoding Chart.js blues, so the radar follows light/dark themes. The
  // fill is the accent at 0.2 alpha — derived via parseColorToRgb so hex and
  // rgb() resolutions both work (hexToRgba only accepts hex).
  let chartData = $derived({
    labels: labels.length > 0 ? labels : data?.labels || [],
    datasets: [
      {
        label: title,
        data: data?.data || [],
        fill: true,
        backgroundColor: theme.accentFill,
        borderColor: theme.accent,
        pointBackgroundColor: theme.accent,
        pointBorderColor: theme.card,
        pointHoverBackgroundColor: theme.card,
        pointHoverBorderColor: theme.accent,
      },
    ],
  });

  $effect(() => {
    if (canvas) {
      chart = new Chart(canvas, {
        type: "radar",
        data: untrack(() => chartData),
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
      chart.data = chartData;
      chart.options = options;
      chart.update();
    }
  }, 250);

  $effect(() => {
    // Read here: inside the throttle a delayed call would track nothing.
    void chartData;
    void options;
    throttledChartUpdate();
  });
</script>

<div
  class="w-full h-full min-h-[var(--chart-min-height-tall)] relative flex flex-col items-center justify-center"
>
  {#if description}
    <div class="absolute bottom-[-10px] left-[-10px] z-10 p-2">
      <InfoTip text={description} />
    </div>
  {/if}
  <canvas bind:this={canvas}></canvas>
</div>
