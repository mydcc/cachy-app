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
    import { untrack } from "svelte";
    import type { Decimal } from "decimal.js";
    import { _ } from "../../../locales/i18n";
    import { groupThousands } from "../../../lib/i18n/formatDecimal";
    import type { TranslationKey } from "../../../locales/schema";
    import type { GridDocument } from "../../../lib/rules/types";
    import type { GridActionResult, GridStartOptions } from "../../../services/alertEngine/gridRuntime";
    import { gridPriceStops, protectiveStopPrices } from "../../../services/alertEngine/gridPriceStop";
    import {
        LIVE_GRID_LIMIT_KEYS,
        type LiveGridLimitKey,
        type LiveGridLimits,
    } from "../../../services/alertEngine/liveGridReadiness";
    import { positionModeOf } from "../../../services/alertEngine/liveGrid";
    import { currentPositionMode } from "../../../services/trade/openTradeSide";
    import { logger } from "../../../services/logger";
    import { accountState } from "../../../stores/account.svelte";
    import { riskState } from "../../../stores/riskLimits.svelte";
    import { gridRefusalText, gridRiskOffer, KILL_SWITCH_REFUSAL, type GridRiskOffer } from "../../shared/gridRefusalKey";
    import Button from "../../shared/Button.svelte";
    import RowConfirm from "../../shared/RowConfirm.svelte";

    /** BUG-0975 — which press the question belongs to. */
    type Mode = "runLive" | "start" | "arm" | "resume";

    let {
        mode = "runLive",
        grid,
        accountName,
        limits,
        initialOffer = null,
        onrun,
        onclose,
    }: {
        mode?: Mode;
        grid: GridDocument;
        accountName: string;
        limits: LiveGridLimits;
        /** FEAT-0876 — risks the row already asked about; confirming accepts them. */
        initialOffer?: GridRiskOffer | null;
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

    const COPY: Record<Mode, { title: TranslationKey; confirm: TranslationKey; anyway: TranslationKey }> = {
        runLive: {
            title: "botsList.grid.runLive.title",
            confirm: "botsList.grid.runLive.confirm",
            anyway: "botsList.grid.runLive.confirmAnyway",
        },
        start: {
            title: "botsList.grid.liveAction.start.title",
            confirm: "botsList.grid.liveAction.start.confirm",
            anyway: "botsList.grid.liveAction.start.confirmAnyway",
        },
        arm: {
            title: "botsList.grid.liveAction.arm.title",
            confirm: "botsList.grid.liveAction.arm.confirm",
            anyway: "botsList.grid.liveAction.arm.confirmAnyway",
        },
        resume: {
            title: "botsList.grid.liveAction.resume.title",
            confirm: "botsList.grid.liveAction.resume.confirm",
            anyway: "botsList.grid.liveAction.resume.confirmAnyway",
        },
    };
    type Refused = Extract<GridActionResult, { ok: false }>;
    let copy = $derived(COPY[mode]);
    let title = $derived($_(copy.title, { values: { name: grid.name } }));

    const instanceId = $props.id();
    let busy = $state(false);
    /* `about`: the account state that settles the refusal once it has changed. */
    /* Codes, not sentences: the text follows the language. No `result`: the run threw. */
    let refusal = $state<{ result?: Refused; about: "mode" | "killSwitch" | null } | null>(null);
    /* Counts the refusals: each is a new alert, also when it repeats the text before it. */
    let refusals = $state(0);
    let refusedInMode = $state<ReturnType<typeof positionModeOf>>(null);
    let refusedWhileKilled = $state(false);
    let offer = $state<GridRiskOffer | null>(untrack(() => initialOffer ?? null));

    let venueStop = $derived.by(() => {
        if (grid.relative_range !== undefined) {
            return $_("botsList.grid.runLive.venueStopRelative", {
                values: { pct: grid.relative_range.stop_pct },
            });
        }
        const stops = protectiveStopPrices(gridPriceStops(grid));
        const prices = [stops.long, stops.short].filter((p): p is Decimal => p !== null);
        return prices.length === 0 ? "—" : prices.map((p) => groupThousands(p.toString())).join(" / ");
    });

    /* BUG-1033 — the mode the start will check, named before the button is pressed. */
    /* BUG-1057 — only a mode the start would accept is named. The clock ticks
       because a reading ages without anything being written. */
    let clock = $state(Date.now());
    $effect(() => {
        const timer = setInterval(() => (clock = Date.now()), 1_000);
        return () => clearInterval(timer);
    });
    let positionMode = $derived.by(() => {
        void clock;
        return positionModeOf(currentPositionMode(accountState.positionModeReading));
    });
    let positionModeText = $derived<TranslationKey>(
        positionMode === null
            ? "botsList.grid.runLive.positionModeUnknown"
            : positionMode === "HEDGE"
              ? "botsList.grid.runLive.positionModeHedge"
              : "botsList.grid.runLive.positionModeOneWay",
    );
    const HEDGE_REQUIRED = "botsList.grid.refusal.liveHedgeModeRequired" satisfies TranslationKey;
    let killed = $derived(riskState.isKillSwitchEngaged);
    /* A refusal over the mode is settled once another mode is known, one over
       the kill switch once the switch it was refused under is released. */
    let settled = $derived(
        (refusal?.about === "mode" && positionMode !== null && positionMode !== refusedInMode) ||
            (refusal?.about === "killSwitch" && refusedWhileKilled && !killed),
    );
    let openRefusal = $derived(settled ? null : refusal);
    let refusalText = $derived.by(() => {
        if (openRefusal === null) return null;
        // A live grid's failure is never about the paper book (BUG-0910).
        const reason = !openRefusal.result
            ? $_("settings.automation.grid.startFailed")
            : openRefusal.about === "mode" && refusedInMode === null
              ? $_("botsList.grid.runLive.hedgeModeUnknown")
              : gridRefusalText($_, openRefusal.result, true);
        // BUG-1064 — a refusal may repeat the notice word for word; numbered,
        // every press visibly has its own answer.
        return $_("botsList.grid.runLive.refusedAttempt", {
            values: { count: groupThousands(String(refusals)), reason },
        });
    });
    /* A switch engaged after the refusal can be released too. */
    $effect(() => {
        if (refusal?.about === "killSwitch" && killed) refusedWhileKilled = true;
    });
    /* A one-way account is refused for certain: say so without a press. */
    let notice = $derived(refusalText ?? (positionMode === "ONE_WAY" ? $_(HEDGE_REQUIRED) : null));
    /* BUG-1034 — so is every opening order while the kill switch is on. */
    let warnKilled = $derived(killed && openRefusal?.about !== "killSwitch");

    function refuse(result?: Refused, about: "mode" | "killSwitch" | null = null): void {
        refusal = { result, about };
        refusedInMode = positionMode;
        refusedWhileKilled = killed;
        refusals += 1;
    }

    function limitText(key: LiveGridLimitKey): string {
        const value = limits[key];
        if (value === null) return $_("botsList.grid.runLive.unset");
        return key === "maxLeverage" ? `${value.toString()}x` : `${groupThousands(value.toString())} USDT`;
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
            refuse(
                result,
                result.reason === "live-hedge-mode-required"
                    ? "mode"
                    : result.refusal?.reason === KILL_SWITCH_REFUSAL
                      ? "killSwitch"
                      : null,
            );
            offer = gridRiskOffer(result.reason, mode === "resume" ? "resume" : "start", "armed");
        } catch (e) {
            logger.error("alerts", "[Automation] Running a grid live failed", e);
            refuse();
        } finally {
            busy = false;
        }
    }
</script>

<!-- A run in flight is not left: its refusal would have nowhere to show. -->
<RowConfirm role="presentation" tone="bare" oncancel={() => { if (!busy) onclose(); }}>
<div class="live-confirm" role="group" aria-label={title} data-testid="live-grid-confirm">
    <p class="text-sm font-semibold">{title}</p>
    <dl>
        <dt>{$_("botsList.grid.runLive.account")}</dt>
        <dd data-testid="live-fact-account">{accountName}</dd>
        <dt>{$_("botsList.grid.runLive.market")}</dt>
        <dd data-testid="live-fact-market">{grid.symbol}</dd>
        <dt>{$_("botsList.grid.runLive.budget")}</dt>
        <dd data-testid="live-fact-budget">{groupThousands(grid.sizing.amount)} USDT</dd>
        <dt>{$_("botsList.grid.runLive.leverage")}</dt>
        <dd data-testid="live-fact-leverage">{grid.leverage ? `${grid.leverage}x` : "—"}</dd>
        <dt>{$_("botsList.grid.runLive.positionMode")}</dt>
        <dd data-testid="live-fact-positionMode">{$_(positionModeText)}</dd>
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
    <p class="text-xs text-[var(--warning-ink)]">{$_("botsList.grid.runLive.warning")}</p>
    {#if warnKilled}
        <p class="refusal text-sm font-semibold" role="alert" data-testid="live-grid-kill-switch">
            {$_(mode === "arm" ? "botsList.grid.runLive.killSwitchOnArm" : "botsList.grid.runLive.killSwitchOn")}
        </p>
    {/if}
    {#key refusals}
        {#if notice}
            <p class="refusal text-sm font-semibold" role="alert">{notice}</p>
        {/if}
    {/key}
    {#if offer}
        <ul class="list-disc pl-4 text-xs text-[var(--warning-ink)]" data-testid="live-grid-risks">
            {#each offer.keys as key (key)}
                <li>{$_(key)}</li>
            {/each}
        </ul>
    {/if}
    <div class="actions">
        <Button variant="ghost" size="xs" onClick={onclose} disabled={busy} id={`live-grid-cancel-${instanceId}`}>
            {$_("botsList.grid.runLive.cancel")}
        </Button>
        <Button variant="danger" size="xs" onClick={() => void run()} ariaDisabled={busy} ariaBusy={busy} id={`live-grid-run-${instanceId}`}>
            {$_(offer ? copy.anyway : copy.confirm)}
        </Button>
    </div>
</div>
</RowConfirm>

<style>
    .live-confirm {
        display: flex;
        flex-direction: column;
        gap: var(--space-2);
        padding: var(--space-3);
        border: 1px solid var(--danger-ink);
        border-radius: var(--radius-sm);
        background: var(--bg-secondary);
    }

    dl {
        display: grid;
        grid-template-columns: max-content 1fr;
        gap: var(--space-1) var(--space-3);
        margin: 0;
        font-size: var(--type-xs);
    }

    dt {
        color: var(--text-secondary);
    }

    dd {
        margin: 0;
        font-variant-numeric: tabular-nums;
    }

    .refusal {
        padding: var(--space-2);
        border: 1px solid var(--danger-ink);
        border-radius: var(--radius-sm);
        color: var(--danger-ink);
    }

    .actions {
        display: flex;
        justify-content: flex-end;
        gap: var(--space-2);
    }
</style>
