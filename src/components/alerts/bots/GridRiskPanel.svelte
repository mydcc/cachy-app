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
  The grid editor's pre-start budget and risk, read at a glance: a price bar
  (range, price, stops, liquidations) and a row of tiles. The sentences that
  explain each figure live in its tooltip; with tooltips turned off they are
  printed below the tiles instead, because they carry the caveats of a money
  figure (FEAT-0980).
-->
<script lang="ts">
    import { Decimal } from "decimal.js";
    import InfoTip from "../../shared/InfoTip.svelte";
    import { formatDecimalFixed } from "../../../lib/i18n/formatDecimal";
    import { settingsState } from "../../../stores/settings.svelte";
    import type {
        GridDirectionPreview,
        GridLiquidationPreview,
        GridPreviewSuccess,
    } from "../../../lib/calculators/gridEditorPreview";
    import type { SentenceTranslator } from "../../../lib/rules/ruleSentence";
    import type { GridDirection, GridSide } from "../../../lib/rules/types";

    interface Props {
        preview: GridPreviewSuccess;
        side: GridSide;
        /** The last closed candle's close, when known. */
        price: Decimal | null;
        /** Whether the start takes the levels on the losing side at once. */
        openOnStart: boolean;
        /** A relative range is estimated at the current price. */
        relative: boolean;
        /** BUG-0915 — a live grid is never measured against the paper account. */
        live: boolean;
        t: SentenceTranslator;
    }

    let { preview, side, price, openOnStart, relative, live, t }: Props = $props();

    let sharePct = $derived(live ? null : preview.worstCaseSharePct);

    function money(value: Decimal): string {
        return formatDecimalFixed(value, 2, { rounding: Decimal.ROUND_HALF_UP });
    }

    function priceText(value: Decimal): string {
        const shown = value.toSignificantDigits(8);
        return formatDecimalFixed(shown, shown.decimalPlaces());
    }

    type MarkerKind = "price" | "stop" | "liquidation" | "liquidation-danger" | "buffer";
    interface Marker {
        kind: MarkerKind;
        price: Decimal;
        label: string;
    }

    /** A liquidation the trader must not overlook: inside the range or before the stop. */
    function liquidationDanger(liq: GridLiquidationPreview): boolean {
        return liq.insideRange || liq.beforeStopOut === true || liq.aboveMaxLeverage;
    }

    /** Only the buffer line explains itself; the other markers are labelled. */
    function markerTitle(marker: Marker): string | undefined {
        return marker.kind === "buffer"
            ? t("settings.automation.grid.bufferLine", { price: priceText(marker.price) })
            : undefined;
    }

    let directions = $derived<GridDirectionPreview[]>(preview.directions);

    let markers = $derived.by<Marker[]>(() => {
        const list: Marker[] = [];
        if (price !== null) list.push({ kind: "price", price, label: t("settings.automation.grid.barPrice") });
        if (preview.bufferLine !== null) {
            list.push({
                kind: "buffer",
                price: preview.lines[preview.bufferLine],
                label: t("settings.automation.grid.barBuffer"),
            });
        }
        for (const dir of directions) {
            if (dir.stopOutPrice !== null) {
                list.push({ kind: "stop", price: dir.stopOutPrice, label: t("settings.automation.grid.barStop") });
            }
            const liq = dir.liquidation;
            if (liq?.price) {
                list.push({
                    kind: liquidationDanger(liq) ? "liquidation-danger" : "liquidation",
                    price: liq.price,
                    label: t("settings.automation.grid.barLiquidation"),
                });
            }
        }
        return list;
    });

    // Display geometry only (ADR-0021): positions on the bar, never a money value.
    let scale = $derived.by(() => {
        const all = [preview.effectiveLower, preview.effectiveUpper, ...markers.map((m) => m.price)];
        let lo = all[0];
        let hi = all[0];
        for (const v of all) {
            if (v.lt(lo)) lo = v;
            if (v.gt(hi)) hi = v;
        }
        const pad = hi.minus(lo).times("0.04");
        return { lo: lo.minus(pad), span: hi.minus(lo).plus(pad.times(2)) };
    });

    function pos(value: Decimal): number {
        if (scale.span.lte(0)) return 50;
        return value.minus(scale.lo).div(scale.span).times(100).toNumber(); // audit: safe — bar position in %, display only
    }

    let rangeLeft = $derived(pos(preview.effectiveLower));
    let rangeWidth = $derived(pos(preview.effectiveUpper) - rangeLeft);
    let ticks = $derived(preview.lines.map((line) => pos(line)));

    /** How far the liquidation lies beyond the range edge on its losing side, in %. */
    function liquidationDistancePct(liq: GridLiquidationPreview, direction: GridDirection): Decimal | null {
        if (!liq.price) return null;
        const edge = direction === "long" ? preview.effectiveLower : preview.effectiveUpper;
        const beyond = direction === "long" ? edge.minus(liq.price) : liq.price.minus(edge);
        return beyond.div(edge).times(100);
    }

    function liquidationValue(liq: GridLiquidationPreview, direction: GridDirection): string {
        if (!liq.price) return t("settings.automation.grid.tileNoLiquidation");
        if (liq.insideRange) return t("settings.automation.grid.tileInsideRange");
        const pct = liquidationDistancePct(liq, direction);
        return pct === null
            ? priceText(liq.price)
            : t("settings.automation.grid.tileBeyondRange", { pct: formatDecimalFixed(pct, 1, { rounding: Decimal.ROUND_DOWN }) });
    }

    function liquidationTip(liq: GridLiquidationPreview): string {
        const base = liq.price
            ? t(live ? "settings.automation.grid.liquidationEstimateLive" : "settings.automation.grid.liquidationEstimate", {
                  leverage: liq.leverage.toFixed(),
                  price: priceText(liq.price),
                  filled: liq.filledLevels,
                  total: liq.totalLevels,
              })
            : t("settings.automation.grid.liquidationNone", { leverage: liq.leverage.toFixed() });
        return liq.maintenanceKnown ? base : `${base} ${t("settings.automation.grid.liquidationMaintenanceUnknown")}`;
    }

    function worstCaseTip(dir: GridDirectionPreview): string {
        const long = dir.direction === "long";
        if (dir.levels === 0) {
            return t(long ? "settings.automation.grid.worstCaseNoLevelsLong" : "settings.automation.grid.worstCaseNoLevelsShort");
        }
        if (dir.worstCase && dir.stopOutPrice) {
            return t(long ? "settings.automation.grid.worstCaseLong" : "settings.automation.grid.worstCaseShort", {
                count: dir.levels,
                stopPrice: formatDecimalFixed(dir.stopOutPrice, dir.stopOutPrice.decimalPlaces()),
                loss: money(dir.worstCase.loss),
            });
        }
        return t(long ? "settings.automation.grid.worstCaseNoStopLong" : "settings.automation.grid.worstCaseNoStopShort");
    }

    let maxLossTip = $derived.by(() => {
        let text: string;
        if (preview.worstCase && preview.stopOutPrice) {
            text =
                sharePct !== null
                    ? t("settings.automation.grid.worstCaseWithShare", {
                          stopPrice: formatDecimalFixed(preview.stopOutPrice, preview.stopOutPrice.decimalPlaces()),
                          loss: money(preview.worstCase.loss),
                          share: money(sharePct),
                      })
                    : t("settings.automation.grid.worstCaseNoShare", {
                          stopPrice: formatDecimalFixed(preview.stopOutPrice, preview.stopOutPrice.decimalPlaces()),
                          loss: money(preview.worstCase.loss),
                      });
        } else {
            text = t("settings.automation.grid.worstCaseNonPrice");
        }
        return relative ? `${text} ${t("settings.automation.grid.worstCaseEstimate")}` : text;
    });

    let budgetTip = $derived(
        t("settings.automation.grid.estimatedBudget", {
            reserve: money(preview.exposure.reserveWithFees),
            notional: money(preview.exposure.notional),
            openFees: money(preview.exposure.openFees),
            roundTripFees: money(preview.exposure.roundTripFees),
        }),
    );

    let feesTip = $derived(
        t("settings.automation.grid.tileFeesTip", {
            roundTripFees: money(preview.exposure.roundTripFees),
            openFees: money(preview.exposure.openFees),
        }),
    );

    let entry = $derived(openOnStart && side !== "neutral" ? preview.immediateEntry : undefined);
    let entryTip = $derived.by(() => {
        if (entry === undefined) return "";
        if (entry === null) return t("settings.automation.grid.immediateEntryUnpriced");
        if (entry.levels === 0) return t("settings.automation.grid.immediateEntryNone");
        return `${t("settings.automation.grid.immediateEntry", {
            count: entry.levels,
            notional: money(entry.notional),
            fee: money(entry.fee),
        })} ${t("settings.automation.grid.immediateEntryEstimate")}`;
    });

    let liquidations = $derived(
        directions.filter((d): d is GridDirectionPreview & { liquidation: GridLiquidationPreview } => d.liquidation !== null),
    );
</script>

<div class="risk-panel" data-testid="grid-risk-panel">
    <div class="risk-head">
        <span class="risk-title">{t("settings.automation.grid.prestartTitle")}</span>
    </div>

    <!-- The price bar: the range as a band with its lines, everything else as a marker. -->
    <div class="price-bar" role="img" aria-label={markers.map((m) => `${m.label} ${priceText(m.price)}`).join(", ")}>
        <div class="range-band" style:left={`${rangeLeft}%`} style:width={`${rangeWidth}%`}></div>
        {#each ticks as tick, i (i)}
            <div class="range-tick" style:left={`${tick}%`}></div>
        {/each}
        {#each markers as marker, i (i)}
            <div class={`marker marker-${marker.kind}`} style:left={`${pos(marker.price)}%`}></div>
        {/each}
    </div>
    <div class="bar-legend">
        <span class="legend-item"><i class="dot dot-range"></i>{priceText(preview.effectiveLower)} – {priceText(preview.effectiveUpper)}</span>
        {#each markers as marker, i (i)}
            <span
                class="legend-item"
                data-testid={marker.kind === "buffer" ? "grid-buffer-line" : undefined}
                title={markerTitle(marker)}
            >
                <i class={`dot dot-${marker.kind}`}></i>{marker.label} {priceText(marker.price)}
            </span>
        {/each}
    </div>

    <div class="tiles">
        <div class="tile" data-testid="grid-estimated-budget">
            <span class="tile-label">{t("settings.automation.grid.tileBudget")} <InfoTip text={budgetTip} /></span>
            <span class="tile-value">{money(preview.exposure.reserveWithFees)}</span>
            <span class="tile-unit">USDT</span>
        </div>

        <div class="tile" data-testid="grid-worst-case">
            <span class="tile-label">{t("settings.automation.grid.tileMaxLoss")} <InfoTip text={maxLossTip} /></span>
            {#if side === "neutral"}
                {#each directions as dir (dir.direction)}
                    <span class="tile-row" data-testid={`grid-worst-case-${dir.direction}`} aria-label={worstCaseTip(dir)}>
                        <span class="tile-side">{t(dir.direction === "long" ? "settings.automation.grid.tileSideLong" : "settings.automation.grid.tileSideShort")}</span>
                        {dir.worstCase ? money(dir.worstCase.loss) : "—"}
                    </span>
                {/each}
            {:else}
                <span class="tile-value">{preview.worstCase ? money(preview.worstCase.loss) : "—"}</span>
                <span class="tile-unit">
                    {#if sharePct !== null}
                        {t("settings.automation.grid.tileAccountShare", { share: money(sharePct) })}
                    {:else}
                        USDT
                    {/if}
                </span>
            {/if}
        </div>

        {#if liquidations.length > 0}
            <div
                class="tile"
                class:tile-danger={liquidations.some((d) => liquidationDanger(d.liquidation))}
                data-testid="grid-liquidation"
            >
                <span class="tile-label">
                    {t("settings.automation.grid.tileLiquidation")}
                    <InfoTip text={liquidations.map((d) => liquidationTip(d.liquidation)).join(" ")} />
                </span>
                {#each liquidations as dir (dir.direction)}
                    <span class="tile-row" aria-label={liquidationTip(dir.liquidation)}>
                        {#if side === "neutral"}
                            <span class="tile-side">{t(dir.direction === "long" ? "settings.automation.grid.tileSideLong" : "settings.automation.grid.tileSideShort")}</span>
                        {/if}
                        {liquidationValue(dir.liquidation, dir.direction)}
                    </span>
                {/each}
                <span class="tile-unit">{t("settings.automation.grid.tileAtLeverage", { leverage: liquidations[0].liquidation.leverage.toFixed() })}</span>
            </div>
        {/if}

        <div class="tile" data-testid="grid-fees">
            <span class="tile-label">{t("settings.automation.grid.tileFees")} <InfoTip text={feesTip} /></span>
            <span class="tile-value">{money(preview.exposure.roundTripFees)}</span>
            <span class="tile-unit">{t("settings.automation.grid.tilePerCycle")}</span>
        </div>

        {#if entry !== undefined}
            <div class="tile" data-testid="grid-immediate-entry" aria-label={entryTip}>
                <span class="tile-label">{t("settings.automation.grid.tileStart")} <InfoTip text={entryTip} /></span>
                {#if entry === null}
                    <span class="tile-value">—</span>
                {:else}
                    <span class="tile-value">{money(entry.notional)}</span>
                    <span class="tile-unit">{t("settings.automation.grid.tileStartDetail", { count: entry.levels, fee: money(entry.fee) })}</span>
                {/if}
            </div>
        {/if}
    </div>

    {#if !settingsState.showTooltips}
        <ul class="risk-notes" data-testid="grid-risk-notes">
            <li>{budgetTip}</li>
            <li>{maxLossTip}</li>
            {#if side === "neutral"}
                {#each directions as dir (dir.direction)}
                    <li>{worstCaseTip(dir)}</li>
                {/each}
            {/if}
            {#each liquidations as dir (dir.direction)}
                <li>{liquidationTip(dir.liquidation)}</li>
            {/each}
            <li>{feesTip}</li>
            {#if entry !== undefined}
                <li>{entryTip}</li>
            {/if}
        </ul>
    {/if}
</div>

<style>
    .risk-panel {
        display: flex;
        flex-direction: column;
        gap: var(--space-2);
    }

    .risk-title {
        font-weight: 600;
        color: var(--text-primary);
    }

    .price-bar {
        position: relative;
        height: 18px;
        border-radius: var(--radius-sm);
        background: var(--bg-tertiary);
    }

    .range-band {
        position: absolute;
        top: 4px;
        bottom: 4px;
        border-radius: 2px;
        background: color-mix(in srgb, var(--accent-color) 25%, transparent);
    }

    .range-tick {
        position: absolute;
        top: 4px;
        bottom: 4px;
        width: 1px;
        background: var(--accent-color);
        opacity: 0.6;
    }

    .marker {
        position: absolute;
        top: 0;
        bottom: 0;
        width: 3px;
        margin-left: -1px;
        border-radius: 1px;
    }

    .marker-price,
    .dot-price {
        background: var(--text-primary);
    }

    .marker-stop,
    .dot-stop {
        background: var(--warning-color);
    }

    .marker-liquidation,
    .dot-liquidation {
        background: var(--text-secondary);
    }

    .marker-liquidation-danger,
    .dot-liquidation-danger {
        background: var(--danger-color);
    }

    .marker-buffer,
    .dot-buffer {
        background: var(--accent-color);
    }

    .dot-range {
        background: color-mix(in srgb, var(--accent-color) 45%, transparent);
    }

    .bar-legend {
        display: flex;
        flex-wrap: wrap;
        gap: var(--space-1) var(--space-3);
        color: var(--text-secondary);
    }

    .legend-item {
        display: inline-flex;
        align-items: center;
        gap: var(--space-1);
        font-variant-numeric: tabular-nums;
    }

    .dot {
        display: inline-block;
        width: var(--dot-size);
        height: var(--dot-size);
        border-radius: 50%;
    }

    .tiles {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(96px, 1fr));
        gap: var(--space-2);
    }

    .tile {
        display: flex;
        flex-direction: column;
        gap: 2px;
        min-width: 0;
        padding: var(--space-2);
        border: 1px solid var(--border-color);
        border-radius: var(--radius-sm);
        background: var(--bg-secondary);
    }

    .tile-danger {
        border-color: var(--danger-ink);
    }

    .tile-danger .tile-row {
        color: var(--danger-ink);
    }

    .tile-label {
        display: inline-flex;
        align-items: center;
        gap: var(--space-1);
        color: var(--text-secondary);
    }

    .tile-value,
    .tile-row {
        font-size: 0.95rem;
        font-weight: 600;
        color: var(--text-primary);
        font-variant-numeric: tabular-nums;
    }

    .tile-row {
        display: flex;
        gap: 6px;
        align-items: baseline;
        font-size: 0.85rem;
    }

    .tile-side {
        font-size: var(--type-2xs);
        font-weight: 500;
        color: var(--text-secondary);
    }

    .tile-unit {
        color: var(--text-secondary);
        font-size: var(--type-2xs);
    }

    .risk-notes {
        display: flex;
        flex-direction: column;
        gap: var(--space-1);
        margin: 0;
        padding-inline-start: var(--space-4);
        color: var(--text-secondary);
        font-size: var(--text-xs);
        line-height: 1.5;
        list-style: disc;
    }
</style>
