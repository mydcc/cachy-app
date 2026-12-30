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
    import { gridRefusalKey } from "../../shared/gridRefusalKey";
    import { formatDecimalFixed, groupThousands } from "../../../lib/i18n/formatDecimal";
    import type { SentenceTranslator } from "../../../lib/rules/ruleSentence";
    import type { GridBacktestCacheOutcome } from "../../../services/alertEngine/gridBacktestOnCache";
    import { GRID_BACKTEST_PERIODS_DAYS } from "../../../services/alertEngine/gridCandleLoader";

    interface Props {
        /** The last result, or `null` before the first run. */
        outcome: GridBacktestCacheOutcome | null;
        busy: boolean;
        /** 0..1 while candles load, `null` when nothing is known yet. */
        progress?: number | null;
        /** The period replayed, in days. */
        days: number;
        ondays: (days: number) => void;
        /** The draft cannot be run yet (a trigger value is missing). */
        blocked?: boolean;
        onrun: () => void;
        t: SentenceTranslator;
    }

    let { outcome, busy, progress = null, days, ondays, blocked = false, onrun, t }: Props = $props();


    function money(value: Decimal): string {
        return formatDecimalFixed(value, 2, { rounding: Decimal.ROUND_HALF_UP });
    }

    const REFUSALS: Record<string, string> = {
        "no-candles": "settings.automation.grid.backtestRefusedNoCandles",
        "timeframe-unsupported": "settings.automation.grid.backtestRefusedTimeframe",
        "leverage-required": "settings.automation.grid.backtestRefusedLeverage",
        "candles-unavailable": "settings.automation.grid.backtestRefusedUnavailable",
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
        if (key !== undefined) return t(key);
        // BUG-1029 - a reason is a code or a key of the rule core; neither is a sentence.
        // The stored-grid sentence speaks of placing and stopping; a backtest does neither.
        const reason = outcome.reason.startsWith("rules.")
            ? "settings.automation.grid.backtestInvalidValues"
            : gridRefusalKey(outcome.reason);
        return t("settings.automation.grid.backtestRefusedOther", { reason: t(reason) });
    });
    /** Missing history is a state of the data, not a mistake of the trader: no alarm colour. */
    let refusalIsNeutral = $derived(
        outcome !== null && !outcome.ok && (outcome.reason === "no-candles" || outcome.reason === "candles-unavailable"),
    );
    let runLabel = $derived(
        !busy
            ? t("settings.automation.grid.backtestRun")
            : progress !== null && progress > 0
              ? t("settings.automation.grid.backtestLoading", { percent: Math.min(99, Math.floor(progress * 100)) })
              : t("settings.automation.grid.backtestRunning"),
    );
    let report = $derived(outcome?.ok ? outcome.report : null);
    /** FEAT-0904 — show the funding estimate only when it is a cost. Not kept. */
    let fundingCostsOnly = $state(false);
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
        <label class="flex items-center gap-1 text-[var(--text-secondary)]">
            <span>{t("settings.automation.grid.backtestPeriod")}</span>
            <select
                data-testid="grid-backtest-days"
                value={String(days)}
                disabled={busy}
                onchange={(e) => {
                    // Pick the offered period by its text, so no number is parsed.
                    const picked = GRID_BACKTEST_PERIODS_DAYS.find((d) => String(d) === e.currentTarget.value);
                    if (picked !== undefined) ondays(picked);
                }}
                class="rounded border border-[var(--border-color)] bg-[var(--bg-secondary)] px-1 py-1 text-[var(--text-primary)]"
            >
                {#each GRID_BACKTEST_PERIODS_DAYS as d (d)}
                    <option value={String(d)}>{t("settings.automation.grid.backtestPeriodDays", { days: d })}</option>
                {/each}
            </select>
        </label>
        <button
            type="button"
            data-testid="grid-backtest-run"
            disabled={busy || blocked}
            class="rounded border border-[var(--border-color)] bg-[var(--bg-secondary)] px-2 py-1 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-tertiary)] transition-colors"
            onclick={onrun}
        >
            {runLabel}
        </button>
    </div>
    <InfoTip text={t("settings.automation.grid.backtestHint")} />

    {#if refusal !== null}
        <p
            class={refusalIsNeutral ? "text-[var(--text-secondary)]" : "text-[var(--danger-ink)]"}
            role={refusalIsNeutral ? "status" : "alert"}
            data-testid="grid-backtest-refusal"
        >
            {refusal}
        </p>
    {/if}

    {#if outcome?.ok && outcome.partial}
        <p class="text-[var(--text-secondary)]" role="status" data-testid="grid-backtest-partial">
            {t(
                outcome.partial.failed
                    ? "settings.automation.grid.backtestPartialFailed"
                    : "settings.automation.grid.backtestPartial",
                { covered: outcome.partial.coveredDays, asked: outcome.partial.askedDays },
            )}
        </p>
    {/if}
    {#if report !== null}
        <p class="text-[var(--text-primary)]" data-testid="grid-backtest-summary">
            {t("settings.automation.grid.backtestSummary", {
                candles: groupThousands(String(report.replay.candlesRead)),
                available: groupThousands(String(report.replay.candlesAvailable)),
                fills: groupThousands(String(report.replay.fills.length)),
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
        {#if report.funding !== undefined}
            <p class="text-[var(--text-secondary)]" data-testid="grid-backtest-funding">
                {#if report.funding === null}
                    {t("settings.automation.grid.backtestFundingUnknown")}
                {:else if fundingCostsOnly && !report.funding.paid.gt(0)}
                    {t("settings.automation.grid.backtestFundingNoCost", { count: report.funding.settlements, shown: groupThousands(String(report.funding.settlements)) })}
                {:else}
                    {t(
                        report.funding.paid.isNegative()
                            ? "settings.automation.grid.backtestFundingReceived"
                            : "settings.automation.grid.backtestFundingPaid",
                        // Four places: small amounts must not read as zero.
                        { amount: formatDecimalFixed(report.funding.paid.abs(), 4), count: report.funding.settlements, shown: groupThousands(String(report.funding.settlements)) },
                    )}
                {/if}
            </p>
            {#if report.funding !== null}
                <label class="flex items-center gap-2 text-[var(--text-secondary)]">
                    <input type="checkbox" bind:checked={fundingCostsOnly} data-testid="grid-backtest-funding-costs-only" />
                    {t("settings.automation.grid.backtestFundingCostsOnly")}
                </label>
            {/if}
        {/if}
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
            {#if report.replay.stopped?.candleIndex === 0}
                {t("settings.automation.grid.backtestStoppedAtOnce", {
                    level: groupThousands(report.replay.stopped.level.toFixed()),
                    reached: groupThousands(report.replay.stopped.reached.toFixed()),
                })}
            {:else if report.replay.stopped !== null}
                {t("settings.automation.grid.backtestStopped", {
                    index: groupThousands(String(report.replay.stopped.candleIndex)),
                    price: groupThousands(report.replay.stopped.price.toFixed()),
                })}
            {:else}
                {t("settings.automation.grid.backtestNotStopped")}
            {/if}
            {#if report.replay.trailShifts > 0}
                {t("settings.automation.grid.backtestTrail", { shifts: report.replay.trailShifts, shown: groupThousands(String(report.replay.trailShifts)) })}
            {/if}
        </p>

        <div data-testid="grid-backtest-liquidation">
            {#if report.liquidation.gate.verdict === "refused"}
                <p class="text-[var(--danger-ink)]" role="alert">
                    {t("settings.automation.grid.backtestLiquidationRefused")}
                </p>
            {:else if report.liquidation.gate.verdict === "confirm"}
                <p class="text-[var(--warning-ink)]">{t("settings.automation.grid.backtestLiquidationConfirm")}</p>
            {:else}
                <p class="text-[var(--text-secondary)]">{t("settings.automation.grid.backtestLiquidationClear")}</p>
            {/if}
            {#each report.liquidation.reached as reach (reach.direction)}
                <p class="text-[var(--danger-ink)]" role="alert" data-testid="grid-backtest-reached">
                    {t("settings.automation.grid.backtestReached", {
                        direction: t(
                            reach.direction === "long"
                                ? "settings.automation.grid.directionLong"
                                : "settings.automation.grid.directionShort",
                        ),
                        price: groupThousands(reach.price.toSignificantDigits(8).toFixed()),
                        index: groupThousands(String(reach.candleIndex)),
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
