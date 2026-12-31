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

<script lang="ts">
  import { journalSymbol } from "../../../lib/journalSymbol";
  import { _ } from "../../../locales/i18n";
  import { formatDecimalDynamic, formatDecimalFixed } from "../../../lib/i18n/formatDecimal";
  import { Decimal } from "decimal.js";
  import { directionOfSide } from "../../../lib/tradeDirection";
  import type { JournalEntry } from "../../../stores/types";
  import { coerceJournalStatus } from "../../../lib/journalStatus";
  import { withResultAsked } from "../../../lib/journalEntry";
  import { modalState } from "../../../stores/modal.svelte";
  import { windowManager } from "../../../lib/windows/WindowManager.svelte";
  import { isClosedTradeStatus, calculateTradeRMultiple, isRiskUnknown } from "../../../lib/calculators/stats";
  import {
    dataRepairService,
    type RepairFailureReason,
    type RepairMetricDiagnostic,
  } from "../../../services/dataRepairService";
  import JournalEntryTags from "../JournalEntryTags.svelte";
  import SelectDropdown from "../SelectDropdown.svelte";
  import Button from "../Button.svelte";
  import JournalUnresolvedResult from "./JournalUnresolvedResult.svelte";

  let statusOptions = $derived([
    { value: "Open", label: $_("journal.filterOpen") },
    { value: "Won", label: $_("journal.filterWon") },
    { value: "Lost", label: $_("journal.filterLost") },
    { value: "Closed", label: $_("journal.filterClosed") },
  ]);
  let timeframeOptions = $derived([
    { value: "", label: $_("journal.drawer.timeframeUnknown") },
    ...["1m", "5m", "15m", "30m", "1h", "4h", "1d"].map((tf) => ({
      value: tf,
      label: tf,
    })),
  ]);
  interface Props {
    trade: JournalEntry | null;
    currency?: string;
    isOpen: boolean;
    availableTags?: string[];
    onClose: () => void;
    onUpdateTrade?: (id: number | string, data: Partial<JournalEntry>) => void;
    onUploadScreenshot?: (id: number | string, file: File) => void;
  }

  let {
    trade,
    currency = "USDT",
    isOpen = false,
    availableTags = [],
    onClose,
    onUpdateTrade,
    onUploadScreenshot,
  }: Props = $props();

  /**
   * BUG-1014: closing a synced open position by its status holds the daily
   * limit until its result is known, and only a sync or a result lifts that.
   */
  let asking = $state(false);
  async function setStatus(value: string): Promise<void> {
    if (!trade) return;
    const { id } = trade;
    const update = { status: coerceJournalStatus(value) };
    if (withResultAsked(trade, update) !== update) {
      asking = true;
      const confirmed = await modalState
        .show($_("journal.unresolved.askTitle"), $_("journal.unresolved.askMessage"), "confirm")
        .finally(() => (asking = false));
      // A sync may have closed or marked the trade while the question stood.
      if (confirmed !== true || trade?.id !== id) return;
      if (trade.status !== "Open" || trade.unresolvedSince !== undefined) return;
    }
    onUpdateTrade?.(id, update);
  }

  /** While the question stands, closing means "no" to it: nothing changes, and its trade stays in view. */
  function close(): void {
    if (!asking) return onClose();
    const question = windowManager.windows.find((w) => w.windowType === "dialog");
    if (question) windowManager.close(question.id);
  }

  let localNotes = $state("");
  let showScreenshotModal = $state(false);
  let isEditingNotes = $state(false);
  let atrRepairStatus = $state<"idle" | "loading" | "error">("idle");
  let atrRepairErrorReason = $state<RepairFailureReason | "invalid-date-range" | null>(null);
  let atrRepairGeneration = 0;
  let lastTradeId: string | number | null = null;
  let lastPrereqKey = "";

  $effect(() => {
    if (trade) {
      const prereqKey = `${trade.symbol}|${trade.entryDate ?? ""}|${trade.exitDate ?? ""}|${trade.date}|${trade.status}|${Boolean(trade.isPaper)}`;
      if (trade.id !== lastTradeId) {
        lastTradeId = trade.id;
        lastPrereqKey = prereqKey;
        localNotes = trade.notes || "";
        atrRepairGeneration++;
        atrRepairStatus = "idle";
        atrRepairErrorReason = null;
      } else if (prereqKey !== lastPrereqKey) {
        lastPrereqKey = prereqKey;
        atrRepairGeneration++;
        atrRepairStatus = "idle";
        atrRepairErrorReason = null;
      }
    } else {
      lastTradeId = null;
      lastPrereqKey = "";
      localNotes = "";
      atrRepairGeneration++;
      atrRepairStatus = "idle";
      atrRepairErrorReason = null;
    }
  });

  let repairDiagnostic = $derived(
    trade ? dataRepairService.getRepairDiagnostic(trade) : null,
  );

  function diagnosticLabel(d: RepairMetricDiagnostic): string | null {
    switch (d.status) {
      case "ok":
        return null;
      case "paper-trade":
        return $_("journal.drawer.repairDiagnostics.paperTrade");
      case "open-trade":
        return $_("journal.drawer.repairDiagnostics.openTrade");
      case "missing-timeframe":
        return $_("journal.drawer.repairDiagnostics.missingTimeframe");
      case "missing-exit-date":
        return $_("journal.drawer.repairDiagnostics.missingExitDate");
      case "missing-direction-or-entry":
        return $_("journal.drawer.repairDiagnostics.missingDirectionOrEntry");
      case "invalid-date-range":
        return $_("journal.drawer.repairDiagnostics.invalidDateRange");
      case "pending":
        return $_("journal.drawer.repairDiagnostics.pending");
      case "failed":
        if (d.reason === "api-error") {
          return $_("journal.drawer.repairDiagnostics.apiError");
        }
        if (d.reason === "truncated-window") {
          return $_("journal.drawer.repairDiagnostics.truncatedWindow");
        }
        return $_("journal.drawer.repairDiagnostics.noKlines");
    }
  }

  async function triggerSingleTradeAtrRepair(tradeId: string | number) {
    const gen = ++atrRepairGeneration;
    atrRepairStatus = "loading";
    atrRepairErrorReason = null;
    try {
      const res = await dataRepairService.repairTradeAtr(tradeId);
      if (gen !== atrRepairGeneration || String(trade?.id) !== String(tradeId)) {
        return;
      }
      if (res.ok) {
        atrRepairStatus = "idle";
        atrRepairErrorReason = null;
      } else if (
        res.reason === "no-klines" ||
        res.reason === "api-error" ||
        res.reason === "truncated-window" ||
        res.reason === "invalid-date-range"
      ) {
        atrRepairStatus = "error";
        atrRepairErrorReason = res.reason;
      } else {
        atrRepairStatus = "idle";
        atrRepairErrorReason = null;
      }
    } catch {
      if (gen === atrRepairGeneration && String(trade?.id) === String(tradeId)) {
        atrRepairStatus = "error";
        atrRepairErrorReason = "api-error";
      }
    }
  }

  function handleSaveNotes() {
    if (!trade) return;
    onUpdateTrade?.(trade.id, { notes: localNotes });
    isEditingNotes = false;
  }

  function handleTagsChange(newTags: string[]) {
    if (!trade) return;
    onUpdateTrade?.(trade.id, { tags: newTags });
  }

  function handleFileInputChange(e: Event) {
    const input = e.target as HTMLInputElement;
    if (input.files && input.files[0] && trade) {
      onUploadScreenshot?.(trade.id, input.files[0]);
    }
  }

  let totalFeesVal = $derived(
    trade?.totalFees
      ? new Decimal(trade.totalFees)
      : trade?.tradingFee
      ? new Decimal(trade.tradingFee)
      : trade?.fees
      ? new Decimal(trade.fees)
      : (trade?.entryFee ? new Decimal(trade.entryFee) : new Decimal(0)).plus(
          trade?.exitFee ? new Decimal(trade.exitFee) : new Decimal(0)
        )
  );

  let entryFeeVal = $derived.by(() => {
    if (trade?.entryFee && new Decimal(trade.entryFee).gt(0)) {
      return new Decimal(trade.entryFee);
    }
    if (totalFeesVal.gt(0) && trade?.entryPrice && trade?.exitPrice && new Decimal(trade.entryPrice).gt(0) && new Decimal(trade.exitPrice).gt(0)) {
      const ep = new Decimal(trade.entryPrice);
      const xp = new Decimal(trade.exitPrice);
      return totalFeesVal.times(ep).div(ep.plus(xp));
    } else if (totalFeesVal.gt(0)) {
      return totalFeesVal.div(2);
    }
    return new Decimal(0);
  });

  let exitFeeVal = $derived.by(() => {
    if (trade?.exitFee && new Decimal(trade.exitFee).gt(0)) {
      return new Decimal(trade.exitFee);
    }
    if (totalFeesVal.gt(0)) {
      return Decimal.max(0, totalFeesVal.minus(entryFeeVal));
    }
    return new Decimal(0);
  });
  let fundingFeeVal = $derived(
    trade?.fundingFee ? new Decimal(trade.fundingFee) : new Decimal(0)
  );
  /** BUG-1044 — no figure is not a fee of zero. */
  let fundingUnknown = $derived(trade?.fundingFee === undefined || trade.fundingFee === null);
  /** BUG-1047 — closed without a result: the stored amount is from while it was open. */
  let unresolved = $derived(trade?.unresolvedSince !== undefined);
  let netPnlVal = $derived(
    trade?.totalNetProfit
      ? new Decimal(trade.totalNetProfit)
      : trade?.realizedPnl
      ? new Decimal(trade.realizedPnl)
      : new Decimal(0)
  );
  // While a synced position is open its amount is taken as the price result; that
  // the venue leaves funding out of it is inferred, not observed (BUG-1014).
  let grossPnlVal = $derived(
    trade?.status === "Open" && trade.resultIsNet === true
      ? netPnlVal
      : netPnlVal.plus(totalFeesVal).plus(fundingFeeVal)
  );

  let direction = $derived(directionOfSide(trade?.tradeType));

  let rrVal = $derived(trade ? calculateTradeRMultiple(trade) : null);

  function formatDuration(startStr?: string, endStr?: string, fallbackDate?: string): string {
    const start = new Date(startStr || fallbackDate || "").getTime();
    const end = new Date(endStr || fallbackDate || "").getTime();
    if (isNaN(start) || isNaN(end) || end <= start) return "—";
    const diffMs = end - start;
    const diffMins = Math.floor(diffMs / (1000 * 60));
    const diffHours = Math.floor(diffMins / 60);
    const diffDays = Math.floor(diffHours / 24);

    if (diffDays > 0) return `${diffDays}d ${diffHours % 24}h`;
    if (diffHours > 0) return `${diffHours}h ${diffMins % 60}m`;
    return `${diffMins}m`;
  }

  // FEAT-0998 — every figure below is written in the app's language.

  let slAtrVal = $derived.by(() => {
    if (!trade?.entryPrice || !trade?.stopLossPrice || !trade?.atrValue) return "—";
    const ep = new Decimal(trade.entryPrice);
    const sl = new Decimal(trade.stopLossPrice);
    const atr = new Decimal(trade.atrValue);
    if (atr.isZero() || sl.isZero()) return "—";
    const dist = ep.minus(sl).abs();
    // FEAT-0998 — written in the app's language, like the journal table.
    return `${formatDecimalFixed(dist.div(atr), 2)}x`;
  });

  function handleKeydown(e: KeyboardEvent) {
    if (e.key === "Escape" && isOpen) {
      if (showScreenshotModal) {
        showScreenshotModal = false;
      } else {
        close();
      }
    }
  }
</script>

<svelte:window onkeydown={handleKeydown} />

{#if isOpen && trade}
  <!-- Backdrop -->
  <div
    class="drawer-backdrop fixed inset-0 bg-shade/50 backdrop-blur-sm z-50 transition-opacity"
    role="presentation"
    onclick={close}
  ></div>

  <!-- Drawer Panel -->
  <aside
    class="trade-detail-drawer fixed top-0 right-0 h-full w-full max-w-xl glass-panel text-[var(--text-primary)] border-l border-[var(--border-color)] shadow-2xl z-50 flex flex-col overflow-hidden animate-slide-left"
    role="dialog"
    aria-modal="true"
    aria-labelledby="trade-drawer-title"
  >
    <!-- Header -->
    <header class="p-4 border-b border-[var(--border-color)] flex items-center justify-between bg-[var(--bg-secondary)]">
      <div class="flex items-center gap-3">
        <div class="flex items-center gap-2">
          <h3 id="trade-drawer-title" class="text-lg font-bold">
            {journalSymbol(trade.symbol)}
          </h3>
          <span
            class="text-xs px-2 py-0.5 rounded font-bold uppercase"
            class:bg-success-paired={direction === "long"}
            class:bg-danger-paired={direction === "short"}
            class:bg-warning-paired={direction === undefined}
            data-testid="trade-detail-direction"
          >
            {direction === undefined
              ? $_("journal.labels.directionUnknown")
              : direction === "long"
                ? $_("journal.labels.long")
                : $_("journal.labels.short")}
          </span>
          {#if trade.isPaper}
            <span class="text-[10px] px-1.5 py-0.5 rounded font-bold bg-[var(--bg-tertiary)] text-[var(--text-secondary)] border border-[var(--border-color)]">
              SIM
            </span>
          {/if}
        </div>
        <span class="text-xs text-[var(--text-secondary)]">
          {new Date(trade.date).toLocaleString()}
        </span>
      </div>

      <div class="flex items-center gap-2">
        <!-- BUG-1047: a status is not a result; the form below books both. -->
        {#if !unresolved}
          <div class="w-28">
            <SelectDropdown
              id="trade-detail-status"
              testId="trade-detail-status"
              label={$_("journal.table.status")}
              value={trade.status}
              options={statusOptions}
              onSelect={setStatus}
            />
          </div>
        {/if}
        <Button
          id="drawer-close-btn"
          variant="ghost-muted"
          size="xs"
          extraClasses=""
          onClick={close}
          ariaLabel={$_("journal.drawer.close")}
        >
          ✕
        </Button>
      </div>
    </header>

    <!-- Content -->
    <div class="flex-1 overflow-y-auto p-5 space-y-6">
      {#if unresolved}
        {#key `${trade.id} ${trade.unresolvedSince}`}
          <JournalUnresolvedResult
            {trade}
            {currency}
            onSave={(result) => onUpdateTrade?.(trade.id, result)}
          />
        {/key}
      {/if}

      <!-- PnL Summary Banner -->
      <div class="p-4 rounded-xl border border-[var(--border-color)] bg-[var(--bg-primary)] grid grid-cols-2 sm:grid-cols-4 gap-3 text-center">
        <div>
          <span class="text-[11px] text-[var(--text-secondary)] font-medium block">
            {$_("journal.drawer.netPnL")}
          </span>
          <span
            class="text-base font-bold font-mono"
            data-testid="trade-detail-net-pnl"
            class:text-[var(--success-ink)]={!unresolved && netPnlVal.gte(0)}
            class:text-[var(--danger-ink)]={!unresolved && netPnlVal.lt(0)}
          >
            {unresolved ? "—" : `${netPnlVal.gte(0) ? "+" : ""}${formatDecimalDynamic(netPnlVal, 2)} ${currency}`}
          </span>
        </div>
        <div>
          <span class="text-[11px] text-[var(--text-secondary)] font-medium block">
            {$_("journal.table.rr")}
          </span>
          <span
            class="text-base font-bold font-mono"
            class:text-[var(--success-ink)]={rrVal?.gt(2)}
            class:text-[var(--warning-ink)]={rrVal && rrVal.gt(1) && rrVal.lte(2)}
            class:text-[var(--danger-ink)]={rrVal?.lt(0)}
          >
            {rrVal ? `${formatDecimalDynamic(rrVal, 2)}R` : "—"}
          </span>
        </div>
        <div>
          <span class="text-[11px] text-[var(--text-secondary)] font-medium block">
            {$_("journal.drawer.totalFees")}
          </span>
          <span class="text-base font-bold font-mono text-[var(--warning-ink)]">
            -{formatDecimalDynamic(totalFeesVal, 2)} {currency}
          </span>
        </div>
        <div>
          <span class="text-[11px] text-[var(--text-secondary)] font-medium block">
            {$_("journal.drawer.grossPnL")}
          </span>
          <span class="text-base font-bold font-mono text-[var(--text-secondary)]" data-testid="trade-detail-gross-pnl">
            {unresolved ? "—" : `${grossPnlVal.gte(0) ? "+" : ""}${formatDecimalDynamic(grossPnlVal, 2)} ${currency}`}
          </span>
        </div>
      </div>

      <!-- Execution Parameters -->
      <section class="space-y-2">
        <h4 class="text-xs font-bold text-[var(--text-secondary)] uppercase tracking-wider">
          {$_("journal.table.entry")} & {$_("journal.table.exit")}
        </h4>
        <div class="grid grid-cols-2 sm:grid-cols-3 gap-3 p-3 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border-color)] text-xs">
          <div>
            <span class="text-[var(--text-secondary)] block">{$_("journal.table.entry")}</span>
            <span class="font-mono font-bold" data-testid="trade-detail-entry">{trade.entryPrice?.gt(0) ? `${formatDecimalDynamic(trade.entryPrice, 4)} ${currency}` : "—"}</span>
          </div>
          <div>
            <span class="text-[var(--text-secondary)] block">{$_("journal.table.exit")}</span>
            <span class="font-mono font-bold">{trade.exitPrice ? `${formatDecimalDynamic(trade.exitPrice, 4)} ${currency}` : "—"}</span>
          </div>
          <div>
            <span class="text-[var(--text-secondary)] block">{$_("journal.table.sl")}</span>
            <span class="font-mono font-bold text-[var(--danger-ink)]">{trade.stopLossPrice && !trade.stopLossPrice.isZero() ? `${formatDecimalDynamic(trade.stopLossPrice, 4)} ${currency}` : "—"}</span>
          </div>
          {#if trade.currentStopPrice?.gt(0)}
            <div>
              <span class="text-[var(--text-secondary)] block">{$_("journal.currentStop")}</span>
              <span class="font-mono font-bold" data-testid="trade-detail-current-stop">{formatDecimalDynamic(trade.currentStopPrice, 4)} {currency}</span>
            </div>
          {/if}
          <div>
            <span class="text-[var(--text-secondary)] block">{$_("journal.table.size")}</span>
            <span class="font-mono font-bold">{trade.positionSize ? formatDecimalDynamic(trade.positionSize, 4) : "—"}</span>
          </div>
          <div>
            <span class="text-[var(--text-secondary)] block">{$_("dashboard.generalInputs.leverage")}</span>
            <span class="font-mono font-bold">{trade.leverage ? `${trade.leverage}x` : "—"}</span>
          </div>
          <div>
            <span class="text-[var(--text-secondary)] block mb-1">{$_("journal.drawer.timeframe")}</span>
            <SelectDropdown
              id="drawer-trade-timeframe"
              label={$_("journal.drawer.timeframe")}
              value={trade.timeframe || ""}
              options={timeframeOptions}
              onSelect={(v) => {
                const nextTf = v || undefined;
                if (nextTf !== trade.timeframe) {
                  onUpdateTrade?.(trade.id, { timeframe: nextTf, atrValue: undefined });
                  if (nextTf && !trade.isPaper && isClosedTradeStatus(trade.status)) {
                    void triggerSingleTradeAtrRepair(trade.id);
                  } else {
                    atrRepairGeneration++;
                    atrRepairStatus = "idle";
                  }
                }
              }}
            />
          </div>
          {#if trade.atrValue}
            <div>
              <span class="text-[var(--text-secondary)] block">{$_("journal.table.atr")}</span>
              <span class="font-mono font-bold">{formatDecimalDynamic(trade.atrValue, 4)}</span>
            </div>
          {/if}
        </div>
      </section>

      <!-- Advanced Analytics & Metrics (slAtr, atr, mae, mfe, efficiency, duration, risk) -->
      <section class="space-y-2">
        <h4 class="text-xs font-bold text-[var(--text-secondary)] uppercase tracking-wider">
          {$_("journal.deepDive.title")} {$_("journal.deepDive.analytics")}
        </h4>
        <div class="grid grid-cols-2 sm:grid-cols-4 gap-3 p-3 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border-color)] text-xs">
          <div>
            <span class="text-[var(--text-secondary)] block">{$_("journal.table.slAtr")}</span>
            <span class="font-mono font-bold">{slAtrVal}</span>
          </div>
          <div>
            <span class="text-[var(--text-secondary)] block">{$_("journal.table.atr")}</span>
            <span class="font-mono font-bold">{trade.atrValue ? formatDecimalDynamic(trade.atrValue, 4) : "—"}</span>
            {#if !trade.atrValue}
              {#if atrRepairStatus === "loading"}
                <span class="block text-[10px] text-[var(--accent-ink)] mt-0.5" aria-live="polite">
                  {$_("journal.drawer.repairDiagnostics.loadingAtr")}
                </span>
              {:else if repairDiagnostic}
                {@const effectiveAtrDiag =
                  atrRepairStatus === "error" && atrRepairErrorReason
                    ? atrRepairErrorReason === "invalid-date-range"
                      ? ({ status: "invalid-date-range" } as const)
                      : ({ status: "failed", reason: atrRepairErrorReason } as const)
                    : repairDiagnostic.atr}
                {@const atrDiagText = diagnosticLabel(effectiveAtrDiag)}
                {#if atrDiagText}
                  <div class="mt-0.5 flex flex-wrap items-center gap-1.5">
                    <span
                      class="text-[10px] {effectiveAtrDiag.status === 'failed' || atrRepairStatus === 'error'
                        ? 'text-[var(--danger-ink)]'
                        : 'text-[var(--text-secondary)]'}"
                    >
                      {atrDiagText}
                    </span>
                    {#if (effectiveAtrDiag.status === "failed" || atrRepairStatus === "error") && !trade.isPaper && isClosedTradeStatus(trade.status) && trade.timeframe}
                      <!-- FEAT-0613 escape: inline text link beside the ATR value, not a control-height button -->
                      <button
                        type="button"
                        class="text-[10px] underline text-[var(--accent-ink)] cursor-pointer"
                        onclick={() => triggerSingleTradeAtrRepair(trade.id)}
                      >
                        {$_("journal.drawer.repairDiagnostics.retryAtr")}
                      </button>
                    {/if}
                  </div>
                {/if}
              {/if}
            {/if}
          </div>
          <div>
            <span class="text-[var(--text-secondary)] block">{$_("journal.table.mae")}</span>
            <span class="font-mono font-bold text-[var(--danger-ink)]">{trade.mae ? formatDecimalDynamic(trade.mae, 2) : "—"}</span>
            {#if !trade.mae && repairDiagnostic}
              {@const maeDiagText = diagnosticLabel(repairDiagnostic.mfeMae)}
              {#if maeDiagText}
                <span class="block text-[10px] text-[var(--text-secondary)] mt-0.5">
                  {maeDiagText}
                </span>
              {/if}
            {/if}
          </div>
          <div>
            <span class="text-[var(--text-secondary)] block">{$_("journal.table.mfe")}</span>
            <span class="font-mono font-bold text-[var(--success-ink)]">{trade.mfe ? formatDecimalDynamic(trade.mfe, 2) : "—"}</span>
            {#if !trade.mfe && repairDiagnostic}
              {@const mfeDiagText = diagnosticLabel(repairDiagnostic.mfeMae)}
              {#if mfeDiagText}
                <span class="block text-[10px] text-[var(--text-secondary)] mt-0.5">
                  {mfeDiagText}
                </span>
              {/if}
            {/if}
          </div>
          <div>
            <span class="text-[var(--text-secondary)] block">{$_("journal.table.efficiency")}</span>
            <span class="font-mono font-bold">{trade.efficiency ? `${new Decimal(trade.efficiency).times(100).toFixed(0)}%` : "—"}</span>
          </div>
          <div>
            <span class="text-[var(--text-secondary)] block">{$_("journal.table.duration")}</span>
            <span class="font-mono font-bold">{formatDuration(trade.entryDate, trade.exitDate, trade.date)}</span>
          </div>
          <div>
            <span class="text-[var(--text-secondary)] block">{$_("journal.riskAmount")}</span>
            <span class="font-mono font-bold">{trade.riskAmount && !isRiskUnknown(trade) ? `${formatDecimalDynamic(trade.riskAmount, 2)} ${currency}` : "—"}</span>
          </div>
          <div>
            <span class="text-[var(--text-secondary)] block">{$_("journal.maxProfit")}</span>
            <span class="font-mono font-bold">{trade.maxPotentialProfit ? `${formatDecimalDynamic(trade.maxPotentialProfit, 2)} ${currency}` : "—"}</span>
          </div>
        </div>
      </section>

      <!-- Granular Fee Breakdown -->
      <section class="space-y-2">
        <h4 class="text-xs font-bold text-[var(--text-secondary)] uppercase tracking-wider flex items-center justify-between">
          <span>{$_("journal.drawer.feeBreakdown")}</span>
          <span class="text-[10px] font-normal text-[var(--text-secondary)]">{$_("journal.makerTakerRates")}</span>
        </h4>
        <div class="p-4 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border-color)] space-y-2.5 text-xs">
          <div class="flex items-center justify-between">
            <span class="flex items-center gap-2">
              <span>{$_("journal.drawer.entryFee")}</span>
              <span class="text-[9px] px-1.5 py-0.2 rounded font-bold uppercase bg-[var(--bg-tertiary)] border border-[var(--border-color)]">
                {trade.entryFeeType === "maker" || (!trade.entryFeeType && trade.feeMode?.startsWith("maker")) ? $_("journal.table.maker") : $_("journal.table.taker")}
              </span>
            </span>
            <span class="font-mono font-bold text-[var(--warning-ink)]">
              {#if entryFeeVal.gt(0)}
                -{formatDecimalDynamic(entryFeeVal, 4)} {currency}
              {:else}
                —
              {/if}
            </span>
          </div>

          <div class="flex items-center justify-between">
            <span class="flex items-center gap-2">
              <span>{$_("journal.drawer.exitFee")}</span>
              <span class="text-[9px] px-1.5 py-0.2 rounded font-bold uppercase bg-[var(--bg-tertiary)] border border-[var(--border-color)]">
                {trade.exitFeeType === "maker" || (!trade.exitFeeType && trade.feeMode?.endsWith("maker")) ? $_("journal.table.maker") : $_("journal.table.taker")}
              </span>
            </span>
            <span class="font-mono font-bold text-[var(--warning-ink)]">
              {#if exitFeeVal.gt(0)}
                -{formatDecimalDynamic(exitFeeVal, 4)} {currency}
              {:else}
                —
              {/if}
            </span>
          </div>

          <div class="flex items-center justify-between">
            <span>{$_("journal.drawer.fundingFee")}</span>
            <span class="font-mono font-bold" data-testid="trade-detail-funding" class:text-[var(--danger-ink)]={fundingFeeVal.gt(0)} class:text-[var(--success-ink)]={fundingFeeVal.lt(0)}>
              {#if fundingUnknown}
                —
              {:else if fundingFeeVal.isZero()}
                0 {currency}
              {:else}
                {fundingFeeVal.gt(0) ? "-" : "+"}{formatDecimalDynamic(fundingFeeVal.abs(), 4)} {currency}
              {/if}
            </span>
          </div>

          <div class="pt-2 border-t border-[var(--border-color)] flex items-center justify-between font-bold">
            <span>{$_("journal.drawer.totalFees")}</span>
            <span class="font-mono text-[var(--warning-ink)]">
              -{formatDecimalDynamic(totalFeesVal, 4)} {currency}
            </span>
          </div>
        </div>
      </section>

      <!-- Take Profit Targets -->
      {#if trade.targets && trade.targets.length > 0}
        <section class="space-y-2">
          <h4 class="text-xs font-bold text-[var(--text-secondary)] uppercase tracking-wider">
            {$_("journal.drawer.targets")}
          </h4>
          <div class="space-y-1.5">
            {#each trade.targets as target, idx}
              <div class="flex items-center justify-between p-2 rounded bg-[var(--bg-secondary)] border border-[var(--border-color)] text-xs">
                <span class="text-[var(--text-secondary)]">TP {idx + 1} ({target.percent}%)</span>
                <span class="font-mono font-bold text-[var(--success-ink)]">{formatDecimalDynamic(target.price, 4)} {currency}</span>
              </div>
            {/each}
          </div>
        </section>
      {/if}

      <!-- Tags Section -->
      <section class="space-y-2">
        <h4 class="text-xs font-bold text-[var(--text-secondary)] uppercase tracking-wider">
          {$_("journal.drawer.tags")}
        </h4>
        <div class="p-3 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border-color)]">
          <JournalEntryTags
            tags={trade.tags || []}
            {availableTags}
            tradeId={Number(trade.id) /* audit: safe — journal row id, not a financial value */ || 0}
            onTagsChange={handleTagsChange}
          />
        </div>
      </section>

      <!-- Notes Section -->
      <section class="space-y-2">
        <div class="flex items-center justify-between">
          <h4 class="text-xs font-bold text-[var(--text-secondary)] uppercase tracking-wider">
            {$_("journal.drawer.notes")}
          </h4>
          {#if isEditingNotes}
            <Button
              variant="accent"
              size="xs"
              extraClasses=""
              onClick={handleSaveNotes}
            >
              {$_("journal.drawer.save")}
            </Button>
          {/if}
        </div>
        <textarea
          class="w-full p-3 rounded-lg bg-[var(--bg-secondary)] border border-[var(--input-border-color)] text-xs focus:outline-none focus:border-[var(--focus-ring-color)] min-h-[90px] resize-y"
          placeholder={$_("journal.placeholder.notes")}
          bind:value={localNotes}
          onfocus={() => (isEditingNotes = true)}
          onblur={handleSaveNotes}
        ></textarea>
      </section>

      <!-- Screenshot Section -->
      <section class="space-y-2">
        <h4 class="text-xs font-bold text-[var(--text-secondary)] uppercase tracking-wider flex items-center justify-between">
          <span>{$_("journal.drawer.screenshot")}</span>
          <label class="cursor-pointer text-xs text-[var(--accent-ink)] hover:underline flex items-center gap-1">
            <span>+ {$_("journal.labels.uploadScreenshot")}</span>
            <input
              type="file"
              accept="image/*"
              class="hidden"
              onchange={handleFileInputChange}
            />
          </label>
        </h4>

        {#if trade.screenshot}
          <div class="relative group rounded-lg overflow-hidden border border-[var(--border-color)] bg-[var(--bg-secondary)] max-h-52 flex items-center justify-center">
            <!-- FEAT-0613 escape: invisible full-area image trigger; the geometry comes from the image, not a control -->
            <button
              class="w-full h-full p-0 border-none bg-transparent cursor-zoom-in"
              onclick={() => (showScreenshotModal = true)}
              aria-label={$_("journal.labels.viewScreenshot")}
            >
              <img
                src={trade.screenshot}
                alt={$_("journal.labels.screenshotAlt")}
                class="w-full h-auto object-cover max-h-52"
              />
            </button>
          </div>
        {:else}
          <div class="p-6 rounded-lg border border-dashed border-[var(--border-color)] text-center text-xs text-[var(--text-secondary)] bg-[var(--bg-secondary)]">
            <span>{$_("journal.noScreenshot")}</span>
          </div>
        {/if}
      </section>
    </div>
  </aside>
{/if}

{#if showScreenshotModal && trade?.screenshot}
  <div
    class="fixed inset-0 bg-shade/80 z-[60] flex items-center justify-center p-4"
    role="presentation"
    onclick={() => (showScreenshotModal = false)}
  >
    <div
      class="relative max-w-4xl max-h-[90vh] glass-panel rounded-xl overflow-hidden shadow-2xl border border-[var(--border-color)]"
      role="dialog"
      aria-modal="true"
      tabindex="-1"
      onclick={(e) => e.stopPropagation()}
      onkeydown={(e) => {
        if (e.key === "Escape") {
          showScreenshotModal = false;
        }
      }}
    >
      <!-- FEAT-0613 escape: overlay chrome (fixed dark fill, floating close) — not a themed control -->
      <button
        class="absolute top-3 right-3 z-10 w-8 h-8 rounded-full bg-shade/60 text-on-shade flex items-center justify-center hover:bg-shade/80 transition-colors"
        onclick={() => (showScreenshotModal = false)}
        aria-label={$_("journal.drawer.close")}
      >
        ✕
      </button>
      <img
        src={trade.screenshot}
        alt={$_("journal.labels.screenshotAlt")}
        class="w-full h-auto max-h-[85vh] object-contain"
      />
    </div>
  </div>
{/if}

<style>
  @keyframes slideLeft {
    from {
      transform: translateX(100%);
    }
    to {
      transform: translateX(0);
    }
  }

  .animate-slide-left {
    animation: slideLeft 0.25s ease-out;
  }
</style>
