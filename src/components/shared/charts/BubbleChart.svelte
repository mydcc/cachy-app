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
    LinearScale,
    type TooltipItem,
  } from "chart.js";
  import InfoTip from "../InfoTip.svelte";
  import { throttle } from "lodash-es";
  import { applyChartDefaults, themedChartColors } from "../../../lib/chart/chartJsTheme";
  import { uiState } from "../../../stores/ui.svelte";

  Chart.register(LinearScale, PointElement, ChartTooltip, Legend);

  interface Props {
    // Reused across several call sites with differently-shaped bubble
    // datasets (risk/reward scatter, asset bubbles, ...) — no single
    // ChartData<'bubble'> shape covers all of them.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    data: any;
    title?: string;
    xLabel?: string;
    yLabel?: string;
    description?: string;
  }

  let {
    data,
    title = "",
    xLabel = "",
    yLabel = "",
    description = "",
  }: Props = $props();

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
          label: function (context: TooltipItem<"bubble">) {
            // `raw` is Chart.js's own point shape plus an app-specific
            // `.l` label field it doesn't know about.
            return (context.raw as { l?: string }).l || "";
          },
        },
      },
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
      },
    },
  });

  $effect(() => {
    if (canvas) {
      chart = new Chart(canvas, {
        type: "bubble",
        data: untrack(() => data),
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
      chart.data = data;
      chart.options = options;
      chart.update();
    }
  }, 250);

  $effect(() => {
    // Read here: inside the throttle a delayed call would track nothing.
    void data;
    void options;
    throttledChartUpdate();
  });
</script>

<div class="w-full h-full min-h-[var(--chart-min-height)] relative">
  {#if description}
    <div class="absolute bottom-[-10px] left-[-10px] z-10 p-2">
      <InfoTip text={description} />
    </div>
  {/if}
  <canvas bind:this={canvas}></canvas>
</div>
