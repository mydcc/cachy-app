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

<!--
  BUG-0883 — a resting grid order the venue no longer answers for halts every
  live placement. Only the trader can end that, after looking at the exchange.
-->

<script lang="ts">
    import { _ } from "../../../locales/i18n";
    import {
        settleGridOrder,
        subscribeUnsettledGridOrders,
        unsettledGridOrders,
    } from "../../../services/alertEngine/gridBookBus";
    import { logger } from "../../../services/logger";
    import Button from "../../shared/Button.svelte";
    import RowConfirm from "../../shared/RowConfirm.svelte";
    import { flushSync } from "svelte";

    const instanceId = $props.id();

    function cancel(orderId: string): void {
        confirmId = null;
        // The asking button comes back with this update.
        flushSync();
        document.getElementById(`unsettled-action-${instanceId}-${orderId}`)?.focus();
    }

    let { gridName }: { gridName: (gridId: string) => string } = $props();

    let orders = $state.raw(unsettledGridOrders());
    let confirmId = $state<string | null>(null);
    let busyId = $state<string | null>(null);
    let failedId = $state<string | null>(null);

    $effect(() => {
        orders = unsettledGridOrders();
        return subscribeUnsettledGridOrders((next) => (orders = next));
    });

    async function settle(orderId: string): Promise<void> {
        confirmId = null;
        failedId = null;
        busyId = orderId;
        const at = orders.findIndex((o) => o.orderId === orderId);
        try {
            if (!(await settleGridOrder(orderId))) failedId = orderId;
        } catch (e) {
            logger.error("alerts", `[LiveGrid] Settling order ${orderId} failed`, e);
            failedId = orderId;
        } finally {
            busyId = null;
            flushSync();
            // A failure goes back to the button that asked, a settled order hands
            // on to the next one. Focus the trader moved elsewhere stays there.
            // The settled order can still be listed, and its button goes with it,
            // so the next one is read from the list without it.
            const rest = orders.filter((o) => o.orderId !== orderId);
            const next = failedId === orderId ? orderId : (rest[at] ?? rest[0])?.orderId;
            const button = next ? document.getElementById(`unsettled-action-${instanceId}-${next}`) : null;
            const active = document.activeElement;
            if (button && (!active || active.contains(button))) button.focus();
        }
    }
</script>

{#each orders as order (order.orderId)}
    <div class="text-xs text-[var(--warning-ink)] flex flex-col gap-1" role="alert" data-testid={`grid-unsettled-${order.orderId}`}>
        <span>
            {$_(order.leg === "open" ? "botsList.grid.unsettled.opening" : "botsList.grid.unsettled.closing", {
                values: { grid: gridName(order.gridId), symbol: order.symbol, qty: order.qty, id: order.orderId },
            })}
        </span>
        {#if confirmId === order.orderId}
            <RowConfirm role="presentation" tone="bare" oncancel={() => cancel(order.orderId)}>
                <span>{$_("botsList.grid.unsettled.confirm")}</span>
                <div class="flex gap-2">
                    <Button variant="ghost" size="xs" onClick={() => cancel(order.orderId)}>
                        {$_("common.cancel")}
                    </Button>
                    <Button variant="danger" size="xs" onClick={() => void settle(order.orderId)}>
                        {$_("botsList.grid.unsettled.execute")}
                    </Button>
                </div>
            </RowConfirm>
        {:else}
            <div>
                <Button id={`unsettled-action-${instanceId}-${order.orderId}`} variant="outline" size="xs" disabled={busyId !== null} onClick={() => (confirmId = order.orderId)}>
                    {$_("botsList.grid.unsettled.action")}
                </Button>
            </div>
        {/if}
        <span role="status">{failedId === order.orderId ? $_("botsList.grid.unsettled.failed") : ""}</span>
    </div>
{/each}
