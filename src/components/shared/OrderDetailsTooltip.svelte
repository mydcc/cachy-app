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
  import { formatDecimalDynamic } from "../../lib/i18n/formatDecimal";
  import { _ } from "../../locales/i18n";
  import { icons } from "../../lib/constants";
  import { OrderType } from "../../types/orderTypes";

  // Populated from UiState's tooltip.data (typed `unknown` there, since
  // different tooltip variants carry different shapes). This tooltip reads a
  // wide, provider-varying set of order/position fields with several
  // exchange-specific fallback names (avgPrice/averagePrice,
  // filled/tradeQty, price/qty, time/ctime) — wider than any single
  // normalized interface this codebase declares.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type LooseOrder = any;

  interface Props {
    order: LooseOrder;
  }

  let { order }: Props = $props();

  // Unique per mounted instance: the row-local dialog and the legacy global
  // portal can both be on screen, and duplicate ids break aria-controls.
  const instanceId = $props.id();
  const ORDER_MORE_DETAILS_ID = `order-more-details-${instanceId}`;
  const ORDER_MORE_BUTTON_ID = `order-more-button-${instanceId}`;
  let isDetailsOpen = $state(false);

  function toggleDetails() {
    isDetailsOpen = !isDetailsOpen;
  }

  function formatDate(ts: unknown) {
    if (!ts) return "-";
    return new Date(Number(ts)).toLocaleString();  // audit: safe — epoch-ms timestamp, not a financial value
  }

  function getOrderType(order: LooseOrder) {
    // Prefer 'orderType' or 'type'
    // Handle numeric codes: 1=LIMIT, 2=MARKET, 3=STOP_LIMIT, 4=STOP_MARKET, 5=TRAILING_STOP_MARKET
    const rawType = order.orderType || order.type;
    const t = String(rawType || "").toUpperCase();

    if ([OrderType.LIMIT, "1"].includes(t)) return $_("dashboard.orderHistory.type.limit").toUpperCase();
    if ([OrderType.MARKET, "2"].includes(t)) return $_("dashboard.orderHistory.type.market").toUpperCase();
    if ([OrderType.STOP_LIMIT, "STOP", "3"].includes(t)) return $_("dashboard.orderHistory.type.stopLimit").toUpperCase();
    if ([OrderType.STOP_MARKET, "4"].includes(t)) return $_("dashboard.orderHistory.type.stopMarket").toUpperCase();
    if ([OrderType.TRAILING_STOP_MARKET, "5"].includes(t)) return $_("dashboard.orderHistory.type.trailing").toUpperCase();
    if (t === OrderType.LIQUIDATION) return $_("dashboard.orderHistory.liq").toUpperCase();
    if (!t || t === "UNDEFINED" || t === "NULL") return "";

    return t;
  }
</script>

<div
  class="bg-[var(--bg-tertiary)] border border-[var(--border-color)] shadow-xl rounded-lg p-3 text-xs text-[var(--text-primary)] w-full pointer-events-auto"
>
  <div
    class="flex justify-between items-center mb-2 border-b border-[var(--border-color)] pb-1"
  >
    <span class="font-bold text-sm">{order.symbol}</span>
    <span class="font-mono text-[var(--text-secondary)] uppercase"
      >{order.side} {getOrderType(order)}</span
    >
  </div>

  <div class="grid grid-cols-2 gap-x-4 gap-y-1">
    <!-- Settings -->
    <div class="flex justify-between">
      <span class="text-[var(--text-secondary)]">{$_("dashboard.orderHistory.details.leverage")}:</span>
      <span>{order.leverage}x</span>
    </div>
    <div class="flex justify-between">
      <span class="text-[var(--text-secondary)]">{$_("dashboard.orderHistory.details.margin")}:</span>
      <span class="capitalize">{order.marginMode}</span>
    </div>
    {#if order.positionMode}
      <div class="flex justify-between col-span-2">
        <span class="text-[var(--text-secondary)]">{$_("dashboard.orderHistory.details.mode")}:</span>
        <span class="capitalize">{order.positionMode}</span>
      </div>
    {/if}

    <!-- Trade Stats -->
    <div class="flex justify-between">
      <span class="text-[var(--text-secondary)]">{$_("dashboard.orderHistory.details.price")}:</span>
      <span>{formatDecimalDynamic(order.price, 4)}</span>
    </div>
    <div class="flex justify-between">
      <span class="text-[var(--text-secondary)]">{$_("dashboard.orderHistory.details.avgPrice")}:</span>
      <span>{formatDecimalDynamic(order.avgPrice || order.averagePrice, 4)}</span>
    </div>
    <div class="flex justify-between">
      <span class="text-[var(--text-secondary)]">{$_("dashboard.orderHistory.details.qty")}:</span>
      <span>{formatDecimalDynamic(order.amount ?? order.qty, 4)}</span>
    </div>
    <div class="flex justify-between">
      <span class="text-[var(--text-secondary)]">{$_("dashboard.orderHistory.details.filled")}:</span>
      <span>{formatDecimalDynamic(order.tradeQty || order.filled, 4)}</span>
    </div>

    <!-- Financials -->
    <div class="flex justify-between">
      <span class="text-[var(--text-secondary)]">{$_("dashboard.orderHistory.details.fee")}:</span>
      <span>{formatDecimalDynamic(order.fee, 4)}</span>
    </div>
    <div class="flex justify-between">
      <span class="text-[var(--text-secondary)]">{$_("dashboard.orderHistory.details.pnl")}:</span>
      <span
        class:text-[var(--success-ink)]={Number(order.realizedPNL) /* audit: safe — sign test to pick a colour class; the PnL itself is rendered as Decimal */ > 0}
        class:text-[var(--danger-ink)]={Number(order.realizedPNL) /* audit: safe — sign test to pick a colour class; the PnL itself is rendered as Decimal */ < 0}
      >
        {formatDecimalDynamic(order.realizedPNL, 4)}
      </span>
    </div>

    <!-- TP/SL -->
    {#if (order.tpPrice && Number(order.tpPrice) /* audit: safe — presence test on a TP/SL price; the prices are rendered as Decimal */ > 0) || (order.slPrice && Number(order.slPrice) /* audit: safe — presence test on a TP/SL price; the prices are rendered as Decimal */ > 0)}
      <div
        class="col-span-2 mt-1 border-t border-[var(--border-color)] pt-1 font-bold text-[var(--text-secondary)]"
      >
        {$_("dashboard.tpsl")}
      </div>
      {#if order.tpPrice && Number(order.tpPrice) /* audit: safe — presence test on a TP price; the price is rendered as Decimal */ > 0}
        <div class="col-span-2 flex justify-between">
          <span class="text-[var(--success-ink)]">{$_("common.tp")}:</span>
          <span
            >{formatDecimalDynamic(order.tpPrice, 4)} ({order.tpStopType}) -> {order.tpOrderType}</span
          >
        </div>
      {/if}
      {#if order.slPrice && Number(order.slPrice) /* audit: safe — presence test on an SL price; the price is rendered as Decimal */ > 0}
        <div class="col-span-2 flex justify-between">
          <span class="text-[var(--danger-ink)]">{$_("common.sl")}:</span>
          <span
            >{formatDecimalDynamic(order.slPrice, 4)} ({order.slStopType}) -> {order.slOrderType}</span
          >
        </div>
      {/if}
    {/if}

    <!-- Accordion Toggle -->
    <button
      type="button"
      id={ORDER_MORE_BUTTON_ID}
      class="col-span-2 mt-1 border-t border-[var(--border-color)] pt-1 cursor-pointer select-none flex items-center justify-between text-[var(--text-secondary)] hover:text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring-color)]"
      aria-expanded={isDetailsOpen}
      aria-controls={ORDER_MORE_DETAILS_ID}
      onclick={toggleDetails}
    >
      <span class="text-[10px] font-bold">{$_("dashboard.orderHistory.details.more")}</span>
      <span
        class="transform transition-transform duration-200"
        class:rotate-180={isDetailsOpen}
      >
        {@html icons.chevronDown}
      </span>
    </button>

    <!-- Accordion Content -->
    {#if isDetailsOpen}
      <div
        id={ORDER_MORE_DETAILS_ID}
        role="region"
        aria-labelledby={ORDER_MORE_BUTTON_ID}
        class="col-span-2 flex flex-col gap-1 text-[10px] text-[var(--text-tertiary)] bg-[var(--bg-primary)] p-2 rounded mt-1"
      >
        <div class="flex justify-between">
          <span>{$_("dashboard.orderHistory.details.created")}:</span>
          <span>{formatDate(order.time ?? order.ctime)}</span>
        </div>
        {#if order.mtime && order.mtime !== (order.time ?? order.ctime)}
          <div class="flex justify-between">
            <span>{$_("dashboard.orderHistory.details.updated")}:</span>
            <span>{formatDate(order.mtime)}</span>
          </div>
        {/if}
        <div class="flex justify-between gap-2">
          <span>{$_("dashboard.orderHistory.details.orderId")}:</span>
          <span class="font-mono truncate">{order.orderId}</span>
        </div>
        {#if order.clientId}
          <div class="flex justify-between gap-2">
            <span>{$_("dashboard.orderHistory.details.clientId")}:</span>
            <span class="font-mono truncate">{order.clientId}</span>
          </div>
        {/if}
      </div>
    {/if}

    <!-- Footer (Status) -->
    <div
      class="col-span-2 flex justify-between items-center mt-2 border-t border-[var(--border-color)] pt-2"
    >
      <span
        class="font-bold px-1.5 py-0.5 rounded bg-[var(--bg-secondary)] text-[10px] uppercase border border-[var(--border-color)]"
        >{order.status}</span
      >
      {#if order.reduceOnly}
        <span class="text-[10px] text-[var(--warning-ink)] font-bold"
          >{$_("dashboard.orderHistory.details.reduceOnly")}</span
        >
      {/if}
    </div>
  </div>
</div>
