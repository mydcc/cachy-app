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
  BUG-1047 — a synced position closed and the exchange named no result, or its
  direction could not be read (BUG-1048). The trader books it here; until then
  the daily limit holds new orders on the day the entry was marked.
-->

<script lang="ts">
  import { untrack } from "svelte";
  import { Decimal } from "decimal.js";
  import { directionOfSide } from "../../../lib/tradeDirection";
  import { _, locale } from "../../../locales/i18n";
  import { formatDecimalDynamic } from "../../../lib/i18n/formatDecimal";
  import { intlTagFor } from "../../../lib/i18n/intlTag";
  import { unresolvedMarkTime } from "../../../lib/journalEntry";
  import type { JournalEntry } from "../../../stores/types";
  import { readGridStates, readGrids } from "../../../services/alertEngine/gridStore";
  import { liveGridMayBook } from "../../../services/alertEngine/liveGrid";
  import { gridsOwingFills } from "../../../services/alertEngine/liveGridFillHold";
  import { bookedInGrid, heldElsewhere } from "../../../services/syncOpenPositions";
  import { journalState } from "../../../stores/journal.svelte";
  import Button from "../Button.svelte";
  import { watchGrids } from "../liveGridKeyLock.svelte";

  interface Props {
    trade: JournalEntry;
    currency: string;
    onSave: (result: Partial<JournalEntry>) => void;
  }

  let { trade, currency, onSave }: Props = $props();

  /** A mark that cannot be dated still has to be settled: today is the latest day it can mean. */
  const latestCloseOf = (entry: JournalEntry): string => {
    const now = Date.now();
    return new Date(Math.min(unresolvedMarkTime(entry) ?? now, now)).toISOString();
  };
  // Read once: the day offered and the moment booked must be the same one.
  const latestClose = untrack(() => latestCloseOf(trade));
  const latestDay = latestClose.slice(0, 10);
  let inGrid = $derived(bookedInGrid(trade, journalState.allStoredEntries()));
  // Without a direction the sync matches a grid's results by position id only (BUG-1048).
  let directionKnown = $derived(directionOfSide(trade.tradeType) !== undefined);
  // A grid's end is waited out by the clock, and nothing announces a fill it still owes.
  const GRID_CHECK_MS = 30_000;
  let clock = $state(Date.now());
  $effect(() => {
    const handle = setInterval(() => (clock = Date.now()), GRID_CHECK_MS);
    return () => clearInterval(handle);
  });
  /** BUG-1055: a live grid's own row would come on top of what is entered here. */
  let gridMayBook = $derived.by(() => {
    watchGrids();
    const now = clock;
    try {
      const grids = readGrids();
      return liveGridMayBook(
        grids,
        readGridStates(),
        gridsOwingFills(grids),
        trade.accountId,
        {
          symbol: trade.symbol,
          side: directionOfSide(trade.tradeType),
          openedAt: Date.parse(trade.entryDate ?? trade.date),
        },
        now,
      );
    } catch {
      // Grids that cannot be read may book any position.
      return true;
    }
  });
  let amount = $state("");
  let closedOn = $state(latestDay);

  /**
   * One decimal mark and no grouping. "1.200" is one thousand two hundred in
   * one language and one point two in another, so it is refused, not guessed.
   */
  function amountOf(typed: string): Decimal | null {
    const text = typed.trim().replace("−", "-");
    // No more places than the button can show: a small amount shown as 0 would mean something else.
    if (!/^[+-]?\d+([.,]\d{1,20})?$/.test(text)) return null;
    if (/^[+-]?[1-9]\d{0,2}[.,]\d{3}$/.test(text)) return null;
    return new Decimal(text.replace(",", "."));
  }
  let result = $derived(amountOf(amount));
  let openedOn = $derived(trade.date ? trade.date.slice(0, 10) : "");
  let dayValid = $derived(
    /^\d{4}-\d{2}-\d{2}$/.test(closedOn) && closedOn <= latestDay && closedOn >= openedOn,
  );
  // Every place typed: beside a grid 0 means something else than 0.001.
  let written = $derived(
    result &&
      `${formatDecimalDynamic(result, result.decimalPlaces(), intlTagFor($locale))} ${currency}`,
  );
  // "explain" asks for the exchange's whole result, which would count a grid's part twice.
  let explanation = $derived(
    inGrid === "maybe" || gridMayBook
      ? "journal.unresolved.explainGrid" as const
      : directionKnown
        ? "journal.unresolved.explain" as const
        : "journal.unresolved.explainDirection" as const,
  );

  /** BUG-1014: an entry from an older version holds the venue's funding sign, and the funding as a fee. */
  function netCosts(): Partial<JournalEntry> {
    if (trade.resultIsNet === true) return {};
    const funding = new Decimal(trade.fundingFee ?? 0);
    return {
      fundingFee: trade.fundingFee === undefined ? undefined : new Decimal(0).minus(funding),
      totalFees: Decimal.max(0, new Decimal(trade.totalFees ?? 0).minus(funding.abs())),
      resultIsNet: true,
    };
  }

  function book(): void {
    if (inGrid === "yes" || result === null || !dayValid) return;
    const exitDate =
      closedOn === latestDay ? latestClose : `${closedOn}T23:59:59.999Z`;
    onSave({
      ...netCosts(),
      totalNetProfit: result,
      status: result.isNegative() && !result.isZero() ? "Lost" : "Won",
      entryDate: trade.entryDate ?? trade.date,
      date: exitDate,
      exitDate,
      unresolvedSince: undefined,
      // The hint asks for 0 where the grid booked it all; that is no second trade.
      ...(inGrid === "maybe" && result.isZero() ? heldElsewhere() : {}),
    });
  }
</script>

{#if inGrid === "yes"}
<p
  class="p-4 rounded-xl border border-[var(--warning-ink)] bg-[var(--bg-primary)] text-sm"
  data-testid="journal-unresolved-grid"
>
  {$_("journal.unresolved.heldByGrid")}
</p>
{:else}
<form
  class="p-4 rounded-xl border border-[var(--warning-ink)] bg-[var(--bg-primary)] space-y-3 text-sm"
  data-testid="journal-unresolved"
>
  <p>{$_(explanation)}</p>
  <!-- What the grid's entries lack is only known once it writes no more of them. -->
  {#if gridMayBook}
    <p
      id="journal-unresolved-grid-hint"
      class="font-semibold text-[var(--warning-ink)]"
      data-testid="journal-unresolved-grid-running"
    >
      {$_("journal.unresolved.gridMayBook")}
    </p>
  {:else if inGrid === "maybe"}
    <p
      id="journal-unresolved-grid-hint"
      class="font-semibold text-[var(--warning-ink)]"
      data-testid="journal-unresolved-grid-maybe"
    >
      {$_(directionKnown ? "journal.unresolved.maybeInGrid" : "journal.unresolved.maybeInGridDirection")}
    </p>
  {/if}
  <div class="flex flex-wrap items-end gap-3">
    <label class="flex flex-col gap-1 text-xs" for="journal-unresolved-amount">
      <span class="text-[var(--text-secondary)]">{$_("journal.unresolved.amount")} ({currency})</span>
      <input
        id="journal-unresolved-amount"
        type="text"
        inputmode="text"
        placeholder={formatDecimalDynamic(new Decimal("-12.5"), 2, intlTagFor($locale))}
        autocomplete="off"
        bind:value={amount}
        aria-invalid={amount !== "" && result === null}
        aria-describedby={gridMayBook || inGrid === "maybe"
          ? "journal-unresolved-grid-hint journal-unresolved-hint"
          : "journal-unresolved-hint"}
        class="w-32 rounded border border-[var(--border-color)] bg-[var(--bg-primary)] px-2 py-1 text-[var(--text-primary)]"
      />
    </label>
    <label class="flex flex-col gap-1 text-xs" for="journal-unresolved-day">
      <span class="text-[var(--text-secondary)]">{$_("journal.unresolved.closedOn")}</span>
      <input
        id="journal-unresolved-day"
        type="date"
        min={openedOn}
        max={latestDay}
        bind:value={closedOn}
        aria-invalid={!dayValid}
        aria-describedby="journal-unresolved-hint"
        class="rounded border border-[var(--border-color)] bg-[var(--bg-primary)] px-2 py-1 text-[var(--text-primary)]"
      />
    </label>
    <!-- Enter in a field clicks this button too. -->
    <Button
      type="submit"
      variant="accent"
      size="sm"
      testid="journal-unresolved-book"
      disabled={result === null || !dayValid}
      onClick={(e) => {
        e.preventDefault();
        book();
      }}
    >
      {$_("journal.unresolved.book")}{written ? `: ${written}` : ""}
    </Button>
  </div>
  <p id="journal-unresolved-hint" class="text-xs text-[var(--danger-ink)]" aria-live="polite">
    {#if amount !== "" && result === null}
      {$_("journal.unresolved.invalidAmount")}
    {:else if !dayValid}
      {$_("journal.unresolved.invalidDay")}
    {/if}
  </p>
</form>
{/if}
