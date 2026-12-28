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
  import { _, locale } from "../../locales/i18n";
  import type { TranslationKey } from "../../locales/schema";
  import { formatDynamicDecimal } from "../../utils/utils";
  import { uiState } from "../../stores/ui.svelte";
  import { OrderType } from "../../types/orderTypes";
  import type { NormalizedOrder } from "../../types/exchange";
  import { icons } from "../../lib/constants";
  import Decimal from "decimal.js";
  import { orderOutcome } from "../../lib/orderOutcome";

  interface Props {
    orders?: NormalizedOrder[];
    loading?: boolean;
    loadingMore?: boolean;
    hasMore?: boolean;
    error?: string;
    onrefresh?: () => void;
    onloadmore?: () => void;
    onrangechange?: (range: { startTime?: number; endTime?: number; preset: string }) => void;
  }

  let {
    orders = [],
    loading = false,
    loadingMore = false,
    hasMore = false,
    error = "",
    onrefresh,
    onloadmore,
    onrangechange,
  }: Props = $props();

  // Time Range Presets
  type RangePreset = "all" | "today" | "7d" | "30d" | "custom";
  let activePreset: RangePreset = $state("all");
  let customStartDate = $state("");
  let customEndDate = $state("");

  function selectPreset(preset: RangePreset) {
    activePreset = preset;
    if (preset === "custom") return;
    applyPresetRange(preset);
  }

  function applyPresetRange(preset: RangePreset) {
    let startTime: number | undefined;
    let endTime: number | undefined;
    const now = new Date();

    if (preset === "today") {
      startTime = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0);
      endTime = Date.now();
    } else if (preset === "7d") {
      endTime = Date.now();
      startTime = endTime - 7 * 24 * 3600 * 1000;
    } else if (preset === "30d") {
      endTime = Date.now();
      startTime = endTime - 30 * 24 * 3600 * 1000;
    }

    onrangechange?.({ startTime, endTime, preset });
  }

  function applyCustomRange() {
    let startTime: number | undefined;
    let endTime: number | undefined;
    if (customStartDate) {
      const [sy, sm, sd] = customStartDate.split("-").map(Number); // audit: safe — calendar date parts (year, month, day) for an epoch-ms range bound, not a financial value
      if (!isNaN(sy) && !isNaN(sm) && !isNaN(sd)) {
        startTime = Date.UTC(sy, sm - 1, sd, 0, 0, 0, 0);
      }
    }
    if (customEndDate) {
      const [ey, em, ed] = customEndDate.split("-").map(Number); // audit: safe — calendar date parts (year, month, day) for an epoch-ms range bound, not a financial value
      if (!isNaN(ey) && !isNaN(em) && !isNaN(ed)) {
        endTime = Date.UTC(ey, em - 1, ed, 23, 59, 59, 999);
      }
    }
    onrangechange?.({ startTime, endTime, preset: "custom" });
  }

  function resetRange() {
    activePreset = "all";
    customStartDate = "";
    customEndDate = "";
    onrangechange?.({ startTime: undefined, endTime: undefined, preset: "all" });
  }

  // Pagination / Virtualization Lite
  let pageSize = 50;
  let page = $state(1);

  // Reset page when orders reference changes (e.g. symbol switch)
  $effect(() => {
      // eslint-disable-next-line @typescript-eslint/no-unused-expressions -- bare read registers the $effect dependency
      orders;
      page = 1;
  });

  let visibleOrders = $derived(orders.slice(0, page * pageSize));
  let hasLocalMore = $derived(visibleOrders.length < orders.length);

  let rows = $derived(
    visibleOrders.map((order) => {
      const outcome = orderOutcome(order);
      // BUG-1063 - both quantities unless the venue shows the order as whole.
      const differs =
        !outcome.complete &&
        !(outcome.filled !== null && outcome.amount !== null && outcome.filled.eq(outcome.amount));
      return { order, outcome, differs };
    }),
  );

  function handleLoadMore() {
    if (hasLocalMore) {
      page++;
    } else if (hasMore && onloadmore) {
      onloadmore();
    }
  }

  // Removed local tooltip state in favor of uiStore

  function handleMouseEnter(event: MouseEvent, order: NormalizedOrder) {
    const pos = getTooltipPosition(event);
    uiState.showTooltip("order", order, pos.x, pos.y);
  }

  function handleMouseLeave() {
    uiState.hideTooltip();
  }

  function handleKeyDown(event: KeyboardEvent, order: NormalizedOrder) {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      // Calculate generic center position as we don't have mouse coordinates
      const x = window.innerWidth / 2 - 160;
      const y = window.innerHeight / 2 - 200;
      uiState.showTooltip("order", order, x, y);
    } else if (event.key === 'Escape') {
      uiState.hideTooltip();
    }
  }

  function getTooltipPosition(event: MouseEvent) {
    const tooltipWidth = 320;
    const tooltipHeight = 400;
    const padding = 10;
    let x = event.clientX + padding;
    let y = event.clientY + padding;

    if (x + tooltipWidth > window.innerWidth)
      x = event.clientX - tooltipWidth - padding;
    if (y + tooltipHeight > window.innerHeight)
      y = event.clientY - tooltipHeight - padding;

    return { x: Math.max(padding, x), y: Math.max(padding, y) };
  }

  function formatDate(timestamp: number) {
    if (!timestamp) return $_("dashboard.orderHistory.noDate");
    const date = new Date(Number(timestamp));  // audit: safe — epoch-ms timestamp, not a financial value
    if (isNaN(date.getTime())) return $_("dashboard.orderHistory.noDate");

    try {
        return new Intl.DateTimeFormat($locale || 'en', {
            day: '2-digit',
            month: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false
        }).format(date);
    } catch {
        // Fallback for invalid locale: Force EN-GB for consistent DD/MM/YYYY HH:MM
        return new Intl.DateTimeFormat('en-GB', {
            day: '2-digit',
            month: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false
        }).format(date);
    }
  }

  // Helper to get Fee String
  function getFeeDisplay(order: NormalizedOrder) {
    if (order.fee === undefined || order.fee === null) return $_("dashboard.orderHistory.noFee");
    const roleMap: Record<string, string> = {
        MAKER: ` (${$_("dashboard.orderHistory.maker")})`,
        TAKER: ` (${$_("dashboard.orderHistory.taker")})`
    };
    const role = roleMap[order.role || ""] || "";
    return `${formatDynamicDecimal(order.fee)}${role}`;
  }

  function getTypeLabel(type: string) {
    const t = String(type || "").toUpperCase();
    if ([OrderType.LIMIT, "1"].includes(t)) return $_("dashboard.orderHistory.type.limit");
    if ([OrderType.MARKET, "2"].includes(t)) return $_("dashboard.orderHistory.type.market");
    if ([OrderType.STOP_LIMIT, "STOP", "3"].includes(t)) return $_("dashboard.orderHistory.type.stopLimit");
    if ([OrderType.STOP_MARKET, "4"].includes(t)) return $_("dashboard.orderHistory.type.stopMarket");
    if ([OrderType.TRAILING_STOP_MARKET, "5"].includes(t)) return $_("dashboard.orderHistory.type.trailing");
    if (t === OrderType.LIQUIDATION) return $_("dashboard.orderHistory.liq");

    // Add support for new types if present
    if (t === "IOC") return $_("dashboard.orderHistory.type.ioc");
    if (t === "FOK") return $_("dashboard.orderHistory.type.fok");
    if (t === "POST_ONLY") return $_("dashboard.orderHistory.type.postOnly");

    if (!t || t === "UNDEFINED" || t === "NULL") return $_("dashboard.orderHistory.type.unknown");

    // Fallback: Truncate long types
    return t.length > 6 ? t.substring(0, 6) + "." : t;
  }
</script>

<div class="relative p-2 overflow-y-auto max-h-[500px] scrollbar-thin">
  <!-- Time Range Filter Toolbar -->
  <div class="mb-2 bg-[var(--bg-tertiary)] p-1.5 rounded-lg border border-[var(--border-color)] flex flex-col gap-1.5">
    <div class="flex items-center justify-between gap-1 min-w-0">
      <!-- Preset Buttons -->
      <div class="flex flex-nowrap items-center gap-1 min-w-0 flex-1 overflow-x-auto scrollbar-thin">
        {#each [
          { id: "all", label: $_("dashboard.orderHistory.presets.all") },
          { id: "today", label: $_("dashboard.orderHistory.presets.today") },
          { id: "7d", label: $_("dashboard.orderHistory.presets.7d") },
          { id: "30d", label: $_("dashboard.orderHistory.presets.30d") },
          { id: "custom", label: $_("dashboard.orderHistory.presets.custom") }
        ] as preset}
          <button
            type="button"
            class="px-2 py-0.5 text-[11px] font-medium rounded transition-colors whitespace-nowrap shrink-0"
            class:bg-[var(--btn-accent-bg)]={activePreset === preset.id}
            class:text-[var(--btn-accent-text)]={activePreset === preset.id}
            class:bg-[var(--bg-secondary)]={activePreset !== preset.id}
            class:text-[var(--text-secondary)]={activePreset !== preset.id}
            class:hover:text-[var(--text-primary)]={activePreset !== preset.id}
            onclick={() => selectPreset(preset.id as RangePreset)}
          >
            {preset.label}
          </button>
        {/each}
      </div>

      <!-- Refresh Button -->
      {#if onrefresh}
        <button
          type="button"
          class="text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors p-1 rounded hover:bg-[var(--bg-secondary)] disabled:opacity-75 shrink-0"
          title={$_("dashboard.orderHistory.refresh")}
          disabled={loading || loadingMore}
          onclick={() => onrefresh?.()}
        >
          <span class:animate-spin={loading}>
            {@html icons.refresh ||
              '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21.5 2v6h-6M21.34 5.5A10 10 0 1 1 11.99 2.02"/></svg>'}
          </span>
        </button>
      {/if}
    </div>

    <!-- Custom Date Range Row -->
    {#if activePreset === "custom"}
      <div class="flex flex-nowrap items-center gap-1 overflow-x-auto scrollbar-thin pt-1 border-t border-[var(--border-color)]">
        <label class="flex items-center gap-1 text-[10px] text-[var(--text-secondary)] whitespace-nowrap shrink-0">
          <span>{$_("dashboard.orderHistory.startDate")}:</span>
          <input
            type="date"
            class="w-[100px] max-w-full shrink-0 bg-[var(--bg-primary)] border border-[var(--input-border-color)] text-[var(--text-primary)] rounded px-1 py-0.5 text-[10px] focus:border-[var(--focus-ring-color)] outline-none"
            bind:value={customStartDate}
          />
        </label>
        <label class="flex items-center gap-1 text-[10px] text-[var(--text-secondary)] whitespace-nowrap shrink-0">
          <span>{$_("dashboard.orderHistory.endDate")}:</span>
          <input
            type="date"
            class="w-[100px] max-w-full shrink-0 bg-[var(--bg-primary)] border border-[var(--input-border-color)] text-[var(--text-primary)] rounded px-1 py-0.5 text-[10px] focus:border-[var(--focus-ring-color)] outline-none"
            bind:value={customEndDate}
          />
        </label>
        <button
          type="button"
          class="px-1 py-0.5 text-xs font-bold bg-[var(--btn-accent-bg)] text-[var(--btn-accent-text)] rounded hover:bg-[var(--btn-accent-hover-bg)] transition-colors shrink-0"
          title={$_("dashboard.orderHistory.applyRange")}
          aria-label={$_("dashboard.orderHistory.applyRange")}
          onclick={applyCustomRange}
        >
          <span aria-hidden="true">✓</span>
        </button>
        <button
          type="button"
          class="px-1 py-0.5 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors shrink-0"
          title={$_("dashboard.orderHistory.clearRange")}
          aria-label={$_("dashboard.orderHistory.clearRange")}
          onclick={resetRange}
        >
          <span aria-hidden="true">✕</span>
        </button>
      </div>
    {/if}
  </div>

  {#if loading && orders.length === 0}
    <div class="flex justify-center p-4">
      <div
        class="animate-spin rounded-full h-5 w-5 border-b-2 border-[var(--accent-ink)]"
      ></div>
    </div>
  {:else if error}
    <div class="text-xs text-[var(--danger-ink)] p-2 text-center">
      {(error.startsWith("apiErrors.") || error.startsWith("bitunixErrors.")) && typeof $_ === "function" ? $_(error as TranslationKey) : error}
    </div>
  {:else if orders.length === 0}
    <div class="text-xs text-[var(--text-secondary)] text-center p-4">
      {$_("dashboard.noHistory")}
    </div>
  {:else}
    <div class="flex flex-col gap-2">
      {#each rows as { order, outcome, differs }}
        <div
          class={[
            "bg-[var(--bg-primary)] rounded-lg p-2 border border-[var(--border-color)] hover:border-[var(--accent-ink)] transition-colors",
            outcome.notExecuted && "border-dashed",
          ]}
          data-not-executed={outcome.notExecuted}
        >
          <div class="grid grid-cols-3 gap-1">
            <!-- Col 1: Identity & Time -->
            <div
              class="flex flex-col justify-center border-r border-[var(--border-color)] border-opacity-30 pr-1 cursor-help relative focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring-color)] rounded"
              onmouseenter={(e) => handleMouseEnter(e, order)}
              onmouseleave={handleMouseLeave}
              onkeydown={(e) => handleKeyDown(e, order)}
              tabindex="0"
              role="button"
              aria-label={$_("dashboard.orderHistory.viewDetails")}
            >
              <span
                class="font-bold text-sm text-[var(--text-primary)] leading-tight underline decoration-dotted decoration-[var(--text-tertiary)] underline-offset-2"
                >{order.symbol}</span
              >
              <span class="text-[10px] text-[var(--text-secondary)] mt-1"
                >{formatDate(order.time)}</span
              >
            </div>

            <!-- Col 2: Execution Details -->
            <div
              class="flex flex-col items-center justify-center border-r border-[var(--border-color)] border-opacity-30 px-1 min-w-0"
            >
              <!-- Unified Badge -->
              <div class="flex items-center gap-1 mb-1 max-w-full">
                <span
                  class={[
                    "text-[10px] font-bold px-1.5 py-0.5 rounded uppercase tracking-tight flex items-center gap-1 whitespace-nowrap",
                    outcome.notExecuted && "bg-[var(--bg-tertiary)] text-[var(--text-secondary)]",
                  ]}
                  class:bg-green-900={order.side === "BUY" && !outcome.notExecuted}
                  class:text-green-300={order.side === "BUY" && !outcome.notExecuted}
                  class:bg-red-900={order.side === "SELL" && !outcome.notExecuted}
                  class:text-red-300={order.side === "SELL" && !outcome.notExecuted}
                  title={`${$_("dashboard.type")}: ${order.type || "-"}`}
                >
                  {getTypeLabel(order.type)}
                  {order.side === "BUY" ? $_("dashboard.orderHistory.side.buy") : $_("dashboard.orderHistory.side.sell")}
                </span>
                {#if order.reduceOnly}
                  <span
                    class="text-[9px] font-bold px-1 py-0.5 rounded bg-[var(--bg-tertiary)] text-[var(--text-tertiary)] uppercase tracking-tight"
                    title={$_("dashboard.orderHistory.reduceOnly")}
                  >
                    {$_("dashboard.orderHistory.reduceOnlyShort")}
                  </span>
                {/if}
              </div>

              <span
                class="text-[11px] text-[var(--text-primary)] font-mono font-medium text-center break-all"
                data-testid="order-quantity"
              >
                {#if differs}
                  {outcome.filled === null ? "—" : formatDynamicDecimal(order.filled)} / {outcome.amount === null
                    ? "—"
                    : formatDynamicDecimal(order.amount)}
                {:else}
                  {formatDynamicDecimal(order.filled)}
                {/if}
              </span>
              {#if !outcome.complete}
                <span
                  class="text-[10px] font-bold text-[var(--text-primary)] text-center leading-tight mt-0.5 max-w-full break-words [overflow-wrap:anywhere]"
                  data-testid="order-status"
                >
                  {outcome.labelKey === null ? outcome.venueStatus : $_(outcome.labelKey)}
                </span>
              {/if}
            </div>

            <!-- Col 3: Financials -->
            <div class="flex flex-col items-end justify-center pl-1">
              <!-- Entry/Exit Price: Prefer AvgPrice (Execution) over Price (Limit) if available -->
              <span class="text-xs font-mono text-[var(--text-primary)] mb-0.5">
                {formatDynamicDecimal(
                  (new Decimal(order.avgPrice || 0)).gt(0)
                    ? order.avgPrice
                    : order.price,
                )}
              </span>

              <!-- PnL -->
              {#if order.realizedPNL && !(new Decimal(order.realizedPNL || 0).isZero())}
                <span
                  class="text-[10px] font-bold"
                  class:text-[var(--success-ink)]={new Decimal(order.realizedPNL || 0).gt(0)}
                  class:text-[var(--danger-ink)]={new Decimal(order.realizedPNL || 0).lt(0)}
                >
                  {new Decimal(order.realizedPNL || 0).gt(0)
                    ? "+"
                    : ""}{formatDynamicDecimal(order.realizedPNL)}
                </span>
              {/if}

              <!-- Fee -->
              <span
                class="text-[9px] text-[var(--text-tertiary)] whitespace-nowrap mt-0.5"
              >
                {$_("dashboard.orderHistory.fee")}: {getFeeDisplay(order)}
              </span>
            </div>
          </div>
        </div>
      {/each}
      {#if hasLocalMore || hasMore}
        <button
          type="button"
          class="w-full py-2 text-xs font-bold text-[var(--accent-ink)] bg-[var(--bg-secondary)] hover:bg-[var(--bg-tertiary)] rounded mt-2 transition-colors flex items-center justify-center gap-1.5 disabled:opacity-75"
          onclick={handleLoadMore}
          disabled={loading || loadingMore}
        >
          {#if loadingMore}
            <span class="animate-spin">⌛</span>
            {$_("dashboard.orderHistory.loadingMore")}
          {:else}
            {$_("dashboard.orderHistory.loadMore")}
          {/if}
        </button>
      {/if}
    </div>
  {/if}
</div>

<!-- Global Tooltip handled in +layout.svelte -->
