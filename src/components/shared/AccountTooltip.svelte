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
  import { formatDecimalDynamic, formatDecimalFixed } from "../../lib/i18n/formatDecimal";
  import { intlTagFor } from "../../lib/i18n/intlTag";
  import { _, locale } from "../../locales/i18n";
  // FEAT-0998 - figures are written in the app's language.
  const intlTag = $derived(intlTagFor($locale));
  import { Decimal } from "decimal.js";

  type FinancialValue = number | string | Decimal;

  interface AccountData {
    /** `null` = the account has not been read yet; render a dash, never zero. */
    available?: FinancialValue | null;
    margin?: FinancialValue | null;
    marginCoin?: string;
    frozen?: FinancialValue | null;
    transfer?: FinancialValue;
    bonus?: FinancialValue;
    positionMode?: string;
    crossUnrealizedPNL?: FinancialValue;
    isolationUnrealizedPNL?: FinancialValue;
    totalUnrealizedPnL?: FinancialValue;
    isolationFrozen?: FinancialValue;
    crossFrozen?: FinancialValue;
    expMoney?: FinancialValue;
  }

  interface Props {
    account: AccountData;
    /** BUG-1020: the account no longer backs these figures. */
    outdated?: boolean;
  }

  let { account, outdated = false }: Props = $props();

  // The disclosure must tell the same truth as the balance row above it: a
  // pending read is a dash, not a zero — and no green health bar for it.
  const pending = $derived(account.available === null || account.available === undefined);

  let equity = $derived(
    pending
      ? null
      : new Decimal(account.available || 0)
          .plus(new Decimal(account.margin || 0))
          .plus(new Decimal(account.frozen || 0))
          .plus(new Decimal(account.totalUnrealizedPnL || 0))
  );

  let walletBalance = $derived(
    pending
      ? null
      : new Decimal(account.available || 0)
          .plus(new Decimal(account.margin || 0))
          .plus(new Decimal(account.frozen || 0))
  );

  // Prevent division by zero; `null` while the account is unread.
  let marginLevel = $derived(
    !pending && equity && equity.gt(0)
      ? new Decimal(account.margin || 0).div(equity).times(100).toNumber()
      : null
  );

  function getHealthColor(level: number) {
    if (level < 50) return "var(--success-ink)";
    if (level < 80) return "var(--warning-ink)";
    return "var(--danger-ink)";
  }

  let healthColor = $derived(getHealthColor(marginLevel ?? 0));
  let barWidth = $derived(Math.min(Math.max(marginLevel ?? 0, 0), 100));
</script>

<div
  class="bg-[var(--bg-tertiary)] border border-[var(--border-color)] shadow-xl rounded-lg p-3 text-xs text-[var(--text-primary)] w-[260px] pointer-events-auto z-50"
>
  {#if outdated}
    <p class="mb-2 text-[var(--warning-ink)]" data-testid="account-details-outdated">
      {$_("dashboard.account.listsOutdated")}
    </p>
  {/if}
  <!-- Header: Equity -->
  <div class="flex flex-col mb-2 border-b border-[var(--border-color)] pb-2">
    <div class="flex justify-between items-center mb-1">
      <span class="font-bold text-sm"
        >{$_("dashboard.account.totalEquity")}</span
      >
      <span class="font-bold text-sm"
        >{formatDecimalDynamic(equity, 2, intlTag)} {account.marginCoin || "USDT"}</span
      >
    </div>

    <!-- Health Bar: omitted while the account is unread, so it cannot claim 0 % risk. -->
    {#if !pending}
      <div
        class="w-full h-1.5 bg-[var(--bg-primary)] rounded-full overflow-hidden mt-1 relative group"
      >
        <div
          class="h-full transition-all duration-300 rounded-full"
          style="width: {barWidth}%; background-color: {healthColor};"
></div>
      </div>
      <div
        class="flex justify-between mt-1 text-[10px] text-[var(--text-secondary)]"
      >
        <span>{$_("dashboard.account.marginLevel")}</span>
        <span style="color: {healthColor}">{formatDecimalFixed(new Decimal(marginLevel ?? 0), 1, intlTag)}%</span>
      </div>
    {/if}
  </div>

  <!-- Details Grid -->
  <div class="grid grid-cols-1 gap-1">
    <div class="flex justify-between">
      <span class="text-[var(--text-secondary)]"
        >{$_("dashboard.account.walletBalance")}:</span
      >
      <span>{formatDecimalDynamic(walletBalance, 2, intlTag)}</span>
    </div>

    <div
      class="pl-2 border-l-2 border-[var(--border-primary)] ml-1 flex flex-col gap-0.5 my-1"
    >
      <div class="flex justify-between">
        <span class="text-[var(--text-secondary)] text-[10px]"
          >{$_("dashboard.account.transferable")}:</span
        >
        <span class="text-[10px]">{pending ? "-" : formatDecimalDynamic(account.transfer, 4, intlTag)}</span
        >
      </div>
      <div class="flex justify-between">
        <span class="text-[var(--text-secondary)] text-[10px]"
          >{$_("dashboard.account.bonus")}:</span
        >
        <span class="text-[10px]">{pending ? "-" : formatDecimalDynamic(account.bonus, 4, intlTag)}</span>
      </div>
      <div class="flex justify-between">
        <span class="text-[var(--text-secondary)] text-[10px]"
          >{$_("dashboard.account.frozen")}:</span
        >
        <span class="text-[10px]">{pending ? "-" : formatDecimalDynamic(account.frozen, 4, intlTag)}</span>
      </div>
    </div>

    <div
      class="flex justify-between pt-1 border-t border-[var(--border-color)]"
    >
      <span class="text-[var(--text-secondary)]"
        >{$_("dashboard.account.mode")}:</span
      >
      <span class="capitalize">{account.positionMode || "-"}</span>
    </div>

    <div class="flex justify-between">
      <span class="text-[var(--text-secondary)]"
        >{$_("dashboard.account.crossPnl")}:</span
      >
      <span
        class:text-[var(--success-ink)]={new Decimal(account.crossUnrealizedPNL || 0).gt(0)}
        class:text-[var(--danger-ink)]={new Decimal(account.crossUnrealizedPNL || 0).lt(0)}
        aria-live="off"
      >
        <!-- Ticking PnL should have aria-live="off" to prevent overwhelming screen reader users -->
        {formatDecimalDynamic(account.crossUnrealizedPNL, 4, intlTag)}
      </span>
    </div>
    {#if !new Decimal(account.isolationUnrealizedPNL || 0).isZero()}
      <div class="flex justify-between">
        <span class="text-[var(--text-secondary)]"
          >{$_("dashboard.account.isoPnl")}:</span
        >
        <span
          class:text-[var(--success-ink)]={new Decimal(account.isolationUnrealizedPNL || 0).gt(0)}
          class:text-[var(--danger-ink)]={new Decimal(account.isolationUnrealizedPNL || 0).lt(0)}
          aria-live="off"
        >
          <!-- Ticking PnL should have aria-live="off" to prevent overwhelming screen reader users -->
          {formatDecimalDynamic(account.isolationUnrealizedPNL, 4, intlTag)}
        </span>
      </div>
    {/if}

    <!-- Wallet-channel-only fields: undefined until the first WS push, so
         each renders only once real data has arrived rather than showing a
         misleading 0. -->
    {#if account.isolationFrozen !== undefined}
      <div class="flex justify-between">
        <span class="text-[var(--text-secondary)]"
          >{$_("dashboard.account.isolationFrozen")}:</span
        >
        <span>{formatDecimalDynamic(account.isolationFrozen, 4, intlTag)}</span>
      </div>
    {/if}
    {#if account.crossFrozen !== undefined}
      <div class="flex justify-between">
        <span class="text-[var(--text-secondary)]"
          >{$_("dashboard.account.crossFrozen")}:</span
        >
        <span>{formatDecimalDynamic(account.crossFrozen, 4, intlTag)}</span>
      </div>
    {/if}
    {#if account.expMoney !== undefined && !new Decimal(account.expMoney || 0).isZero()}
      <div class="flex justify-between">
        <span class="text-[var(--text-secondary)]"
          >{$_("dashboard.account.expMoney")}:</span
        >
        <span>{formatDecimalDynamic(account.expMoney, 4, intlTag)}</span>
      </div>
    {/if}
  </div>
</div>
