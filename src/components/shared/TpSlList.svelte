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
  import {
    activeExchange,
    isExchangeUnsupportedError,
    type TpSlOrder,
  } from "../../services/exchange";
  import { _ } from "../../locales/i18n";
  import type { TranslationKey } from "../../locales/schema";
  import { formatDecimalDynamic } from "../../lib/i18n/formatDecimal";
  import TpSlEditModal from "./TpSlEditModal.svelte";
  import { toastService } from "../../services/toastService.svelte";
  import { OrderRefusedError } from "../../services/orderGate";
  import { getDisplayMessage } from "../../utils/errorUtils";
  import { tpSlState } from "../../stores/tpsl.svelte";
  import { TpSlPartialReadError } from "../../services/tpslNormalize";
  import { activeAccountLabel } from "../../stores/settings/activeAccount";

  interface Props {
    isActive?: boolean;
  }

  let { isActive = false }: Props = $props();

  let view: "pending" | "history" = $state("pending");
  // The history is this component's own; the pending list is the store's,
  // shown as it is, so that a push or a read appears at once (BUG-1060).
  let historyOrders: TpSlOrder[] = $state([]);
  let historyLoading = $state(false);
  let historyError = $state("");
  let historyIncomplete = $state(false);

  let orders = $derived<readonly TpSlOrder[]>(view === "pending" ? tpSlState.orders : historyOrders);
  let loading = $derived(
    view === "pending"
      ? tpSlState.loading && tpSlState.dataAt === null && tpSlState.orders.length === 0
      : historyLoading,
  );
  // With nothing to show, the cause; with older rows, the notice above them.
  let error = $derived(
    view === "pending"
      ? tpSlState.error && tpSlState.orders.length === 0
        ? describeFetchError(tpSlState.error)
        : ""
      : historyError,
  );
  /** BUG-0941 — rows are listed, but some are from an earlier read. */
  let incomplete = $derived(view === "pending" ? tpSlState.hasStaleSymbols : historyIncomplete);
  /** Once a read could not refresh the pending list: how old its data is, and why. */
  let notUpdated = $derived.by(() => {
    if (view !== "pending" || (!tpSlState.error && !tpSlState.hasStaleSymbols)) return "";
    const parts: string[] = [];
    if (tpSlState.dataAt != null) {
      parts.push($_("dashboard.tpslManager.notUpdated", { values: { time: formatTime(tpSlState.dataAt) } }));
    }
    // With nothing listed the cause already stands in the list's place.
    if (tpSlState.error && tpSlState.orders.length > 0) parts.push(describeFetchError(tpSlState.error));
    return parts.join(" ");
  });

  function formatTime(ts: number): string {
    return new Date(ts).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  }

  /** The venue gives one status per row, so an ended row is one card (BUG-1017). */
  let historyRows = $derived.by(() => {
    const rows = new Map<string, TpSlOrder[]>();
    for (const order of orders) {
      const id = String(order.sourceOrderId || order.orderId || order.id);
      const legs = rows.get(id);
      if (legs) legs.push(order);
      else rows.set(id, [order]);
    }
    return Array.from(rows, ([id, legs]) => ({ id, legs }));
  });

  const HISTORY_STATUS: Record<string, TranslationKey> = {
    FILLED: "dashboard.tpslManager.status.filled",
    CANCELED: "dashboard.tpslManager.status.canceled",
    SYSTEM_CANCELED: "dashboard.tpslManager.status.systemCanceled",
  };

  /** A row with two levels that fired does not say which one. */
  function historyStatus(legs: TpSlOrder[]): string {
    const status = String(legs[0].status ?? "");
    if (status === "FILLED" && legs.length > 1) return $_("dashboard.tpslManager.status.filledUnnamed");
    const key = HISTORY_STATUS[status];
    return key ? $_(key) : status;
  }

  // Modal State
  let showEditModal = $state(false);
  let editingOrder: TpSlOrder | null = $state(null);

  /** `tpSlService` throws i18n keys for the causes it can name, e.g. no API keys. */
  function describeFetchError(message: string): string {
    return message.startsWith("dashboard.alerts")
      ? $_(message as TranslationKey)
      : $_("apiErrors.failedToLoadOrders");
  }

  // Only the read asked for last may write; the trader has moved on from the others.
  let latestRead = 0;

  function showPending() {
    // Nothing of a history still being read may arrive later.
    latestRead++;
    historyLoading = false;
    view = "pending";
  }

  async function fetchOrders(force = false) {
    if (!isActive) return;
    const request = ++latestRead;

    // The pending view shares its cache with the position cards (FEAT-0057),
    // so opening this tab after looking at the positions list is free. The
    // history view is this component's alone — a closed plan can never belong
    // to an open position, so caching it would buy nothing.
    if (view === "pending") {
      // BUG-0661: `force` after a mutation. `invalidate()` bumps the store's
      // request generation, which dooms any request already in flight — so a
      // non-forced read would join that doomed request, be dropped, and render
      // the pre-cancel cache as if the cancel had not happened. Callers that
      // only open the tab leave it off, which is what keeps FEAT-0057's shared
      // cache free.
      await tpSlState.ensureFresh(Date.now(), force);
      return;
    }

    historyLoading = true;
    historyError = "";
    historyIncomplete = false;
    historyOrders = [];
    try {
      const read = await activeExchange().trading.fetchTpSlOrders(view);
      if (request === latestRead) historyOrders = read;
    } catch (e) {
      if (request !== latestRead) return;
      if (e instanceof TpSlPartialReadError) {
        historyOrders = e.orders;
        historyIncomplete = true;
        return;
      }
      console.error("TP/SL Global Error:", e);
      historyError = describeFetchError(e instanceof Error ? e.message : String(e));
    } finally {
      if (request === latestRead) historyLoading = false;
    }
  }

  // BUG-1060 — while the pending list is on screen it follows the venue, also
  // when the socket says nothing. The store decides whether a tick reads.
  const POLL_TICK_MS = 250;
  $effect(() => {
    if (!isActive || view !== "pending") return;
    const tick = () => {
      if (document.visibilityState !== "hidden") void tpSlState.poll();
    };
    const timer = setInterval(tick, POLL_TICK_MS);
    return () => clearInterval(timer);
  });

  async function handleCancel(order: TpSlOrder) {
    // FEAT-0378: cancelling a plan is an order-alteration on live credentials,
    // and the native prompt cannot show a chip.
    const accountLine = $_("common.accountLine", {
      values: { account: activeAccountLabel() },
    });
    if (!confirm(accountLine + "\n\n" + $_("dashboard.alerts.confirmCancel"))) return;

    try {
      await activeExchange().trading.cancelTpSlOrder(order);
      toastService.success($_("dashboard.alerts.orderCancelled"));
      // The position cards read the same cache; leaving it stale would show
      // a stop that no longer exists. Forced so the refresh cannot be
      // swallowed by a request that started before the cancel (BUG-0661).
      tpSlState.invalidate();
      fetchOrders(true); // Refresh
    } catch (e) {
      // A gate refusal (FEAT-0011) already names the field that disagreed,
      // and a venue refusal (FEAT-0229) already names what this exchange
      // cannot do; collapsing either into the generic "cancel failed" would
      // throw that away.
      if (e instanceof OrderRefusedError || isExchangeUnsupportedError(e)) {
        toastService.error(getDisplayMessage(e, $_));
        return;
      }
      const message = e instanceof Error ? e.message : String(e);
      const msg =
        message.startsWith("dashboard.alerts")
          ? $_(message as TranslationKey)
          : $_("dashboard.alerts.cancelFailed");
      toastService.error(msg);
    }
  }

  function openEdit(order: TpSlOrder) {
    editingOrder = order;
    showEditModal = true;
  }

  function handleEditSuccess() {
    showEditModal = false;
    editingOrder = null;
    tpSlState.invalidate();
    fetchOrders(true);
  }

  $effect(() => {
    if (isActive) fetchOrders();
  });
  $effect(() => {
    if (view) fetchOrders();
  });

  function formatDate(ts: number) {
    if (!ts) return "-";
    const d = new Date(Number(ts));  // audit: safe — epoch-ms timestamp, not a financial value
    return `${d.getDate()}.${
      d.getMonth() + 1
    } ${d.getHours()}:${d.getMinutes()}`;
  }

  // Helper to determine type label
  function getTypeLabel(o: TpSlOrder) {
    if (o.planType === "PROFIT") return "TP";
    if (o.planType === "LOSS") return "SL";
    return "Plan";
  }
</script>

<div class="flex flex-col h-full bg-[var(--bg-secondary)]">
  <!-- Sub-Tabs for Pending/History -->
  <div
    class="flex border-b border-[var(--border-color)] bg-[var(--bg-primary)] text-10px"
  >
    <button
      class="flex-1 py-1.5 font-bold transition-colors"
      class:text-[var(--accent-ink)]={view === "pending"}
      class:bg-[var(--bg-secondary)]={view === "pending"}
      onclick={showPending}
    >
      {$_("dashboard.tpslManager.pending")}
    </button>
    <button
      class="flex-1 py-1.5 font-bold transition-colors"
      class:text-[var(--accent-ink)]={view === "history"}
      class:bg-[var(--bg-secondary)]={view === "history"}
      onclick={() => (view = "history")}
    >
      {$_("dashboard.tpslManager.history")}
    </button>
  </div>

  <!-- List -->
  <div class="flex-1 overflow-y-auto p-2 scrollbar-thin max-h-[var(--list-max-height)]">
    {#if notUpdated}
      <div class="text-xs text-[var(--danger-ink)] p-2 text-center" role="status">
        {notUpdated}
      </div>
    {/if}
    {#if incomplete}
      <div class="text-xs text-[var(--danger-ink)] p-2 text-center" role="status">
        {$_("dashboard.tpslManager.incomplete")}
      </div>
    {/if}
    {#if loading}
      <div class="flex justify-center p-4">
        <div
          class="animate-spin rounded-full h-5 w-5 border-b-2 border-[var(--accent-ink)]"
        ></div>
      </div>
    {:else if error}
      <div class="text-xs text-[var(--danger-ink)] p-2 text-center">
        {error}
      </div>
    {:else if orders.length === 0 && !incomplete}
      <div class="text-xs text-[var(--text-secondary)] text-center p-4">
        {$_("dashboard.noTpSlOrders", { values: { view: view } })}
      </div>
    {:else if view === "history"}
      <div class="flex flex-col gap-2">
        {#each historyRows as row (row.id)}
          <div
            class="bg-[var(--bg-primary)] rounded border border-[var(--border-color)] p-2"
            data-testid="tpsl-history-row"
          >
            <span class="font-bold text-xs text-[var(--text-primary)]">{row.legs[0].symbol}</span>
            {#each row.legs as leg (leg.orderId)}
              <div class="flex justify-between gap-x-2 text-11px text-[var(--text-secondary)]">
                <span
                  class="font-bold"
                  class:text-[var(--success-ink)]={getTypeLabel(leg) === "TP"}
                  class:text-[var(--danger-ink)]={getTypeLabel(leg) === "SL"}>{getTypeLabel(leg)}</span
                >
                <span>
                  {$_("dashboard.tpslManager.trigger")} <span class="text-[var(--text-primary)]"
                    >{formatDecimalDynamic(leg.triggerPrice, 4)}</span
                  >
                </span>
                <span>
                  {$_("dashboard.tpslManager.amount")} <span class="text-[var(--text-primary)]"
                    >{formatDecimalDynamic(leg.qty || (leg.amount as string | number | undefined), 4)}</span
                  >
                </span>
              </div>
            {/each}
            <div
              class="flex justify-between items-center mt-1 pt-1 border-t border-[var(--border-color)] text-9px"
            >
              <span class="text-[var(--text-tertiary)]"
                >{formatDate(row.legs[0].ctime || row.legs[0].createTime || 0)}</span
              >
              <span class="text-[var(--text-secondary)]">{historyStatus(row.legs)}</span>
            </div>
          </div>
        {/each}
      </div>
    {:else}
      <div class="flex flex-col gap-2">
        {#each orders as order}
          <div
            class="bg-[var(--bg-primary)] rounded border border-[var(--border-color)] p-2 relative group"
          >
            <div class="flex justify-between items-start mb-1">
              <span class="font-bold text-xs text-[var(--text-primary)]"
                >{order.symbol}</span
              >
              <span
                class="text-10px px-1 rounded font-bold"
                class:text-[var(--success-ink)]={getTypeLabel(order) === "TP"}
                class:text-[var(--danger-ink)]={getTypeLabel(order) === "SL"}
              >
                {getTypeLabel(order)}
              </span>
            </div>

            <div
              class="grid grid-cols-2 gap-x-2 text-11px text-[var(--text-secondary)] mb-1"
            >
              <div>
                {$_("dashboard.tpslManager.trigger")} <span class="text-[var(--text-primary)]"
                  >{formatDecimalDynamic(order.triggerPrice, 4)}</span
                >
              </div>
              <div class="text-right">
                {$_("dashboard.tpslManager.amount")} <span class="text-[var(--text-primary)]"
                  >{formatDecimalDynamic(order.qty || (order.amount as string | number | undefined), 4)}</span
                >
              </div>
            </div>

            <div
              class="flex justify-between items-center mt-1 pt-1 border-t border-[var(--border-color)] border-opacity-30"
            >
              <span class="text-9px text-[var(--text-tertiary)]"
                >{formatDate(order.ctime || order.createTime || 0)}</span
              >

                <div class="flex gap-2">
                  <button
                    class="text-[var(--text-secondary)] hover:text-[var(--accent-ink)]"
                    title={$_("dashboard.tpslManager.editTooltip")}
                    onclick={() => openEdit(order)}
                  >
                    <svg
                      xmlns="http://www.w3.org/2000/svg"
                      class="h-3.5 w-3.5"
                      fill="none"
                      viewBox="0 0 24 24"
                      stroke="currentColor"
                    >
                      <path
                        stroke-linecap="round"
                        stroke-linejoin="round"
                        stroke-width="2"
                        d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z"
                      />
                    </svg>
                  </button>
                  <button
                    class="text-[var(--text-secondary)] hover:text-[var(--danger-ink)]"
                    title={$_("dashboard.tpslManager.cancelTooltip")}
                    onclick={() => handleCancel(order)}
                  >
                    <svg
                      xmlns="http://www.w3.org/2000/svg"
                      class="h-3.5 w-3.5"
                      fill="none"
                      viewBox="0 0 24 24"
                      stroke="currentColor"
                    >
                      <path
                        stroke-linecap="round"
                        stroke-linejoin="round"
                        stroke-width="2"
                        d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"
                      />
                    </svg>
                  </button>
                </div>
            </div>
          </div>
        {/each}
      </div>
    {/if}
  </div>
</div>

{#if showEditModal}
  <TpSlEditModal
    order={editingOrder}
    onclose={() => (showEditModal = false)}
    onsuccess={handleEditSuccess}
  />
{/if}
