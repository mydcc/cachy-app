<!--
  Copyright (C) 2026 MYDCT

  This program is free software: you can redistribute it and/or modify
  it under the terms of the GNU Affero General Public License as
  published by the Free Software Foundation, either version 3 of the
  License, or (at your option) any later version.

  This program is distributed in the hope that it will be useful,
  but WITHOUT ANY WARRANTY; without even the implied warranty of
  MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
  GNU Affero General Public License for more details.

  You should have received a copy of the GNU Affero General Public License
  along with this program.  If not, see <https://www.gnu.org/licenses/>.
-->

<!--
  FEAT-0880 / ADR-0033 — the report of one grid backtest.

  Store-free: the editor runs the backtest and hands the outcome in. The panel
  states the result as a pessimistic simulation, says where a venue would have
  liquidated the grid, and lists every factor the replay could not read.
-->

<script lang="ts">
    import { Decimal } from "decimal.js";
    import InfoTip from "../../shared/InfoTip.svelte";
    import type { SentenceTranslator } from "../../../lib/rules/ruleSentence";
    import type { GridBacktestCacheOutcome } from "../../../services/alertEngine/gridBacktestOnCache";

    interface Props {
        /** The last result, or `null` before the first run. */
        outcome: GridBacktestCacheOutcome | null;
        busy: boolean;
        onrun: () => void;
        t: SentenceTranslator;
    }

    let { outcome, busy, onrun, t }: Props = $props();

    function money(value: Decimal): string {
        return value.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
    }

    const REFUSALS: Record<string, string> = {
        "no-candles": "settings.automation.grid.backtestRefusedNoCandles",
        "timeframe-unsupported": "settings.automation.grid.backtestRefusedTimeframe",
        "leverage-required": "settings.automation.grid.backtestRefusedLeverage",
    };

    const UNMODELLED: Record<string, string> = {
        funding: "settings.automation.grid.backtestUnmodelledFunding",
        slippage: "settings.automation.grid.backtestUnmodelledSlippage",
        "partial-fills": "settings.automation.grid.backtestUnmodelledPartialFills",
        "queue-position": "settings.automation.grid.backtestUnmodelledQueuePosition",
        outages: "settings.automation.grid.backtestUnmodelledOutages",
        start_trigger: "settings.automation.grid.backtestUnmodelledStartTrigger",
        trend_filter: "settings.automation.grid.backtestUnmodelledTrendFilter",
        stop_out_indicator: "settings.automation.grid.backtestUnmodelledStopOutIndicator",
        "candle-gap": "settings.automation.grid.backtestUnmodelledCandleGap",
    };

    let refusal = $derived.by(() => {
        if (outcome === null || outcome.ok) return null;
        const key = REFUSALS[outcome.reason];
        return key !== undefined
            ? t(key)
            : t("settings.automation.grid.backtestRefusedOther", { reason: outcome.reason });
    });
    let report = $derived(outcome?.ok ? outcome.report : null);
    let source = $derived(outcome?.ok ? outcome.source : null);

    function utc(ms: number): string {
        return `${new Date(ms).toISOString().slice(0, 16).replace("T", " ")} UTC`;
    }
    let unmodelled = $derived(
        (report?.unmodelled ?? []).map((reason) => (UNMODELLED[reason] ? t(UNMODELLED[reason]) : reason)),
    );
</script>

<section
    class="flex flex-col gap-2 rounded border border-[var(--border-color)] bg-[var(--bg-primary)] p-3 text-xs"
    data-testid="grid-backtest"
>
    <div class="flex flex-wrap items-center justify-between gap-2">
        <span class="font-semibold text-[var(--text-primary)]">{t("settings.automation.grid.backtestTitle")}</span>
        <button
            type="button"
            data-testid="grid-backtest-run"
            disabled={busy}
            class="rounded border border-[var(--border-color)] bg-[var(--bg-secondary)] px-2 py-1 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-tertiary)] transition-colors"
            onclick={onrun}
        >
            {t(busy ? "settings.automation.grid.backtestRunning" : "settings.automation.grid.backtestRun")}
        </button>
    </div>
    <InfoTip text={t("settings.automation.grid.backtestHint")} />

    {#if refusal !== null}
        <p class="text-[var(--danger-color)]" role="alert" data-testid="grid-backtest-refusal">{refusal}</p>
    {/if}

    {#if report !== null}
        <p class="text-[var(--text-primary)]" data-testid="grid-backtest-summary">
            {t("settings.automation.grid.backtestSummary", {
                candles: report.replay.candlesRead,
                fills: report.replay.fills.length,
                realised: money(report.replay.realisedPnl),
                unrealised: money(report.replay.unrealisedPnl),
                equity: money(report.replay.equity),
            })}
        </p>
        <p class="text-[var(--text-secondary)]" data-testid="grid-backtest-fees">
            {t("settings.automation.grid.backtestFees", {
                maker: money(report.replay.fees.maker),
                taker: money(report.replay.fees.taker),
            })}
        </p>
        {#if source !== null}
            <p class="text-[var(--text-secondary)]" data-testid="grid-backtest-source">
                {t("settings.automation.grid.backtestSource", {
                    hash: source.documentHash,
                    venue: source.venue,
                    symbol: source.symbol,
                    timeframe: source.timeframe,
                    from: utc(source.fromMs),
                    to: utc(source.toMs),
                    model: source.fillModel,
                })}
            </p>
        {/if}
        <p class="text-[var(--text-secondary)]" data-testid="grid-backtest-stop">
            {#if report.replay.stopped !== null}
                {t("settings.automation.grid.backtestStopped", {
                    index: report.replay.stopped.candleIndex,
                    price: report.replay.stopped.price.toFixed(),
                })}
            {:else}
                {t("settings.automation.grid.backtestNotStopped")}
            {/if}
            {#if report.replay.trailShifts > 0}
                {t("settings.automation.grid.backtestTrail", { shifts: report.replay.trailShifts })}
            {/if}
        </p>

        <div data-testid="grid-backtest-liquidation">
            {#if report.liquidation.gate.verdict === "refused"}
                <p class="text-[var(--danger-color)]" role="alert">
                    {t("settings.automation.grid.backtestLiquidationRefused")}
                </p>
            {:else if report.liquidation.gate.verdict === "confirm"}
                <p class="text-[var(--warning-color)]">{t("settings.automation.grid.backtestLiquidationConfirm")}</p>
            {:else}
                <p class="text-[var(--text-secondary)]">{t("settings.automation.grid.backtestLiquidationClear")}</p>
            {/if}
            {#each report.liquidation.reached as reach (reach.direction)}
                <p class="text-[var(--danger-color)]" role="alert" data-testid="grid-backtest-reached">
                    {t("settings.automation.grid.backtestReached", {
                        direction: t(
                            reach.direction === "long"
                                ? "settings.automation.grid.directionLong"
                                : "settings.automation.grid.directionShort",
                        ),
                        price: reach.price.toSignificantDigits(8).toFixed(),
                        index: reach.candleIndex,
                    })}
                </p>
            {/each}
        </div>

        <div class="text-[var(--text-secondary)]" data-testid="grid-backtest-unmodelled">
            <p>{t("settings.automation.grid.backtestUnmodelledTitle")}</p>
            <ul class="list-disc pl-4">
                {#each unmodelled as item (item)}
                    <li>{item}</li>
                {/each}
            </ul>
        </div>
    {/if}
</section>
