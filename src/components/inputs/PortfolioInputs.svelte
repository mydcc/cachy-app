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
  import { handlers } from "svelte/legacy";

  import { numberInput, readNumberText } from "../../utils/inputUtils";
  import { enhancedInput } from "../../actions/inputEnhancements";
  import { _ } from "../../locales/i18n";
  import { onboardingService } from "../../services/onboardingService";
  import { effectiveRiskAmount, effectiveRiskPercentage } from "../../lib/risk";
  import { tradeState } from "../../stores/trade.svelte";
  import { marketState } from "../../stores/market.svelte";
  import { settingsState } from "../../stores/settings.svelte";
  import { keysForActiveAccount } from "../../stores/settings/accounts";
  import Button from "../shared/Button.svelte";
  import { uiState } from "../../stores/ui.svelte";
  import { mapApiErrorToLabel } from "../../utils/errorUtils";
  import { paperAccountFeed } from "../../services/paperAccountFeed";
  import { paperState } from "../../stores/paperTrading.svelte";
  import { liveBalanceSync } from "../../stores/liveBalanceSync.svelte";

  interface Props {
    accountSize: string | null;
    riskPercentage: string | null;
    riskAmount: string | number | null;
    isRiskAmountLocked: boolean;
    isPositionSizeLocked: boolean;
    ontoggleriskamountlock?: () => void;
  }

  let {
    accountSize = $bindable(),
    riskPercentage = $bindable(),
    riskAmount = $bindable(),
    isRiskAmountLocked = $bindable(),
    isPositionSizeLocked = $bindable(),
    ontoggleriskamountlock,
  }: Props = $props();

  let isConnected = $derived(marketState.connectionStatus === "connected");
  let activeKeys = $derived(
    keysForActiveAccount(settingsState.accounts, settingsState.activeAccountId, settingsState.apiProvider),
  );
  let hasApiKeys = $derived(Boolean(activeKeys.key) && Boolean(activeKeys.secret));
  let isFetchingBalance = $state(false);
  // BUG-0947 — what the number in the field currently stands on.
  const followsLive = $derived(hasApiKeys && !paperState.enabled);
  const unconfirmed = $derived(
    followsLive && (liveBalanceSync.status === "loading" || liveBalanceSync.status === "stale"),
  );
  const isManual = $derived(followsLive && liveBalanceSync.manual !== null);

  function handleLockClick() {
    ontoggleriskamountlock?.();
  }

  const format = (val: string | number | null) =>
    val === null || val === undefined ? "" : String(val);

  // BUG-1018 — a balance from the venue or the paper book carries more decimals
  // than the field shows. Shortened for display only; `accountSize` keeps them.
  const formatBalance = (val: string | number | null) => {
    const text = format(val);
    if (!/^-?\d+\.\d{5,}$/.test(text)) return text;
    return new Decimal(text).toDecimalPlaces(4, Decimal.ROUND_FLOOR).toFixed();
  };

  // Local state to prevent cursor jumps during updates
  let localAccountSize = $state(formatBalance(accountSize));
  let isAccountSizeFocused = $state(false);

  /*
   * BUG-0683 — the number the trader typed, while it is still the number in
   * the field. Deliberately not a latch: a latch stayed set when a preset load
   * or a Reset wrote a new account size, and the mirror then never resumed —
   * the reported symptom again, one button away. Comparing against the value
   * means whatever else lands in the field (a preset, a Reset, an explicit
   * read) hands it back to the account. Session-only, so a reload follows the
   * simulated balance again for everyone who never typed into it.
   */
  let userAccountSize: string | null = $state(null);

  let localRiskPercentage = $state(format(riskPercentage));
  let isRiskPercentageFocused = $state(false);

  let localRiskAmount = $state(format(riskAmount));
  let isRiskAmountFocused = $state(false);

  /**
   * The risk lens (`lib/risk.ts`): only the edited side is stored, the other
   * side is derived. The percentage field is the source unless a lock makes
   * it derived; the amount field is the source only while the amount is
   * locked (and the size is not). Whatever is derived here is what the
   * calculation sizes against — the same pure function, so the field and the
   * figures cannot disagree.
   */
  const percentageIsSource = $derived(!isRiskAmountLocked && !isPositionSizeLocked);
  const amountIsSource = $derived(isRiskAmountLocked && !isPositionSizeLocked);
  const shownRiskPercentage = $derived(
    percentageIsSource
      ? format(riskPercentage)
      : format(effectiveRiskPercentage(tradeState).toString()),
  );
  const shownRiskAmount = $derived(
    amountIsSource
      ? format(riskAmount)
      : format(effectiveRiskAmount(tradeState).toString()),
  );

  // Sync props to local state (One-way sync when NOT focused)
  $effect(() => {
    if (
      !isAccountSizeFocused &&
      formatBalance(accountSize) !== localAccountSize &&
      !keepsUnreadable(localAccountSize, format(accountSize))
    ) {
      localAccountSize = formatBalance(accountSize);
    }
  });

  /*
   * BUG-0683 — in paper mode the simulated balance is the account this field
   * sizes against, so a fill moves it and the field has to move with it.
   * Before this the field only ever changed on a manual read: it kept the
   * value of the last fetch while the Market Activity panel showed the
   * current one — two numbers for one account, and the stale one sized the
   * trade the panel had just reported.
   *
   * `accountSize` is a dependency here, not an untracked read: that is what
   * lets the effect notice a preset load or a Reset landing in the field and
   * resume. It settles in one extra pass, because the write then satisfies the
   * equality check. The guards come first, so while paper mode is off the
   * component holds no subscription to the book at all.
   */
  $effect(() => {
    if (!paperState.enabled) return;
    if (isAccountSizeFocused) return;
    if (userAccountSize !== null && format(accountSize) === userAccountSize) return;

    const balance = paperState.balance.toString();
    if (format(accountSize) === balance) return;
    accountSize = balance;
  });

  $effect(() => {
    if (!isRiskPercentageFocused && shownRiskPercentage !== localRiskPercentage && !keepsUnreadable(localRiskPercentage, shownRiskPercentage)) {
      localRiskPercentage = shownRiskPercentage;
    }
  });

  $effect(() => {
    if (!isRiskAmountFocused && shownRiskAmount !== localRiskAmount && !keepsUnreadable(localRiskAmount, shownRiskAmount)) {
      localRiskAmount = shownRiskAmount;
    }
  });

  function validateInput(value: string, allowEmpty = true, min = 0, max = Infinity): string | null {
    const val = value.trim();
    // Hardening: Treat empty input as null (if allowed) or "0" to prevent Decimal constructor crashes
    if (val === "") return allowEmpty ? null : "0";

    const num = parseFloat(val);  // audit: safe — range check on an input string; the clamped result is returned as a string
    if (isNaN(num)) return "0"; // Safe fallback

    if (num < min) return String(min);
    if (num > max) return String(max);
    return val;
  }

  /** Unreadable text is stored as "0"; that must not wipe it from the field. */
  function keepsUnreadable(local: string, stored: string): boolean {
    return (stored === "" || stored === "0") && readNumberText(local) === null;
  }

  /** The number to size against; "0" for text that cannot be read (BUG-1028). */
  function typedNumber(value: string, max = Infinity): string {
    const read = readNumberText(value);
    return read === null ? "0" : (validateInput(read, true, 0, max) ?? "0");
  }

  function handleAccountSizeInput(e: Event) {
    const value = (e.target as HTMLInputElement).value;
    const validated = typedNumber(value);
    localAccountSize = value; // Keep user input in UI
    // BUG-0683 — a number the trader put here is theirs; the paper mirror
    // stops overwriting it while it is still the value in the field.
    userAccountSize = value === "" ? value : validated;
    liveBalanceSync.adopt(validated);
    tradeState.update((s) => ({
      ...s,
      accountSize: validated,
    }));
  }

  function handleRiskPercentageInput(e: Event) {
    const value = (e.target as HTMLInputElement).value;
    const validated = typedNumber(value, 100);
    localRiskPercentage = value;
    tradeState.update((s) => ({
      ...s,
      riskPercentage: validated,
    }));
  }

  function handleRiskAmountInput(e: Event) {
    const value = (e.target as HTMLInputElement).value;
    const validated = typedNumber(value);
    localRiskAmount = value;
    tradeState.update((s) => ({
      ...s,
      riskAmount: validated,
    }));
  }


  async function handleFetchBalance() {
    /*
     * FEAT-0327 — the read seam. While paper mode is on, the account this
     * field sizes against is the simulated one.
     *
     * This asked the broker regardless of mode, so the calculator sized every
     * simulated trade against real money the simulated trade would never be
     * charged to: the risk percentage, the position size and the stop distance
     * were all computed from an account balance the fill had nothing to do
     * with. It also needs no credentials, and reaches no network.
     */
    const paper = paperAccountFeed();
    if (paper) {
      // BUG-0683 — an explicit read is the gesture that hands the field back
      // to the account, so whatever the trader typed stops being protected.
      userAccountSize = null;
      tradeState.update((s) => ({ ...s, accountSize: paper.balance() }));
      uiState.showFeedback("save");
      return;
    }

    if (!hasApiKeys) {
      uiState.showError("settings.missingApiKeys");
      return;
    }

    // BUG-0947 — one read fills this field and Market Activity alike.
    isFetchingBalance = true;
    const confirmed = await liveBalanceSync.refreshAndFollow();
    isFetchingBalance = false;
    // null: the account changed while reading, which is no failure to report.
    if (confirmed) uiState.showFeedback("save");
    else if (confirmed === false) {
      const e = liveBalanceSync.lastError;
      uiState.showError(
        mapApiErrorToLabel(e) ||
          (e instanceof Error ? e.message : "") ||
          $_("dashboard.portfolioInputs.fetchBalanceError"),
      );
    }
  }
</script>

<div class="mb-4">
  <h2 class="section-header">
    {$_("dashboard.portfolioInputs.header")}
  </h2>
  <div class="flex flex-nowrap items-end gap-2 justify-start w-full">
    <div class="flex-[1.5] min-w-0">
      <!-- The state sits in the label's line: a line of its own moved the layout. -->
      <div class="flex items-baseline justify-between gap-1 mb-1">
        <label
          for="account-size"
          class="text-[11px] font-medium text-[var(--text-secondary)] whitespace-nowrap truncate block min-w-0"
          title={$_("dashboard.portfolioInputs.accountSizeLabel")}
          >{$_("dashboard.portfolioInputs.accountSizeLabel")}</label
        >
        {#if unconfirmed || isManual}
          <span
            id="account-size-state"
            role="status"
            title={unconfirmed
              ? $_("dashboard.portfolioInputs.balanceUnconfirmed")
              : $_("dashboard.portfolioInputs.balanceManual")}
            class="text-[10px] leading-none text-[var(--text-secondary)] whitespace-nowrap shrink-0"
          >
            {unconfirmed
              ? $_("dashboard.portfolioInputs.balanceUnconfirmed")
              : $_("dashboard.portfolioInputs.balanceManual")}
          </span>
        {/if}
      </div>
      <div class="relative">
        <input
          id="account-size"
          name="accountSize"
          type="text"
          use:numberInput={{ shown: localAccountSize, maxDecimalPlaces: 4 }}
          use:enhancedInput={{
            step: 100,
            min: 0,
            hasAction: true,
          }}
          bind:value={localAccountSize}
          onfocus={() => (isAccountSizeFocused = true)}
          onblur={() => (isAccountSizeFocused = false)}
          oninput={handlers(
            handleAccountSizeInput,
            onboardingService.trackFirstInput,
          )}
          class="input-field w-full px-3 rounded-md text-sm"
          aria-describedby={unconfirmed || isManual ? "account-size-state" : undefined}
          placeholder={$_("dashboard.portfolioInputs.accountSizePlaceholder")}
        />
        <Button
          variant="ghost-muted"
          size="sm"
          extraClasses="price-fetch-btn absolute top-1/2 right-2 -translate-y-1/2 {isFetchingBalance
            ? 'animate-spin'
            : ''}"
          onClick={() => handleFetchBalance()}
          title={!hasApiKeys && !paperState.enabled
            ? $_("dashboard.alerts.noApiKeys")
            : paperState.enabled
              ? $_("dashboard.portfolioInputs.fetchBalanceTitlePaper")
              : $_("dashboard.portfolioInputs.fetchBalanceTitle")}
          disabled={isFetchingBalance || (!isConnected && !paperState.enabled)}
        >
          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21.5 2v6h-6M21.34 5.5A10 10 0 1 1 11.99 2.02"/></svg>
        </Button>
      </div>
    </div>

    <div class="flex-[0.75] min-w-0">
      <label
        for="risk-percentage"
        class="text-[11px] font-medium text-[var(--text-secondary)] whitespace-nowrap truncate block mb-1"
        title={$_("dashboard.portfolioInputs.riskPerTradeLabel")}
        >{$_("dashboard.portfolioInputs.riskPerTradeLabel")}</label
      >
      <div class="relative">
        <input
          id="risk-percentage"
          name="riskPercentage"
          type="text"
          use:numberInput={{ shown: localRiskPercentage,
            maxDecimalPlaces: 2,
            isPercentage: true,
            maxValue: 100,
            minValue: 0,
          }}
          use:enhancedInput={{
            step: 0.5,
            min: 0,
            max: 100,
          }}
          bind:value={localRiskPercentage}
          onfocus={() => (isRiskPercentageFocused = true)}
          onblur={() => (isRiskPercentageFocused = false)}
          oninput={handlers(
            handleRiskPercentageInput,
            onboardingService.trackFirstInput,
          )}
          class="input-field w-full px-3 rounded-md text-sm"
          placeholder={$_("dashboard.portfolioInputs.riskPerTradePlaceholder")}
          disabled={isRiskAmountLocked || isPositionSizeLocked}
        />
      </div>
    </div>

    <div class="flex-[1.0] min-w-0">
      <label
        for="risk-amount"
        class="text-[11px] font-medium text-[var(--text-secondary)] whitespace-nowrap truncate block mb-1"
        title={$_("dashboard.portfolioInputs.riskAmountLabel")}
        >{$_("dashboard.portfolioInputs.riskAmountLabel")}</label
      >
      <div class="relative">
        <input
          id="risk-amount"
          name="riskAmount"
          type="text"
          use:numberInput={{ shown: localRiskAmount, maxDecimalPlaces: 2 }}
          use:enhancedInput={{
            step: 10,
            min: 0,
            hasAction: true,
          }}
          bind:value={localRiskAmount}
          onfocus={() => (isRiskAmountFocused = true)}
          onblur={() => (isRiskAmountFocused = false)}
          oninput={handleRiskAmountInput}
          class="input-field w-full px-3 rounded-md text-sm"
          placeholder={$_("dashboard.portfolioInputs.riskAmountPlaceholder")}
          disabled={isPositionSizeLocked}
        />
        <!-- `btn-lock-icon` has no rule any more; it stays as the anchor the
             component test queries (FEAT-0612). -->
        <Button
          variant="ghost-muted"
          size="sm"
          extraClasses="btn-lock-icon absolute top-1/2 right-2 -translate-y-1/2"
          onClick={handleLockClick}
          title={$_("dashboard.portfolioInputs.toggleRiskAmountLockTitle")}
          disabled={isPositionSizeLocked}
        >
          {#if isRiskAmountLocked}
            <svg
              class="lock-icon-closed"
              xmlns="http://www.w3.org/2000/svg"
              width="16"
              height="16"
              fill="currentColor"
              viewBox="0 0 24 24"
              ><path
                d="M18 8h-1V6c0-2.76-2.24-5-5-5S7 3.24 7 6v2H6c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V10c0-1.1-.9-2-2-2zm-6 9c-1.1 0-2-.9-2-2s.9-2 2-2 2 .9 2 2-.9 2-2 2zm3.1-9H8.9V6c0-1.71 1.39-3.1 3.1-3.1s3.1 1.39 3.1 3.1v2z"
              /></svg
            >
          {:else}
            <svg
              class="lock-icon-open"
              xmlns="http://www.w3.org/2000/svg"
              width="16"
              height="16"
              fill="currentColor"
              viewBox="0 0 24 24"
              ><path
                d="M12 17c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zm6-9h-1V6c0-2.76-2.24-5-5-5S7 3.24 7 6v2H6c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V10c0-1.1-.9-2-2-2zm-4 0H8V6c0-2.21 1.79-4 4-4s4 1.79 4 4v2z"
              /></svg
            >
          {/if}
        </Button>
      </div>
    </div>
  </div>
</div>

<style>
  .input-field:focus {
    box-shadow: var(--shadow-card);
    border-color: var(--focus-ring-color);
    z-index: 10;
  }
</style>
