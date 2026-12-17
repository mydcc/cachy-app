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
  A price condition as one leaf of a combination (FEAT-0813). Writes the same
  reading the Price tab writes, through the same `buildPriceCondition`, so a
  price leaf built here and one built there are one document.

  The price field and series are the leaf's own (FEAT-0843): a rule may watch
  the high of one candle series and the close of another, so the choice sits
  on the condition rather than in a panel-wide default. A leaf read from a
  rule over the mark price keeps reading the mark price.
-->

<script lang="ts">
    import { _ } from "../../../../locales/i18n";
    import type { ComboLeafPatch, PriceLeaf } from "../../../../lib/alerts/comboConditionForm";
    import type { PriceConditionKind } from "../../../../lib/alerts/priceFormLeaf";
    import type { PriceField, PriceSource } from "../../../../lib/rules/types";
    import type { TranslationKey } from "../../../../locales/schema";
    import { generateId } from "../../../../utils/utils";
    import LastPriceHint from "../../inspector/LastPriceHint.svelte";
    import Segmented from "../../inspector/Segmented.svelte";

    let {
        leaf,
        onpatch,
        symbol,
    }: {
        leaf: PriceLeaf;
        onpatch: (patch: ComboLeafPatch) => void;
        /** The rule's market, for the last-price hint; none, no hint. */
        symbol?: string;
    } = $props();

    const FIELDS: readonly PriceField[] = ["close", "open", "high", "low", "hl2", "hlc3"];
    const SERIES: readonly PriceSource[] = ["last", "mark"];
    const SERIES_KEYS: Record<PriceSource, TranslationKey> = {
        last: "dashboard.alerts.price.seriesLast",
        mark: "dashboard.alerts.price.seriesMark",
    };
    const hintId = `price-leaf-hint-${generateId()}`;
    let hintShown = $state(false);

    const KINDS: readonly PriceConditionKind[] = ["rises_above", "falls_below", "rise_reaches", "fall_reaches"];
    const KIND_KEYS: Record<PriceConditionKind, TranslationKey> = {
        rises_above: "dashboard.alerts.price.risesAbove",
        falls_below: "dashboard.alerts.price.fallsBelow",
        rise_reaches: "dashboard.alerts.price.riseReaches",
        fall_reaches: "dashboard.alerts.price.fallReaches",
    };

    let isPercent = $derived(
        leaf.reading.form.kind === "rise_reaches" || leaf.reading.form.kind === "fall_reaches",
    );

    function setForm(next: Partial<PriceLeaf["reading"]["form"]>): void {
        // Another kind brings its own lookback; an old mark does not carry over.
        if (next.kind !== undefined) lookbackInvalid = false;
        onpatch({ reading: { ...leaf.reading, form: { ...leaf.reading.form, ...next } } });
    }

    function setReading(next: { field?: PriceField; source?: PriceSource }): void {
        onpatch({ reading: { ...leaf.reading, ...next } });
    }

    /* FEAT-0981 — a lookback is a whole number of candles; anything else
       stays out of the draft and marks the input instead of becoming 0 or NaN. */
    let lookbackInvalid = $state(false);

    function setLookback(raw: string): void {
        lookbackInvalid = !/^[1-9]\d*$/.test(raw.trim()) || !Number.isSafeInteger(Number(raw));
        if (lookbackInvalid) return;
        setForm({ lookback: Number(raw) });  // audit: safe — candle count, not a price
    }
</script>

<label class="field">
    <span>{$_("dashboard.alerts.price.conditionType")}</span>
    <select
        value={leaf.reading.form.kind}
        onchange={(e) => setForm({ kind: e.currentTarget.value as PriceConditionKind })}
    >
        {#each KINDS as kind (kind)}
            <option value={kind}>{$_(KIND_KEYS[kind])}</option>
        {/each}
    </select>
</label>

<div class="field narrow">
    <label class="field">
        <span>
            {isPercent ? $_("dashboard.alerts.price.percentLabel") : $_("dashboard.alerts.price.priceLabel")}
        </span>
        <!-- Text, not number: the threshold stays the string the trader typed
             until buildPriceCondition parses it with decimal.js. -->
        <input
            type="text"
            inputmode="decimal"
            value={leaf.reading.form.threshold}
            oninput={(e) => setForm({ threshold: e.currentTarget.value })}
            aria-describedby={!isPercent && symbol && hintShown ? hintId : undefined}
        />
    </label>
    <!-- Outside the label, or the hint becomes part of the input's name. -->
    {#if !isPercent && symbol}
        <LastPriceHint {symbol} threshold={leaf.reading.form.threshold} id={hintId} onshown={(shown) => (hintShown = shown)} />
    {/if}
</div>

<label class="field narrow">
    <span>{$_("dashboard.alerts.combo.priceFieldLabel")}</span>
    <select
        value={leaf.reading.field}
        onchange={(e) => setReading({ field: e.currentTarget.value as PriceField })}
    >
        {#each FIELDS as field (field)}
            <option value={field}>{$_(`dashboard.alerts.combo.priceField.${field}` as TranslationKey)}</option>
        {/each}
    </select>
</label>

<div class="field narrow">
    <span>{$_("dashboard.alerts.price.seriesLabel")}</span>
    <Segmented
        label={$_("dashboard.alerts.price.seriesLabel")}
        options={SERIES.map((series) => ({ value: series, label: $_(SERIES_KEYS[series]) }))}
        value={leaf.reading.source}
        onchange={(source) => setReading({ source })}
    />
</div>

{#if isPercent}
    <label class="field narrow">
        <span>{$_("dashboard.alerts.price.lookbackLabel")}</span>
        <input
            type="number"
            min="1"
            step="1"
            value={leaf.reading.form.lookback}
            aria-invalid={lookbackInvalid ? "true" : undefined}
            onchange={(e) => setLookback(e.currentTarget.value)}
        />
    </label>
{/if}

<style>
    .field {
        display: flex;
        flex-direction: column;
        gap: var(--space-1);
    }
    .field span {
        color: var(--text-secondary);
        font-size: 0.8rem;
    }
    .field input[aria-invalid="true"] {
        border-color: var(--danger-ink);
    }
</style>
