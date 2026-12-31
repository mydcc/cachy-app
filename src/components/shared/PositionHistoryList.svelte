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
  BUG-1046 — closed positions with price result, fees, funding and net. A click
  opens the lifecycle and it stays open until the next click. Read only.
-->
<script lang="ts">
  import { untrack } from "svelte";
  import type { Decimal } from "decimal.js";
  import { _, locale } from "../../locales/i18n";
  import type { TranslationKey } from "../../locales/schema";
  import { formatDecimalDynamic } from "../../lib/i18n/formatDecimal";
  import { appFetch } from "../../lib/appAuth";
  import { accountEpoch } from "../../services/accountEpoch.svelte";
  import { settingsState } from "../../stores/settings.svelte";
  import { keysForActiveAccount } from "../../stores/settings/accounts";
  import {
    readClosedPositions,
    readPositionStops,
    type ClosedPosition,
    type PositionStopRow,
  } from "../../services/positionHistory";

  const PAGE = 20;

  type Stops = { loading: boolean; rows: PositionStopRow[]; complete: boolean };

  let positions = $state<ClosedPosition[]>([]);
  let loading = $state(false);
  let failed = $state(false);
  let hasMore = $state(false);
  let expandedId = $state<string | null>(null);
  let stops = $state<Record<string, Stops>>({});
  let nextSkip = 0;
  /** A refresh or an account switch makes every earlier answer stale. */
  let generation = 0;

  function signingKeys() {
    const keys = keysForActiveAccount(settingsState.accounts, settingsState.activeAccountId, "bitunix");
    return keys?.key && keys.secret ? { apiKey: keys.key, apiSecret: keys.secret } : undefined;
  }

  async function load(append: boolean) {
    failed = false;
    if (!append) {
      generation++;
      nextSkip = 0;
      // A lifecycle left open would stand there without its TP/SL rows.
      expandedId = null;
      stops = {};
      loading = false;
    }
    const keys = signingKeys();
    if (!keys) {
      failed = true;
      return;
    }
    const own = generation;
    const session = accountEpoch.current();
    const stale = () => own !== generation || !accountEpoch.isCurrent(session);
    loading = true;
    try {
      const page = await readClosedPositions(keys, { skip: nextSkip, limit: PAGE }, appFetch);
      if (stale()) return;
      // A position closed meanwhile shifts the pages: list each id once.
      const byId = new Map((append ? positions : []).map((p) => [p.positionId, p]));
      for (const p of page.positions) byId.set(p.positionId, p);
      positions = [...byId.values()];
      nextSkip = page.nextSkip;
      hasMore = page.hasMore;
    } catch (e) {
      if (stale()) return;
      console.warn("[History] Closed positions could not be read", e);
      failed = true;
    } finally {
      if (own === generation) loading = false;
    }
  }

  async function toggle(position: ClosedPosition) {
    const id = position.positionId;
    expandedId = expandedId === id ? null : id;
    const known = stops[id];
    if (expandedId === null || known?.loading || known?.complete) return;
    const keys = signingKeys();
    if (!keys) return;
    const own = generation;
    const session = accountEpoch.current();
    stops[id] = { loading: true, rows: [], complete: false };
    const read = await readPositionStops(keys, position, appFetch);
    if (own !== generation || !accountEpoch.isCurrent(session)) return;
    stops[id] = { loading: false, ...read };
  }

  $effect(() => {
    void accountEpoch.seq;
    untrack(() => {
      // The previous account's rows never stand under the new one.
      positions = [];
      hasMore = false;
      void load(false);
    });
  });

  const tone = (value: Decimal | undefined) =>
    value?.gt(0) ? "text-[var(--success-ink)]" : value?.lt(0) ? "text-[var(--danger-ink)]" : "";

  const amount = (value: Decimal | undefined) => (value ? formatDecimalDynamic(value, 8) : "—");
  const signed = (value: Decimal | undefined) => (value?.gt(0) ? `+${amount(value)}` : amount(value));

  function time(timestamp: number | undefined) {
    if (timestamp === undefined) return "—";
    return new Intl.DateTimeFormat($locale || "en", {
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(new Date(timestamp));
  }

  const STATUS: Record<string, TranslationKey> = {
    FILLED: "dashboard.positionHistory.status.triggered",
    SYSTEM_CANCELED: "dashboard.positionHistory.status.held",
    CANCELED: "dashboard.positionHistory.status.cancelled",
  };
</script>

{#snippet figure(label: string, text: string, value: Decimal | undefined, testid: string)}
  <div class="flex justify-between gap-2">
    <span class="text-[var(--text-secondary)]">{label}</span>
    <span class={["font-mono", tone(value)]} data-testid={testid}>{text}</span>
  </div>
{/snippet}

{#snippet level(label: string, price: Decimal, qty: Decimal | undefined)}
  <span class="font-mono">{label} {amount(price)}{qty ? ` × ${amount(qty)}` : ""}</span>
{/snippet}

<div class="p-2 overflow-y-auto max-h-[var(--list-max-height)] scrollbar-thin">
  <div class="flex justify-end mb-1">
    <button
      type="button"
      class="min-h-6 text-11px text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-75"
      disabled={loading}
      data-testid="position-history-refresh"
      onclick={() => load(false)}
    >
      {$_("dashboard.orderHistory.refresh")}
    </button>
  </div>

  {#if failed}
    <p class="text-xs text-[var(--danger-ink)] text-center p-2" data-testid="position-history-failed" role="alert">
      {$_("dashboard.positionHistory.loadFailed")}
    </p>
  {/if}

  {#if positions.length === 0}
    {#if loading}
      <div class="flex justify-center p-4" role="status" aria-label={$_("dashboard.positionHistory.loadingPositions")}>
        <div class="animate-spin rounded-full h-5 w-5 border-b-2 border-[var(--accent-ink)]"></div>
      </div>
    {:else if !failed}
      <p class="text-xs text-[var(--text-secondary)] text-center p-4">{$_("dashboard.noHistory")}</p>
    {/if}
  {:else}
    <ul class="flex flex-col gap-2">
      {#each positions as position (position.positionId)}
        <li class="bg-[var(--bg-primary)] rounded-lg border border-[var(--border-color)] text-xs">
          <button
            type="button"
            class="w-full p-2 flex justify-between gap-2 text-left rounded-lg focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring-color)]"
            aria-expanded={expandedId === position.positionId}
            aria-controls={expandedId === position.positionId ? `position-history-${position.positionId}` : undefined}
            data-testid="position-history-row"
            onclick={() => toggle(position)}
          >
            <span class="flex flex-col">
              <span class="font-bold text-sm text-[var(--text-primary)]">{position.symbol}</span>
              <span class="text-10px text-[var(--text-secondary)]">
                {position.side ?? ""}{position.leverage ? ` ${position.leverage}x` : ""} · {time(position.closedAt)}
              </span>
            </span>
            <span class="flex flex-col items-end">
              <span class="text-10px text-[var(--text-secondary)]">{$_("dashboard.positionHistory.net")}</span>
              <span class={["font-mono font-bold", tone(position.net)]} data-testid="position-history-net">
                {signed(position.net)}
              </span>
            </span>
          </button>

          {#if expandedId === position.positionId}
            <div id="position-history-{position.positionId}" data-testid="position-history-panel" class="border-t border-[var(--border-color)] p-2 flex flex-col gap-1 text-[var(--text-primary)]">
              {@render figure($_("dashboard.positionHistory.pricePnl"), signed(position.pricePnl), position.pricePnl, "position-history-price-pnl")}
              {@render figure($_("dashboard.positionHistory.fees"), signed(position.fee?.negated()), position.fee?.negated(), "position-history-fee")}
              {@render figure($_("dashboard.positionHistory.funding"), signed(position.funding), position.funding, "position-history-funding")}
              {@render figure($_("dashboard.positionHistory.net"), signed(position.net), position.net, "position-history-detail-net")}

              <ol class="mt-1 pt-1 border-t border-[var(--border-color)] flex flex-col gap-1" data-testid="position-history-lifecycle">
                <li class="flex justify-between gap-2">
                  <span>{time(position.openedAt)} · {$_("dashboard.positionHistory.opened")}</span>
                  <span class="font-mono">{amount(position.entryPrice)} × {amount(position.qty)}</span>
                </li>
                {#each stops[position.positionId]?.rows ?? [] as row (row.id)}
                  <li class="flex justify-between gap-2" data-testid="position-history-stop">
                    <span>{time(row.at)} · {STATUS[row.status] ? $_(STATUS[row.status]) : row.status}</span>
                    <span class="flex flex-col items-end">
                      {#if row.slPrice}{@render level("SL", row.slPrice, row.slQty)}{/if}
                      {#if row.tpPrice}{@render level("TP", row.tpPrice, row.tpQty)}{/if}
                    </span>
                  </li>
                {/each}
                {#if stops[position.positionId]?.loading}
                  <li class="text-[var(--text-secondary)]">{$_("dashboard.positionHistory.loadingStops")}</li>
                {:else if stops[position.positionId] && !stops[position.positionId].complete}
                  <li class="text-[var(--warning-ink)]" data-testid="position-history-stops-incomplete">
                    {$_("dashboard.positionHistory.stopsIncomplete")}
                  </li>
                {:else if stops[position.positionId]?.rows.length === 0}
                  <li class="text-[var(--text-secondary)]">{$_("dashboard.positionHistory.noStops")}</li>
                {/if}
                <li class="flex justify-between gap-2">
                  <span>{time(position.closedAt)} · {$_("dashboard.positionHistory.closed")}</span>
                  <span class="font-mono">{amount(position.closePrice)}</span>
                </li>
              </ol>
            </div>
          {/if}
        </li>
      {/each}
    </ul>
    {#if hasMore}
      <button
        type="button"
        class="w-full py-2 text-xs font-bold text-[var(--accent-ink)] bg-[var(--bg-secondary)] hover:bg-[var(--bg-tertiary)] rounded mt-2 disabled:opacity-75"
        disabled={loading}
        onclick={() => load(true)}
      >
        {$_("dashboard.positionHistory.loadMore")}
      </button>
    {/if}
  {/if}
</div>
