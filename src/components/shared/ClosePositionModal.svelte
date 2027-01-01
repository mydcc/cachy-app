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
  Close a position, in whole or in part — FEAT-0256.

  Replaces the bare `confirm()` the positions list used to call, which could
  only ever ask yes-or-no about the whole position. The quantity defaults to
  the full size, so the fastest path through this dialog is the same action
  that dialog performed.

  The quantity shown is the quantity submitted: `PartialCloseInput` owns the
  arithmetic and hands back a `Decimal`, and `handleClose` passes that same
  value to `closePosition` without re-deriving it.
-->

<script lang="ts">
  import { Decimal } from "decimal.js";
  import { activeExchange } from "../../services/exchange";
  import type { OMSPosition } from "../../services/omsTypes";
  import { getDisplayMessage } from "../../utils/errorUtils";
  import { _ } from "../../locales/i18n";
  import { marketState } from "../../stores/market.svelte";
  import { settingsState } from "../../stores/settings.svelte";
  import { normalizeSymbol } from "../../utils/symbolUtils";
  import ModalFrame from "./ModalFrame.svelte";
  import ActiveAccountChip from "./ActiveAccountChip.svelte";
  import PartialCloseInput from "./PartialCloseInput.svelte";
  import { isFullClose, type PartialCloseContext } from "../../lib/calculators/partialClose";

  interface Props {
    position: OMSPosition | null;
    onclose?: () => void;
    onsuccess?: () => void;
  }

  let { position, onclose, onsuccess }: Props = $props();

  let quantity = $state<Decimal | null>(null);
  let loading = $state(false);
  let error = $state("");
  /*
   * True while the quantity field holds an invalid draft (BUG-0561). The
   * committed quantity is untouched by such a draft, but submitting it would
   * send a different amount than the one on screen — so submission is
   * blocked until the draft is corrected or explicitly reverted.
   */
  let quantityInvalid = $state(false);

  /*
   * Defaults to the whole position, so the shortest path through this dialog
   * is the full close the old `confirm()` offered. Keyed on the *string* of
   * the amount rather than on the live `position` object: BUG-0347 made
   * `position` a fresh object on every price tick, so an effect reading it
   * directly would reset the quantity to the full size on each tick and wipe
   * an in-progress partial close. The string only changes when the size does.
   *
   * A zero size is not a seed: it means the position is being fully closed and
   * the sidebar is about to unmount this dialog. Seeding it would arm a no-op
   * "close 0" submit, so the field clears instead.
   */
  const seedAmount = $derived(
    position && !position.amount.isZero() ? position.amount.toString() : null,
  );
  $effect(() => {
    quantity = seedAmount ? new Decimal(seedAmount) : null;
  });

  /** Quantity step from the instrument's base precision; 0 disables rounding. */
  const stepSize = $derived.by(() => {
    if (!position) return new Decimal(0);
    // Venue-normalized key (BUG-0501).
    const venue = settingsState.apiProvider || "bitunix";
    const precision = marketState.symbolMeta[normalizeSymbol(position.symbol, venue)]?.basePrecision;
    if (precision === undefined || precision === null) return new Decimal(0);
    return new Decimal(10).pow(-precision);
  });

  /*
   * Venue minimum for the partial-close floor (BUG-0509). Read off the same
   * metadata entry as the step; absent stays absent — the calculator keeps
   * its step-only behaviour and the gate refuses the unmeasurable partial.
   */
  const minTradeVolume = $derived.by(() => {
    if (!position) return undefined;
    const venue = settingsState.apiProvider || "bitunix";
    return (
      marketState.symbolMeta[normalizeSymbol(position.symbol, venue)]?.minTradeVolume ??
      undefined
    );
  });

  /*
   * `markPrice` is optional on `OMSPosition` — Bitget does not always send it.
   * Where it is missing it is recovered from the unrealised PnL the venue does
   * report, which is the same number seen from the other side: PnL is the mark
   * distance times the size, so the mark is entry plus PnL per unit.
   *
   * Recovered rather than defaulted to the entry price, which would print a
   * realised PnL of exactly zero and read as "this close books nothing" instead
   * of "the mark is unknown".
   */
  const markPrice = $derived.by(() => {
    if (!position) return new Decimal(0);
    if (position.markPrice && position.markPrice.gt(0)) return position.markPrice;
    if (position.amount.lte(0)) return position.entryPrice;
    const perUnit = position.unrealizedPnl.div(position.amount);
    return position.side === "long"
      ? position.entryPrice.plus(perUnit)
      : position.entryPrice.minus(perUnit);
  });

  const ctx = $derived.by<PartialCloseContext | null>(() => {
    if (!position || position.amount.lte(0)) return null;
    return {
      positionAmount: position.amount,
      entryPrice: position.entryPrice,
      markPrice,
      side: position.side === "long" ? "LONG" : "SHORT",
      stepSize,
      isDerivedMarkPrice: !position.markPrice || position.markPrice.lte(0),
      minTradeVolume,
    };
  });

  const closesEverything = $derived(
    ctx && quantity ? isFullClose(ctx, quantity) : true,
  );

  /*
   * The input clamps a typed quantity to the position, but the live size can
   * shrink between the last edit and the click — a partial close of the old,
   * larger position. The gate would refuse the over-size order; refusing it
   * here too means the dialog never asks the gate to say no.
   */
  const oversize = $derived(
    !!(position && quantity && quantity.gt(position.amount)),
  );

  async function handleClose() {
    if (!position || !quantity || quantity.lte(0)) return;
    // Belt and braces: the button is disabled while a draft is invalid, but
    // a blur-commit races a click — the handler must refuse too (BUG-0561).
    if (quantityInvalid) return;
    if (quantity.gt(position.amount)) return;

    loading = true;
    error = "";

    try {
      // The same Decimal the input produced — not a re-derivation of it, and
      // not a percentage the service would have to interpret again.
      await activeExchange().trading.closePosition({
        symbol: position.symbol,
        positionSide: position.side,
        amount: quantity,
      });
      onsuccess?.();
    } catch (e: unknown) {
      error = getDisplayMessage(e, $_) || $_("dashboard.alerts.failedClose");
    } finally {
      loading = false;
    }
  }
</script>

<ModalFrame
  title={$_("modals.closePosition.title")}
  {onclose}
  isOpen={true}
  width={440}
  height={320}
  compact
>
  {#snippet headerExtra()}
    <ActiveAccountChip />
  {/snippet}

  <div class="flex flex-col gap-4 p-4 min-w-[var(--dialog-min-width)]">
    <div class="text-sm text-[var(--text-secondary)]">
      {$_("journal.symbol")}:
      <span class="text-[var(--text-primary)] font-bold">{position?.symbol}</span>
      {#if position?.priceStale || position?.unpriced}
        <!--
          The preview below prices off the resolved mark, which may be a
          substitute, a stale value, or — on an unpriced leg — recovered
          from the venue snapshot. Never presented as live.
        -->
        <span
          class="text-9px px-1 py-0.5 rounded font-bold uppercase tracking-wider bg-[var(--bg-secondary)] text-[var(--warning-ink)] border border-[var(--border-color)] ml-1"
          title={$_("positionsList.stalePriceHint")}
        >
          {$_("positionsList.stalePriceBadge")}
        </span>
      {/if}
    </div>

    {#if ctx && quantity}
      <PartialCloseInput
        {ctx}
        {quantity}
        disabled={loading}
        onChange={(next) => (quantity = next)}
        onValidityChange={(valid) => (quantityInvalid = !valid)}
      />
    {/if}

    {#if error}
      <p class="text-xs text-[var(--danger-ink)]">{error}</p>
    {/if}

    <div class="flex gap-2 justify-end">
      <button
        type="button"
        onclick={onclose}
        disabled={loading}
        class="px-3 py-1.5 text-xs rounded border border-[var(--border-color)]
               text-[var(--text-secondary)] disabled:opacity-75"
      >
        {$_("common.cancel")}
      </button>
      <button
        type="button"
        onclick={handleClose}
        disabled={loading || !ctx || !quantity || quantity.lte(0) || oversize || quantityInvalid}
        class="px-3 py-1.5 text-xs rounded font-bold bg-[var(--btn-danger-bg)]
               text-[var(--btn-danger-text)] hover:bg-[var(--btn-danger-hover-bg)]
               disabled:opacity-75 disabled:cursor-not-allowed"
      >
        {closesEverything
          ? $_("modals.closePosition.submitFull")
          : $_("modals.closePosition.submit")}
      </button>
    </div>
  </div>
</ModalFrame>
