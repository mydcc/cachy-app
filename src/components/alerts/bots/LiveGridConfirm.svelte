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
  FEAT-0879 stage 4 — the confirmation of a live start (ADR-0031 decision 11):
  it names the account, the budget, the venue stop and the limits in force.
  Nothing is written or sent before its button is pressed.
-->

<script lang="ts">
    import type { Decimal } from "decimal.js";
    import { _ } from "../../../locales/i18n";
    import type { TranslationKey } from "../../../locales/schema";
    import type { GridDocument } from "../../../lib/rules/types";
    import type { GridActionResult, GridStartOptions } from "../../../services/alertEngine/gridRuntime";
    import { gridPriceStops, protectiveStopPrices } from "../../../services/alertEngine/gridPriceStop";
    import {
        LIVE_GRID_LIMIT_KEYS,
        type LiveGridLimitKey,
        type LiveGridLimits,
    } from "../../../services/alertEngine/liveGridReadiness";
    import { logger } from "../../../services/logger";
    import { gridRefusalKey, gridRiskOffer, type GridRiskOffer } from "../../shared/gridRefusalKey";
    import Button from "../../shared/Button.svelte";

    let {
        grid,
        accountName,
        limits,
        onrun,
        onclose,
    }: {
        grid: GridDocument;
        accountName: string;
        limits: LiveGridLimits;
        onrun: (options?: GridStartOptions) => Promise<GridActionResult>;
        onclose: () => void;
    } = $props();

    const LIMIT_LABELS: Record<LiveGridLimitKey, TranslationKey> = {
        maxLeverage: "settings.risk.maxLeverage",
        maxDailyLossUsdt: "settings.risk.maxDailyLoss",
        autoEngageDailyLossUsdt: "settings.risk.killSwitch.autoEngage.label",
        maxLiveGridBudgetUsdt: "settings.risk.liveGrids.maxLiveGridBudget",
        maxLiveGridsTotalBudgetUsdt: "settings.risk.liveGrids.maxLiveGridsTotalBudget",
    };

    const instanceId = $props.id();
    let busy = $state(false);
    let refusal = $state<TranslationKey | null>(null);
    let offer = $state<GridRiskOffer | null>(null);

    let venueStop = $derived.by(() => {
        if (grid.relative_range !== undefined) {
            return $_("botsList.grid.runLive.venueStopRelative", {
                values: { pct: grid.relative_range.stop_pct },
            });
        }
        const stops = protectiveStopPrices(gridPriceStops(grid));
        const prices = [stops.long, stops.short].filter((p): p is Decimal => p !== null);
        return prices.length === 0 ? "—" : prices.map((p) => p.toString()).join(" / ");
    });

    function limitText(key: LiveGridLimitKey): string {
        const value = limits[key];
        if (value === null) return $_("botsList.grid.runLive.unset");
        return key === "maxLeverage" ? `${value.toString()}x` : `${value.toString()} USDT`;
    }

    async function run(): Promise<void> {
        if (busy) return;
        busy = true;
        const accepted = offer;
        refusal = null;
        offer = null;
        try {
            const result = await onrun(
                accepted ? { confirmLiquidationRisk: true, acceptedRisks: accepted.risks } : undefined,
            );
            if (result.ok) {
                onclose();
                return;
            }
            refusal = gridRefusalKey(result.reason);
            offer = gridRiskOffer(result.reason, "start", "armed");
        } catch (e) {
            logger.error("alerts", "[Automation] Running a grid live failed", e);
            refusal = "settings.automation.grid.startFailed";
        } finally {
            busy = false;
        }
    }
</script>

<div class="live-confirm" role="group" aria-label={$_("botsList.grid.runLive.title", { values: { name: grid.name } })} data-testid="live-grid-confirm">
    <p class="text-sm font-semibold">{$_("botsList.grid.runLive.title", { values: { name: grid.name } })}</p>
    <dl>
        <dt>{$_("botsList.grid.runLive.account")}</dt>
        <dd data-testid="live-fact-account">{accountName}</dd>
        <dt>{$_("botsList.grid.runLive.market")}</dt>
        <dd data-testid="live-fact-market">{grid.symbol}</dd>
        <dt>{$_("botsList.grid.runLive.budget")}</dt>
        <dd data-testid="live-fact-budget">{grid.sizing.amount} USDT</dd>
        <dt>{$_("botsList.grid.runLive.leverage")}</dt>
        <dd data-testid="live-fact-leverage">{grid.leverage ? `${grid.leverage}x` : "—"}</dd>
        <dt>{$_("botsList.grid.runLive.venueStop")}</dt>
        <dd data-testid="live-fact-venueStop">{venueStop}</dd>
    </dl>
    <p class="text-xs font-semibold">{$_("botsList.grid.runLive.limits")}</p>
    <dl>
        {#each LIVE_GRID_LIMIT_KEYS as key (key)}
            <dt>{$_(LIMIT_LABELS[key])}</dt>
            <dd data-testid={`live-fact-${key}`}>{limitText(key)}</dd>
        {/each}
    </dl>
    <p class="text-xs text-[var(--warning-color)]">{$_("botsList.grid.runLive.warning")}</p>
    {#if refusal}
        <p class="text-xs text-[var(--danger-color)]" role="alert">{$_(refusal)}</p>
    {/if}
    {#if offer}
        <ul class="list-disc pl-4 text-xs text-[var(--warning-color)]" data-testid="live-grid-risks">
            {#each offer.keys as key (key)}
                <li>{$_(key)}</li>
            {/each}
        </ul>
    {/if}
    <div class="actions">
        <Button variant="ghost" size="xs" onClick={onclose} disabled={busy} id={`live-grid-cancel-${instanceId}`}>
            {$_("botsList.grid.runLive.cancel")}
        </Button>
        <Button variant="danger" size="xs" onClick={() => void run()} disabled={busy} id={`live-grid-run-${instanceId}`}>
            {$_(offer ? "botsList.grid.runLive.confirmAnyway" : "botsList.grid.runLive.confirm")}
        </Button>
    </div>
</div>

<style>
    .live-confirm {
        display: flex;
        flex-direction: column;
        gap: var(--space-2);
        padding: var(--space-3);
        border: 1px solid var(--danger-color);
        border-radius: var(--radius-sm);
        background: var(--bg-secondary);
    }

    dl {
        display: grid;
        grid-template-columns: max-content 1fr;
        gap: var(--space-1) var(--space-3);
        margin: 0;
        font-size: 0.75rem;
    }

    dt {
        color: var(--text-secondary);
    }

    dd {
        margin: 0;
        font-variant-numeric: tabular-nums;
    }

    .actions {
        display: flex;
        justify-content: flex-end;
        gap: var(--space-2);
    }
</style>
