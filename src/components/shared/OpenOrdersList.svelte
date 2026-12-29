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
  import { _ } from "../../locales/i18n";
  import { formatDecimalDynamic } from "../../lib/i18n/formatDecimal";
  import type { NormalizedOrder } from "../../types/exchange";
  import OrderDetailsDisclosure from "./OrderDetailsDisclosure.svelte";
  import { activeAccountLabel } from "../../stores/settings/activeAccount";
  import { parseGridOrderClientId } from "../../lib/calculators/gridEditorPreview";

  interface Props {
    orders?: NormalizedOrder[];
    loading?: boolean;
    error?: string;
    oncancel?: (orderId: string, symbol: string) => void;
    /** Optional gridId -> grid name lookup so grouped ladders display human names. */
    gridNames?: ReadonlyMap<string, string | null>;
    /** Optional orderId -> grid owner lookup from the paper book. */
    gridOrderOwners?: ReadonlyMap<string, { gridId: string; name: string | null }>;
  }

  let {
    orders = [],
    loading = false,
    error = "",
    oncancel,
    gridNames,
    gridOrderOwners,
  }: Props = $props();

  function getOrderId(order: NormalizedOrder): string {
    return String(order.id || order.orderId);
  }

  function formatDate(timestamp: number) {
    if (!timestamp) return "-";
    const date = new Date(Number(timestamp));  // audit: safe — epoch-ms timestamp, not a financial value
    if (isNaN(date.getTime())) return "-";

    const day = date.getDate().toString().padStart(2, "0");
    const month = (date.getMonth() + 1).toString().padStart(2, "0");
    const hours = date.getHours().toString().padStart(2, "0");
    const minutes = date.getMinutes().toString().padStart(2, "0");
    return `${day}.${month} ${hours}:${minutes}`;
  }

  function getTypeLabel(type: string) {
    const t = String(type || "").toUpperCase();
    if (["LIMIT", "1"].includes(t)) return "Limit";
    if (["MARKET", "2"].includes(t)) return "Market";
    if (["STOP", "STOP_LIMIT", "3"].includes(t)) return "Stop Limit";
    if (["STOP_MARKET", "4"].includes(t)) return "Stop Market";
    if (["TRAILING_STOP_MARKET", "5"].includes(t)) return "Trailing";
    if (t === "LIQUIDATION") return "Liq.";
    if (!t || t === "UNDEFINED" || t === "NULL") return "";
    return t.length > 6 ? t.substring(0, 6) + "." : t;
  }

  function handleCancel(order: NormalizedOrder) {
    // FEAT-0378: a native confirm cannot render a chip, so the account is the
    // first line of the prompt. Cancelling cannot open a position, but it can
    // cancel the wrong account's order when two are configured.
    const accountLine = $_("common.accountLine", {
      values: { account: activeAccountLabel() },
    });
    if (confirm(accountLine + "\n\n" + $_("dashboard.confirmCancelOrder"))) {
        oncancel?.(order.id || order.orderId, order.symbol);
    }
  }

  interface GridGroupedOrder {
    order: NormalizedOrder;
    leg: "open" | "close";
  }

  type OrderListEntry =
    | { kind: "single"; order: NormalizedOrder }
    | {
        kind: "grid-group";
        gridId: string;
        gridName: string;
        symbol: string;
        items: GridGroupedOrder[];
      };

  /** FEAT-0820 — collapsed by default; keyed by `gridId`. */
  let expandedGroups = $state<Record<string, boolean>>({});

  function toggleGroup(gridId: string): void {
    expandedGroups[gridId] = !expandedGroups[gridId];
  }

  let displayEntries = $derived.by<OrderListEntry[]>(() => {
    const entries: OrderListEntry[] = [];
    const groupsByGridId = new Map<
      string,
      { gridId: string; gridName: string; symbol: string; items: GridGroupedOrder[] }
    >();

    for (const order of orders) {
      const orderId = getOrderId(order);
      const parsedClient = parseGridOrderClientId(order.clientId);
      const explicitOwner = gridOrderOwners?.get(orderId);
      const gridId = parsedClient?.gridId ?? explicitOwner?.gridId;
      if (!gridId) {
        entries.push({ kind: "single", order });
        continue;
      }
      const leg: "open" | "close" =
        parsedClient?.leg ?? (order.reduceOnly ? "close" : "open");
      let group = groupsByGridId.get(gridId);
      if (!group) {
        const resolvedName =
          explicitOwner?.name ?? gridNames?.get(gridId) ?? gridId;
        group = {
          gridId,
          gridName: resolvedName,
          symbol: order.symbol,
          items: [],
        };
        groupsByGridId.set(gridId, group);
        entries.push({ kind: "grid-group", ...group });
      }
      group.items.push({ order, leg });
    }
    return entries;
  });
</script>

<div class="relative p-2 overflow-y-auto max-h-[500px] scrollbar-thin">
  {#if loading && orders.length > 0}
    <!-- Non-blocking refresh indicator: the list below stays visible and
         interactive while a background refetch (e.g. after cancel) is in
         flight, instead of the empty-state spinner hiding real data. -->
    <div
      class="absolute top-1 right-1 z-10"
      role="status"
      aria-label={$_("dashboard.refreshing")}
    >
      <div
        class="animate-spin rounded-full h-3 w-3 border-b-2 border-[var(--accent-ink)]"
      ></div>
    </div>
  {/if}
  {#if loading && orders.length === 0}
    <div class="flex justify-center p-4">
      <div
        class="animate-spin rounded-full h-5 w-5 border-b-2 border-[var(--accent-ink)]"
      ></div>
    </div>
  {:else if error}
    <div class="text-xs text-[var(--danger-ink)] p-2 text-center">
      {error}
    </div>
  {:else if orders.length === 0}
    <div class="text-xs text-[var(--text-secondary)] text-center p-4">
      {$_("dashboard.noOpenOrders")}
    </div>
  {:else}
    <div class="flex flex-col gap-2">
      {#each displayEntries as entry (entry.kind === "single" ? getOrderId(entry.order) : `grid:${entry.gridId}`)}
        {#if entry.kind === "grid-group"}
          {@const isExpanded = Boolean(expandedGroups[entry.gridId])}
          <div
            class="bg-[var(--bg-primary)] rounded-lg border border-[var(--border-color)] overflow-hidden"
            data-testid={`grid-order-group-${entry.gridId}`}
          >
            <button
              type="button"
              class="w-full p-2 flex items-center justify-between gap-2 text-left hover:bg-[var(--bg-tertiary)] transition-colors focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring-color)]"
              data-testid={`grid-order-group-toggle-${entry.gridId}`}
              aria-expanded={isExpanded}
              aria-label={isExpanded
                ? $_("dashboard.openOrders.gridGroup.collapseNamed", {
                    values: { name: entry.gridName, count: entry.items.length },
                  })
                : $_("dashboard.openOrders.gridGroup.expandNamed", {
                    values: { name: entry.gridName, count: entry.items.length },
                  })}
              onclick={() => toggleGroup(entry.gridId)}
            >
              <div class="flex items-center gap-2 min-w-0">
                <span class="px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider bg-accent-paired">
                  {$_("botsList.grid.badge")}
                </span>
                <span class="text-xs font-semibold text-[var(--text-primary)] truncate">
                  {$_("dashboard.openOrders.gridGroup.summary", {
                    values: {
                      name: entry.gridName,
                      symbol: entry.symbol,
                      count: entry.items.length,
                    },
                  })}
                </span>
              </div>
              <span class="text-xs text-[var(--text-secondary)] font-mono">
                {isExpanded ? "▾" : "▸"}
              </span>
            </button>

            {#if isExpanded}
              <div
                class="flex flex-col gap-1 border-t border-[var(--border-color)] p-2 bg-[var(--bg-secondary)]"
                data-testid={`grid-order-group-items-${entry.gridId}`}
              >
                {#each entry.items as item (getOrderId(item.order))}
                  {@const order = item.order}
                  <div
                    class="flex items-center justify-between gap-2 rounded border border-[var(--border-color)] bg-[var(--bg-primary)] px-2 py-1.5 text-xs"
                    data-testid={`grid-order-item-${getOrderId(order)}`}
                  >
                    <div class="flex flex-col gap-0.5 min-w-0">
                      <span class="font-mono font-semibold text-[var(--text-primary)]">
                        {$_("dashboard.openOrders.gridGroup.level", {
                          values: { price: formatDecimalDynamic(order.price, 4) },
                        })}
                      </span>
                      <span class="text-[10px] text-[var(--text-secondary)] truncate">
                        {$_("dashboard.openOrders.gridGroup.owner", {
                          values: { name: entry.gridName },
                        })}
                      </span>
                    </div>

                    <div class="flex items-center gap-1.5">
                      <span
                        class="px-1.5 py-0.5 rounded text-[10px] font-bold uppercase"
                        class:bg-success-paired={order.side === "BUY"}
                        class:bg-danger-paired={order.side === "SELL"}
                      >
                        {order.side === "BUY" ? $_("dashboard.orderHistory.side.buy") : $_("dashboard.orderHistory.side.sell")}
                        ·
                        {item.leg === "close"
                          ? $_("dashboard.openOrders.gridGroup.legClose")
                          : $_("dashboard.openOrders.gridGroup.legOpen")}
                      </span>
                      <span class="font-mono text-[11px] text-[var(--text-primary)]">
                        {formatDecimalDynamic(order.amount, 4)}
                      </span>
                    </div>
                  </div>
                {/each}
              </div>
            {/if}
          </div>
        {:else}
          {@const order = entry.order}
        <div
          class="bg-[var(--bg-primary)] rounded-lg p-2 border border-[var(--border-color)] hover:border-[var(--accent-ink)] transition-colors relative group"
        >
          <div class="grid grid-cols-3 gap-1">
            <!-- Col 1: Identity & Time (Details Disclosure) -->
            <div class="relative flex flex-col justify-center border-r border-[var(--border-color)] border-opacity-30 pr-1">
              <OrderDetailsDisclosure
                {order}
                class="flex flex-col justify-center cursor-pointer rounded focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring-color)] text-left"
                label={$_("dashboard.openOrders.viewDetails", {
                  values: { symbol: order.symbol, time: formatDate(order.time) },
                })}
              >
                <span
                  class="font-bold text-sm text-[var(--text-primary)] leading-tight underline decoration-dotted decoration-[var(--text-tertiary)] underline-offset-2"
                  >{order.symbol}</span
                >
                <span class="text-[10px] text-[var(--text-secondary)] mt-1"
                  >{formatDate(order.time)}</span
                >
              </OrderDetailsDisclosure>
            </div>

            <!-- Col 2: Execution Details -->
            <div
              class="flex flex-col items-center justify-center border-r border-[var(--border-color)] border-opacity-30 px-1"
            >
              <div class="flex items-center gap-1 mb-1">
                <span
                  class="text-[10px] font-bold px-1.5 py-0.5 rounded uppercase tracking-tight flex items-center gap-1"
                  class:bg-green-900={order.side === "BUY"}
                  class:text-green-300={order.side === "BUY"}
                  class:bg-red-900={order.side === "SELL"}
                  class:text-red-300={order.side === "SELL"}
                  title={$_("common.orderType", { values: { type: order.type || $_("common.unknown") } })}
                >
                  {getTypeLabel(order.type)}
                  {order.side === "BUY" ? $_("dashboard.orderHistory.side.buy") : $_("dashboard.orderHistory.side.sell")}
                </span>
              </div>

              <div class="flex flex-col items-center">
                <span
                  class="text-[11px] text-[var(--text-primary)] font-mono font-medium"
                >
                  {formatDecimalDynamic(order.amount, 4)}
                </span>
                {#if Number(order.filled) /* audit: safe — zero test to decide whether the filled row is shown; the value is rendered as Decimal */ > 0}
                  <span class="text-[9px] text-[var(--text-secondary)]">
                    ({formatDecimalDynamic(order.filled, 4)})
                  </span>
                {/if}
              </div>
            </div>

            <!-- Col 3: Price & Status & Action -->
            <div class="flex flex-col items-end justify-center pl-1 relative">
              <span class="text-xs font-mono text-[var(--text-primary)] mb-0.5">
                {formatDecimalDynamic(order.price, 4)}
              </span>

              <div class="flex items-center gap-2">
                 <span
                    class="text-[9px] text-[var(--text-tertiary)] uppercase whitespace-nowrap mt-0.5"
                  >
                    {order.status}
                  </span>

                  <!-- Cancel Button (X) -->
                  <button
                    class="w-5 h-5 flex items-center justify-center bg-[var(--btn-danger-bg)] text-[var(--btn-danger-text)] rounded hover:bg-[var(--btn-danger-hover-bg)] transition-colors"
                    onclick={() => handleCancel(order)}
                    title={$_("dashboard.cancelOrder")}
                  >
                    <svg
                      xmlns="http://www.w3.org/2000/svg"
                      class="h-3 w-3"
                      fill="none"
                      viewBox="0 0 24 24"
                      stroke="currentColor"
                    >
                      <path
                        stroke-linecap="round"
                        stroke-linejoin="round"
                        stroke-width="2"
                        d="M6 18L18 6M6 6l12 12"
                      />
                    </svg>
                  </button>
              </div>
            </div>
          </div>
        </div>
        {/if}
      {/each}
    </div>
  {/if}
</div>

<!-- Order details render as the row-local dialog above. -->
