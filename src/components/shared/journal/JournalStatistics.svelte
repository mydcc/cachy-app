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
    import { Decimal } from "decimal.js";
    import { _, locale } from "../../../locales/i18n";
    import { formatDecimalFixed } from "../../../lib/i18n/formatDecimal";
    import { intlTagFor } from "../../../lib/i18n/intlTag";

    interface PerformanceData {
        totalPnl?: number | null;
        winRate?: number | null;
        profitFactor?: number | null;
        totalTrades?: number | null;
        maxDrawdown?: number | null;
    }

    interface QualityData {
        avgR?: number | null;
    }

    interface Props {
        performanceData: PerformanceData;
        qualityData: QualityData;
        isPro?: boolean;
        minimal?: boolean;
        currency?: string;
    }

    let {
        performanceData,
        qualityData,
        isPro = false,
        minimal = false,
        currency = "USDT",
    }: Props = $props();

    // FEAT-0998 — the figures arrive as finite numbers (checked below) and are
    // written in the app's language. `Decimal(number)` takes the number's
    // shortest decimal string and formatDecimalFixed rounds half-up, so at an
    // exact .xx5 tie the last digit can differ by one from Number#toFixed
    // (which rounds the binary float). Deliberate: half-up is the app-wide
    // display convention; the tie is pinned by a test.
    let intlTag = $derived(intlTagFor($locale));
    function fixed(value: number, places: number, signed = false): string {
        return formatDecimalFixed(new Decimal(value), places, intlTag, { signed });
    }

    // Sign of a figure after rounding to the places it is shown with, so a
    // figure that rounds to zero shows neither a sign nor a minused drawdown.
    function roundedSign(value: number, places: number): number {
        const rounded = new Decimal(value).toDecimalPlaces(places);
        return rounded.isZero() ? 0 : rounded.isNegative() ? -1 : 1;
    }

    function drawdownText(value: number, places: number): string {
        const sign = roundedSign(value, places) > 0 ? "-" : "";
        return `${sign}${fixed(value, places)} ${currency}`;
    }

    let hasTrades = $derived((performanceData?.totalTrades ?? 0) > 0);
    let pnlVal = $derived(
        hasTrades && performanceData?.totalPnl != null && Number.isFinite(performanceData.totalPnl)
            ? performanceData.totalPnl
            : null,
    );
    let winRateVal = $derived(
        hasTrades && performanceData?.winRate != null && Number.isFinite(performanceData.winRate)
            ? performanceData.winRate
            : null,
    );
    let pfVal = $derived(
        hasTrades && performanceData?.profitFactor != null && Number.isFinite(performanceData.profitFactor)
            ? performanceData.profitFactor
            : null,
    );
    let avgRVal = $derived(
        hasTrades && qualityData?.avgR != null && Number.isFinite(qualityData.avgR)
            ? qualityData.avgR
            : null,
    );
    let maxDdVal = $derived(
        hasTrades && performanceData?.maxDrawdown != null && Number.isFinite(performanceData.maxDrawdown)
            ? performanceData.maxDrawdown
            : null,
    );
    let pnlSign0 = $derived(pnlVal === null ? 0 : roundedSign(pnlVal, 0));
    let pnlSign2 = $derived(pnlVal === null ? 0 : roundedSign(pnlVal, 2));
</script>

{#if isPro}
    <div class="journal-statistics" class:minimal>
        {#if minimal}
            <div class="stats-minimal">
                <!-- Total P/L -->
                <div class="stat-mini">
                    <span class="mini-label">{$_("journal.stats.totalPnL")}</span>
                    <span
                        class="mini-value"
                        class:positive={pnlSign0 > 0}
                        class:negative={pnlSign0 < 0}
                    >
                        {pnlVal === null
                            ? "—"
                            : `${fixed(pnlVal, 0, true)} ${currency}`}
                    </span>
                </div>

                <!-- Win Rate -->
                <div class="stat-mini">
                    <span class="mini-label">{$_("journal.stats.winRate")}</span>
                    <span class="mini-value">
                        {winRateVal === null ? "—" : `${fixed(winRateVal, 0)}%`}
                    </span>
                </div>

                <!-- Profit Factor -->
                <div class="stat-mini">
                    <span class="mini-label">{$_("journal.stats.profitFactor")}</span>
                    <span class="mini-value">
                        {pfVal === null ? "—" : fixed(pfVal, 1)}
                    </span>
                </div>

                <!-- Total Trades -->
                <div class="stat-mini">
                    <span class="mini-label">{$_("journal.stats.totalTrades")}</span>
                    <span class="mini-value">
                        {performanceData?.totalTrades ?? 0}
                    </span>
                </div>

                <!-- Avg R -->
                <div class="stat-mini">
                    <span class="mini-label">{$_("journal.stats.avgRR")}</span>
                    <span class="mini-value">
                        {avgRVal === null ? "—" : `${fixed(avgRVal, 1)}R`}
                    </span>
                </div>

                <!-- Max DD -->
                <div class="stat-mini">
                    <span class="mini-label">{$_("journal.stats.maxDrawdown")}</span>
                    <span
                        class="mini-value"
                        class:negative={maxDdVal !== null && maxDdVal > 0 && roundedSign(maxDdVal, 0) > 0}
                    >
                        {maxDdVal === null || maxDdVal <= 0 ? "—" : drawdownText(maxDdVal, 0)}
                    </span>
                </div>
            </div>
        {:else}
            <div class="stats-grid">
                <!-- Total P/L -->
                <div class="stat-card">
                    <div class="stat-label">{$_("journal.stats.totalPnL")}</div>
                    <div
                        class="stat-value"
                        class:positive={pnlSign2 > 0}
                        class:negative={pnlSign2 < 0}
                    >
                        {pnlVal === null
                            ? "—"
                            : `${fixed(pnlVal, 2, true)} ${currency}`}
                    </div>
                </div>

                <!-- Win Rate -->
                <div class="stat-card">
                    <div class="stat-label">{$_("journal.stats.winRate")}</div>
                    <div
                        class="stat-value"
                        class:positive={winRateVal !== null && winRateVal >= 50}
                        class:neutral={winRateVal === null || winRateVal < 50}
                    >
                        {winRateVal === null ? "—" : `${fixed(winRateVal, 1)}%`}
                    </div>
                </div>

                <!-- Profit Factor -->
                <div class="stat-card">
                    <div class="stat-label">{$_("journal.stats.profitFactor")}</div>
                    <div
                        class="stat-value"
                        class:positive={pfVal !== null && pfVal >= 1.5}
                        class:neutral={pfVal === null || pfVal < 1.5}
                    >
                        {pfVal === null ? "—" : fixed(pfVal, 2)}
                    </div>
                </div>

                <!-- Total Trades -->
                <div class="stat-card">
                    <div class="stat-label">{$_("journal.stats.totalTrades")}</div>
                    <div class="stat-value neutral">
                        {performanceData?.totalTrades ?? 0}
                    </div>
                </div>

                <!-- Avg R/R -->
                <div class="stat-card">
                    <div class="stat-label">{$_("journal.stats.avgRR")}</div>
                    <div
                        class="stat-value"
                        class:positive={avgRVal !== null && avgRVal >= 1}
                        class:neutral={avgRVal === null || avgRVal < 1}
                    >
                        {avgRVal === null ? "—" : `${fixed(avgRVal, 2)}R`}
                    </div>
                </div>

                <!-- Max Drawdown -->
                <div class="stat-card">
                    <div class="stat-label">{$_("journal.stats.maxDrawdown")}</div>
                    <div
                        class="stat-value"
                        class:negative={maxDdVal !== null && maxDdVal > 0 && roundedSign(maxDdVal, 2) > 0}
                    >
                        {maxDdVal === null || maxDdVal <= 0 ? "—" : drawdownText(maxDdVal, 2)}
                    </div>
                </div>
            </div>
        {/if}
    </div>
{/if}

<style>
    .journal-statistics {
        background: var(--bg-tertiary);
        border-radius: var(--border-radius);
        padding: var(--space-6);
        margin-bottom: var(--space-6);
        box-shadow: var(--shadow-sm);
    }

    .journal-statistics.minimal {
        background: transparent;
        padding: 0;
        margin: 0;
        box-shadow: none;
        width: 100%;
    }

    .stats-minimal {
        display: flex;
        justify-content: flex-end;
        align-items: center;
        width: 100%;
        gap: 1.25rem;
    }

    .stat-mini {
        display: flex;
        flex-direction: column;
        align-items: flex-end;
        min-width: 60px;
    }

    .mini-label {
        font-size: 0.55rem;
        text-transform: uppercase;
        color: var(--text-secondary);
        font-weight: 800;
        white-space: nowrap;
        letter-spacing: 0.05em;
    }

    .mini-value {
        font-size: 0.95rem;
        font-weight: 900;
        font-variant-numeric: tabular-nums;
        line-height: 1;
        color: var(--text-primary);
    }

    .stats-grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
        gap: 1rem;
    }

    @media (max-width: 768px) {
        .stats-grid {
            grid-template-columns: repeat(2, 1fr);
        }
    }

    .stat-card {
        background: var(--bg-secondary);
        border: 1px solid var(--border-color);
        border-radius: var(--border-radius);
        padding: var(--space-4);
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
        transition:
            transform 0.2s ease,
            box-shadow 0.2s ease;
    }

    .stat-card:hover {
        transform: translateY(-2px);
        box-shadow: var(--shadow-md);
    }

    .stat-label {
        font-size: var(--text-xs);
        text-transform: uppercase;
        letter-spacing: 0.05em;
        color: var(--text-secondary);
        font-weight: var(--font-semibold);
    }

    .stat-value {
        font-size: var(--text-2xl);
        font-weight: var(--font-bold);
        font-variant-numeric: tabular-nums;
    }

    .stat-value.positive,
    .mini-value.positive {
        color: var(--success-ink);
    }

    .stat-value.negative,
    .mini-value.negative {
        color: var(--danger-ink);
    }

    .stat-value.neutral {
        color: var(--text-primary);
    }

    /* The header (minimal) variant packs six figures into the window bar.
       On mobile the window is edge-to-edge and the figures collide with the
       window controls, so drop them -- the overview tab still shows them. */
    @media (max-width: 768px) {
        .stats-minimal {
            display: none;
        }
    }
</style>
