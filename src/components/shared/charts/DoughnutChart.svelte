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
  import { Chart } from "chart.js";
  import "../../../lib/chartSetup";
  import { applyChartDefaults, themedChartColors } from "../../../lib/chart/chartJsTheme";
  import { uiState } from "../../../stores/ui.svelte";
  import InfoTip from "../InfoTip.svelte";
  import { throttle } from "lodash-es";
  import type { ChartOptions } from "chart.js";

  interface Props {
    // Reused across several call sites with differently-shaped
    // datasets (win/loss, fee breakdown, six-segment, ...) — no single
    // ChartData<'doughnut'> shape covers all of them.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    data: any;
    title?: string;
    description?: string;
    options?: ChartOptions<"doughnut">;
  }

  let { data, title = "", description = "", options = {} }: Props = $props();

  let canvas: HTMLCanvasElement;
  let chart: Chart | null = null;

  let theme = $derived(themedChartColors(uiState.currentTheme));
  $effect.pre(() => applyChartDefaults(theme));

  let mergedOptions = $derived({
    color: theme.text,
    responsive: true,
    maintainAspectRatio: false,
    ...options,
    plugins: {
      ...((options && options.plugins) || {}),
      legend: {
        position: "right" as const,
        ...((options && options.plugins?.legend) || {}),
      },
      title: {
        display: !!title,
        text: title,
        ...((options && options.plugins?.title) || {}),
      },
    },
  });

  $effect(() => {
    if (canvas) {
      chart = new Chart(canvas, {
        type: "doughnut",
        data: untrack(() => data),
        options: untrack(() => mergedOptions),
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
      chart.options = mergedOptions;
      chart.update();
    }
  }, 250);

  $effect(() => {
    // Read here: inside the throttle a delayed call would track nothing.
    void data;
    void mergedOptions;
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
