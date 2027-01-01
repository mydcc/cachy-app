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
  FEAT-0328 — set the leverage for one symbol.

  Collect, then confirm. Nothing in here sends: the slider, the steppers and
  the field all move a local draft, and only `onconfirm` hands a value to the
  caller. A stray drag can therefore never reach the exchange, which is the
  whole reason the control is shaped this way.

  The banner states a verified fact, not a reassurance: Bitunix documents no
  precondition on `change_leverage` (docs/bitunix-api/02_account.md), so
  leverage really is adjustable with an open position and resting orders —
  unlike margin mode and position mode next door.

  What this deliberately does NOT show is a maximum position size field.
  Deriving one would mean multiplying available balance by leverage, which
  ignores the venue's tiered position limits — at high leverage the real cap
  is far below that product. A maximum the exchange would refuse is misleading
  on a money screen. The liquidation projection below is shown instead:
  it is the consequence that actually decides whether a leverage is sane, and
  it is calibrated against the venue's own reported numbers rather than a
  guessed maintenance-margin rate.
-->

<script lang="ts">
  import { untrack } from "svelte";
  import { Decimal } from "decimal.js";
  import { _ } from "../../locales/i18n";
  import { formatDecimalDynamic } from "../../lib/i18n/formatDecimal";
  import { projectLiquidation } from "../../lib/calculators/liquidation";
  import { normalizeMarginMode } from "../../utils/marginMode";
  import ModalFrame from "./ModalFrame.svelte";
  import ActiveAccountChip from "./ActiveAccountChip.svelte";

  interface Props {
    /** The value to seed the draft with — the exchange's, or the local one. */
    current: string;
    minLeverage: number;
    maxLeverage: number;
    /** True while there is no broker value to change; nothing travels then. */
    localOnly: boolean;
    /** Disables confirm while a request is in flight. */
    busy: boolean;
    /**
     * Every open position on this symbol — one entry per hedge side. The
     * modal projects one liquidation row per isolated side instead of
     * describing only the first match (BUG-0553). These are the store's own
     * `Decimal`s (`stores/account.svelte.ts`), not strings — the prices never
     * travel through a string here, so nothing can round on the way in.
     */
    positions?: Array<{
      entryPrice: Decimal;
      liquidationPrice: Decimal;
      leverage: Decimal;
      /** Read from the position — never inferred from prices (BUG-0504). */
      side: "long" | "short";
      /** Per-position mode; a known cross refuses its own row (BUG-0504). */
      marginMode?: string;
    }>;
    /** Margin mode: ISOLATION (show projection) or CROSS (show warning). */
    marginMode?: string;
    onclose: () => void;
    onconfirm: (leverage: Decimal) => void;
  }

  let {
    current,
    minLeverage,
    maxLeverage,
    localOnly,
    busy,
    positions,
    marginMode,
    onclose,
    onconfirm,
  }: Props = $props();

  /*
   * Seeded once, from the prop. Nothing writes it afterwards but the user —
   * a WebSocket push that moves the exchange's leverage mid-edit must not
   * overwrite what is being typed.
   */
  let draft = $state(untrack(() => current));

  const parsed = $derived.by(() => {
    const raw = draft.trim();
    if (raw === "") return null;
    try {
      const d = new Decimal(raw);
      return d.isFinite() && d.isInteger() && d.gt(0) ? d : null;
    } catch {
      return null;
    }
  });

  const inRange = $derived(
    parsed !== null && parsed.gte(minLeverage) && parsed.lte(maxLeverage),
  );

  const reason = $derived.by(() => {
    if (parsed === null) return $_("exchange.accountSettings.leverageNeedsValue");
    if (!inRange)
      return $_("exchange.accountSettings.leverageRange", {
        values: { min: minLeverage, max: maxLeverage },
      });
    return "";
  });

  /** Slider position, clamped so an unparseable draft does not throw it. */
  const sliderValue = $derived(
    parsed !== null && inRange ? parsed.toNumber() : minLeverage,
  );

  /** Five evenly spaced marks, ends included — the scale, not a decoration. */
  const ticks = $derived.by(() => {
    const span = maxLeverage - minLeverage;
    if (span <= 0) return [minLeverage];
    return [0, 0.25, 0.5, 0.75, 1].map((f) => Math.round(minLeverage + span * f));
  });

  /*
   * One projection per same-symbol position (BUG-0553): in a hedge account
   * the long and the short liquidate at different prices, and showing only
   * the first match would describe the wrong side. A side whose projection
   * refuses (known cross margin, missing inputs) contributes no row rather
   * than a confident wrong number.
   */
  const projections = $derived.by(() => {
    const next = parsed;
    if (next === null || !inRange) return [];
    return (positions ?? []).map((p) => ({
      side: p.side,
      projection: projectLiquidation(
        p.entryPrice,
        p.liquidationPrice,
        p.leverage,
        next,
        p.side,
        p.marginMode ?? marginMode,
      ),
    }));
  });

  /** Isolated sides with a computable projection — one row each. */
  const isolatedProjections = $derived(
    projections.filter(
      (
        row,
      ): row is {
        side: "long" | "short";
        projection: { from: Decimal; to: Decimal; tighter: boolean };
      } =>
        row.projection !== null &&
        (marginMode === undefined ||
          marginMode.toLowerCase().startsWith("isolat")),
    ),
  );

  /** Explicitly cross-margin: no projection exists, so the row says why. */
  const crossMarginNoProjection = $derived(
    isolatedProjections.length === 0 &&
      (positions ?? []).length > 0 &&
      marginMode !== undefined &&
      normalizeMarginMode(marginMode) === "cross",
  );

  function nudge(by: number) {
    const base = parsed ?? new Decimal(minLeverage);
    const next = base.plus(by);
    if (next.lt(minLeverage) || next.gt(maxLeverage)) return;
    draft = next.toString();
  }

  function onSlide(e: Event) {
    draft = (e.currentTarget as HTMLInputElement).value;
  }

  function confirm() {
    if (parsed === null || !inRange || busy) return;
    onconfirm(parsed);
  }
</script>

<ModalFrame
  title={$_("exchange.accountSettings.leverageEdit")}
  {onclose}
  isOpen={true}
  width={440}
  height={400}
  compact
>
  {#snippet headerExtra()}
    <ActiveAccountChip />
  {/snippet}

  <div class="flex flex-col gap-3 p-4 min-w-[var(--dialog-min-width)]">
    <!-- A verified fact, not reassurance — see the header comment. -->
    <p class="note-info" data-track-id="note-leverage-anytime">
      {$_("exchange.accountSettings.leverageAnytime")}
    </p>

    <div class="stepper">
      <button
        type="button"
        class="stepper-btn"
        data-track-id="btn-leverage-minus"
        aria-label={$_("exchange.accountSettings.leverageDecrease")}
        onclick={() => nudge(-1)}>−</button
      >
      <input
        id="leverage-popover-input"
        type="text"
        inputmode="numeric"
        class="stepper-value"
        aria-label={$_("exchange.accountSettings.leverageEdit")}
        data-track-id="input-leverage-popover"
        bind:value={draft}
      />
      <button
        type="button"
        class="stepper-btn"
        data-track-id="btn-leverage-plus"
        aria-label={$_("exchange.accountSettings.leverageIncrease")}
        onclick={() => nudge(1)}>+</button
      >
    </div>

    <div class="flex flex-col gap-1">
      <input
        type="range"
        min={minLeverage}
        max={maxLeverage}
        step="1"
        value={sliderValue}
        oninput={onSlide}
        data-track-id="slider-leverage"
        aria-label={$_("exchange.accountSettings.leverageEdit")}
        class="w-full accent-[var(--accent-color)] cursor-pointer"
      />
      <div class="flex justify-between text-10px text-[var(--text-tertiary)]">
        {#each ticks as tick}
          <span>{tick}x</span>
        {/each}
      </div>
    </div>

    {#if isolatedProjections.length > 0}
      <!--
        The consequence, live, while the slider moves. Labelled an estimate
        because that is what it is. One row per isolated side — in a hedge
        account the sides liquidate at different prices (BUG-0553). Only
        shown for Isolated-Margin, where the model (single position's
        entry/liq/leverage triple) is exact.
      -->
      <div class="flex flex-col gap-0.5" data-track-id="leverage-liquidation">
        {#each isolatedProjections as row}
          <div class="flex justify-between text-xs">
            <span class="text-[var(--text-secondary)]"
              >{row.side === "long"
                ? $_("journal.labels.long")
                : $_("journal.labels.short")}
              · {$_("exchange.accountSettings.liquidationEstimate")}</span
            >
            <span class="font-mono">
              <span class="text-[var(--text-tertiary)]"
                >{formatDecimalDynamic(row.projection.from, 4)}</span
              >
              <span class="text-[var(--text-tertiary)]">→</span>
              <span
                class={row.projection.tighter
                  ? "text-[var(--warning-ink)]"
                  : "text-[var(--text-primary)]"}
                >{formatDecimalDynamic(row.projection.to, 4)}</span
              >
            </span>
          </div>
        {/each}
        <p class="text-10px text-[var(--text-tertiary)]">
          {$_("exchange.accountSettings.liquidationEstimateNote")}
        </p>
      </div>
    {:else if crossMarginNoProjection}
      <!--
        BUG-0504: cross-margin liquidation depends on total account equity,
        not on this position's leverage — showing the isolated projection
        here would be a confident wrong number. The row states the reason
        instead of going silently empty.
      -->
      <div class="flex flex-col gap-0.5" data-track-id="leverage-liquidation-cross">
        <p class="text-10px text-[var(--text-tertiary)]">
          {$_("exchange.accountSettings.liquidationCrossMarginNote")}
        </p>
      </div>
    {/if}

    {#if localOnly}
      <p class="text-xs text-[var(--warning-ink)]">
        {$_("exchange.accountSettings.leverageLocalOnly")}
      </p>
    {/if}

    <div class="flex gap-2 justify-end">
      <button
        type="button"
        onclick={onclose}
        disabled={busy}
        data-track-id="btn-leverage-cancel"
        class="px-3 py-1.5 text-xs rounded border border-[var(--border-color)]
               text-[var(--text-secondary)] disabled:opacity-75"
      >
        {$_("common.cancel")}
      </button>
      <button
        type="button"
        onclick={confirm}
        disabled={busy || reason !== ""}
        title={reason || undefined}
        data-track-id="btn-leverage-apply"
        class="px-3 py-1.5 text-xs rounded font-bold bg-accent-paired
               disabled:opacity-75 disabled:cursor-not-allowed"
      >
        {busy ? $_("exchange.accountSettings.pending") : $_("common.confirm")}
      </button>
    </div>
  </div>
</ModalFrame>

<style>
  .note-info {
    padding: var(--space-2) 0.625rem;
    border-radius: var(--radius-md);
    border: 1px solid var(--border-color);
    background-color: var(--bg-tertiary);
    font-size: 0.6875rem;
    line-height: 1.4;
    color: var(--text-secondary);
  }

  .stepper {
    display: flex;
    align-items: center;
    border-radius: var(--radius-lg);
    border: 1px solid var(--border-color);
    background-color: var(--bg-primary);
  }
  .stepper-btn {
    width: 2.5rem;
    padding: var(--space-2) 0;
    font-size: var(--text-lg);
    color: var(--text-secondary);
    transition: color 0.15s ease;
  }
  .stepper-btn:hover {
    color: var(--accent-ink);
  }
  .stepper-value {
    flex: 1;
    min-width: 0;
    padding: var(--space-2) 0;
    text-align: center;
    font-size: var(--text-lg);
    font-weight: var(--font-semibold);
    background: transparent;
    border: none;
    outline: none;
    color: var(--text-primary);
  }
</style>
