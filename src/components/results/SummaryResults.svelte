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
  import { icons } from "../../lib/constants";
  import Tooltip from "../shared/Tooltip.svelte";
  import Button from "../shared/Button.svelte";
  import { _ } from "../../locales/i18n";
  import { trackCustomEvent } from "../../services/trackingService";
  import { groupThousands } from "../../lib/i18n/formatDecimal";

  interface Props {
    isPositionSizeLocked: boolean;
    showCopyFeedback: boolean;
    positionSize: string;
    netLoss: string;
    requiredMargin: string;
    entryFee: string;
    liquidationPrice: string;
    breakEvenPrice: string;
    isMarginExceeded?: boolean;
    oncopy?: () => void;
    ontogglelock?: () => void;
  }

  let {
    isPositionSizeLocked,
    showCopyFeedback,
    positionSize,
    netLoss,
    requiredMargin,
    entryFee,
    liquidationPrice,
    breakEvenPrice,
    isMarginExceeded = false,
    oncopy,
    ontogglelock
  }: Props = $props();

  function handleCopy() {
    trackCustomEvent("Result", "Copy", "PositionSize");
    navigator.clipboard.writeText(positionSize);
    oncopy?.();
  }

  function handleToggleLock() {
    trackCustomEvent(
      "Result",
      "ToggleLock",
      !isPositionSizeLocked ? "On" : "Off"
    );
    ontogglelock?.();
  }
</script>

<div class="result-group">
  <h2 class="section-header">{$_("dashboard.summaryResults.header")}</h2>
  <div class="result-item">
    <div class="result-label">
      <Tooltip text={$_("dashboard.summaryResults.positionSizeTooltip")}>
        <span>{$_("dashboard.summaryResults.positionSizeLabel")}</span>
      </Tooltip>
      <Button
        id="lock-position-size-btn"
        variant="ghost-muted"
        size="sm"
        extraClasses="copy-btn ml-2"
        title={$_("dashboard.summaryResults.lockPositionSizeTitle")}
        ariaLabel={$_("dashboard.summaryResults.lockPositionSizeAriaLabel")}
        onClick={handleToggleLock}
      >
        {#if isPositionSizeLocked}
          {@html icons.lockClosed}
        {:else}
          {@html icons.lockOpen}
        {/if}
      </Button>
      <Button
        id="copy-btn"
        variant="ghost-muted"
        size="sm"
        extraClasses="copy-btn"
        ariaLabel={$_("dashboard.summaryResults.copyPositionSizeAriaLabel")}
        onClick={handleCopy}
      >
        {@html icons.copy}
      </Button>
      {#if showCopyFeedback}<span
          id="copy-feedback"
          class="copy-feedback visible"
          >{$_("dashboard.summaryResults.copiedFeedback")}</span
        >{/if}
    </div>
    <span
      id="positionSize"
      class="result-value text-lg"
      style:color={isMarginExceeded
        ? "var(--danger-ink)"
        : "var(--success-ink)"}>{groupThousands(positionSize)}</span
    >
  </div>
  {#if isMarginExceeded}
    <div
      class="result-item"
      style="justify-content: center; margin-bottom: var(--space-2);"
    >
      <span class="text-sm font-bold" style="color: var(--danger-ink);"
        >{$_("dashboard.summaryResults.insufficientBalance")}</span
      >
    </div>
  {/if}
  <div class="result-item">
    <div class="result-label">
      <Tooltip text={$_("dashboard.summaryResults.maxNetLossTooltip")}>
        <span>{$_("dashboard.summaryResults.maxNetLossLabel")}</span>
      </Tooltip>
    </div>
    <span id="netLoss" class="result-value" style:color="var(--danger-ink)"
      >{groupThousands(netLoss)}</span
    >
  </div>
  <div class="result-item">
    <div class="result-label">
      <Tooltip text={$_("dashboard.summaryResults.requiredMarginTooltip")}>
        <span>{$_("dashboard.summaryResults.requiredMarginLabel")}</span>
      </Tooltip>
    </div>
    <span
      id="requiredMargin"
      class="result-value"
      style:color={isMarginExceeded ? "var(--danger-ink)" : ""}
      >{groupThousands(requiredMargin)}</span
    >
  </div>
  <div class="result-item">
    <div class="result-label">
      <Tooltip text={$_("dashboard.summaryResults.entryFeeTooltip")}>
        <span>{$_("dashboard.summaryResults.entryFeeLabel")}</span>
      </Tooltip>
    </div>
    <span id="entryFee" class="result-value">{groupThousands(entryFee)}</span>
  </div>
  <div class="result-item">
    <span class="result-label">
      <Tooltip text={$_("dashboard.summaryResults.estimatedLiquidationPriceTooltip")}>
        <span>{$_("dashboard.summaryResults.estimatedLiquidationPriceLabel")}</span>
      </Tooltip>
    </span>
    <span id="liquidationPrice" class="result-value">{groupThousands(liquidationPrice)}</span>
  </div>
  <div class="result-item">
    <span class="result-label">
      <Tooltip text={$_("dashboard.summaryResults.breakEvenPriceTooltip")}>
        <span>{$_("dashboard.summaryResults.breakEvenPriceLabel")}</span>
      </Tooltip>
    </span>
    <span
      id="breakEvenPrice"
      class="result-value"
      style:color="var(--warning-ink)">{groupThousands(breakEvenPrice)}</span
    >
  </div>
</div>
