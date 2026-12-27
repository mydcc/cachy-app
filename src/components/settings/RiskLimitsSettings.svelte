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
  FEAT-0013 — risk limits and the kill switch.

  Everything here is Class A: it is written to this device's localStorage and
  never transmitted. The limits are enforced in the FEAT-0011 gate, not by
  this form — the inputs below only configure them.
-->

<script lang="ts">
  import { _, locale } from "../../locales/i18n";
  import { formatDecimalFixed } from "../../lib/i18n/formatDecimal";
  import { intlTagFor } from "../../lib/i18n/intlTag";
  import { Decimal } from "decimal.js";
  import { riskState, type RiskLimitInputs } from "../../stores/riskLimits.svelte";
  import { rmsService, utcDayStart } from "../../services/rmsService";
  import { modalState } from "../../stores/modal.svelte";
  import SettingsGrid from "./shared/SettingsGrid.svelte";
  import { journalState } from "../../stores/journal.svelte";
  import { confirmAndCloseAllPositions } from "../../stores/closeAllFlow";
  import Button from "../shared/Button.svelte";
  import InfoTip from "../shared/InfoTip.svelte";
  import Toggle from "../shared/Toggle.svelte";
  import { onMount } from "svelte";
  import { liveGridReadiness } from "../../services/alertEngine/liveGridReadiness";

  const config = $derived(riskState.killSwitchConfig);
  const scope = $derived(rmsService.killSwitchScope());

  // The same assessment the gate reads, recomputed with the journal. The
  // figure and the auto-engage decision never disagree with what a refusal
  // would measure.
  const assessment = $derived.by(() => {
    void journalState.entries.length;
    return rmsService.assessDailyLoss();
  });
  const realizedToday = $derived(assessment.loss);
  const realizedLoss = $derived(
    assessment.loss.isNegative() ? assessment.loss.abs() : new Decimal(0),
  );

  /*
   * A minute tick, so a Settings panel left open across 00:00 UTC stops
   * claiming yesterday's suppression and yesterday's reset time. The clock
   * is a `$state` cell rather than a bare `Date.now()` inside `$derived`,
   * because nothing would invalidate the derivation at midnight.
   */
  let clockNow = $state(Date.now());
  $effect(() => {
    const id = setInterval(() => {
      clockNow = Date.now();
    }, 60_000);
    return () => clearInterval(id);
  });

  const nextResetLocal = $derived.by(() => {
    const next = utcDayStart(clockNow) + 24 * 60 * 60 * 1000;
    return new Date(next).toLocaleString();
  });

  /*
   * The threshold field edits a draft, not the store (FEAT-0526 review).
   * Committing on every keystroke made "1000" pass through "1" — a value
   * below a real 300 USDT loss, which would arm the switch mid-typing and
   * then leave the trader with a released, day-suppressed switch. The store
   * is written on `change` only (blur or Enter); `input` just validates.
   */
  let autoEngageDraft = $state(riskState.killSwitchConfig.autoEngageDailyLossUsdt ?? "");
  let autoEngageRejected = $state(riskState.hasInvalidAutoEngageThreshold);

  const autoEngageThreshold = $derived(riskState.killSwitchAutoEngageLimit());
  const suppressedToday = $derived(
    riskState.killSwitchAutoEngageSuppressedFor === utcDayStart(clockNow),
  );
  const causeLabel = $derived(
    assessment.cause === null
      ? ""
      : $_(`settings.risk.killSwitch.autoEngage.cause.${assessment.cause}`),
  );

  // The status line names the real precondition instead of claiming the
  // switch is armed while the day cannot be measured, the threshold has
  // already been crossed, or the switch is engaged.
  const autoEngageStatus = $derived.by(() => {
    if (riskState.hasInvalidAutoEngageThreshold) {
      return $_("settings.risk.killSwitch.autoEngage.invalid");
    }
    if (autoEngageThreshold === null) return $_("settings.risk.killSwitch.autoEngage.off");
    if (riskState.isKillSwitchEngaged) {
      return $_("settings.risk.killSwitch.autoEngage.engaged");
    }
    if (suppressedToday) return $_("settings.risk.killSwitch.autoEngage.suppressedToday");
    if (!assessment.complete) {
      return $_("settings.risk.killSwitch.autoEngage.unmeasurable", {
        values: { cause: causeLabel },
      });
    }
    if (realizedLoss.gte(autoEngageThreshold)) {
      return $_("settings.risk.killSwitch.autoEngage.reached", {
        values: {
          threshold: fmt(autoEngageThreshold),
          loss: fmt(realizedLoss),
        },
      });
    }
    return $_("settings.risk.killSwitch.autoEngage.armed", {
      values: {
        threshold: fmt(autoEngageThreshold),
        loss: fmt(realizedLoss),
      },
    });
  });

  onMount(() => {
    // A threshold saved before today's loss crossed must arm on open, not
    // wait for an order that the trader may never place.
    rmsService.maybeAutoEngageKillSwitch();
  });

  const engagedSince = $derived(
    riskState.killSwitchEngagedAt === null
      ? null
      : new Date(riskState.killSwitchEngagedAt).toLocaleString(),
  );

  // FEAT-0998 — the loss and the threshold are written in the app's language.
  const intlTag = $derived(intlTagFor($locale));

  function fmt(value: Decimal): string {
    return formatDecimalFixed(value, 2, intlTag);
  }

  type DecimalLimitKey = Exclude<keyof RiskLimitInputs, "maxOpenPositions">;
  type LimitField = { key: DecimalLimitKey; label: string; hint: string; unit: string };

  // Derived so the labels follow a language switch while the panel is open.
  const fields: LimitField[] = $derived([
    {
      key: "maxPositionSizeUsdt",
      label: $_("settings.risk.maxPositionSize"),
      hint: $_("settings.risk.maxPositionSizeHint"),
      unit: "USDT",
    },
    {
      key: "maxPositionSizePercent",
      label: $_("settings.risk.maxPositionSizePercent"),
      hint: $_("settings.risk.maxPositionSizePercentHint"),
      unit: "%",
    },
    {
      key: "maxLeverage",
      label: $_("settings.risk.maxLeverage"),
      hint: $_("settings.risk.maxLeverageHint"),
      unit: "x",
    },
    {
      key: "maxLossPerTradeUsdt",
      label: $_("settings.risk.maxLossPerTrade"),
      hint: $_("settings.risk.maxLossPerTradeHint"),
      unit: "USDT",
    },
    {
      key: "maxDailyLossUsdt",
      label: $_("settings.risk.maxDailyLoss"),
      hint: $_("settings.risk.maxDailyLossHint"),
      unit: "USDT",
    },
  ]);

  // FEAT-0879 / ADR-0031 decision 6 — the budgets only a live grid reads.
  const liveGridFields: LimitField[] = $derived([
    {
      key: "maxLiveGridBudgetUsdt",
      label: $_("settings.risk.liveGrids.maxLiveGridBudget"),
      hint: $_("settings.risk.liveGrids.maxLiveGridBudgetHint"),
      unit: "USDT",
    },
    {
      key: "maxLiveGridsTotalBudgetUsdt",
      label: $_("settings.risk.liveGrids.maxLiveGridsTotalBudget"),
      hint: $_("settings.risk.liveGrids.maxLiveGridsTotalBudgetHint"),
      unit: "USDT",
    },
  ]);

  type MissingItem = { key: string; text: string };

  // Without a grid the check names only the setup: the opt-in and the
  // unset limits. Keyed by refusal, translated per item, so two refusals
  // can never collide on the same text.
  const liveGridMissing = $derived(
    liveGridReadiness(riskState.liveGridLimits()).flatMap((refusal): MissingItem[] =>
      refusal.code === "limit-unset"
        ? [{ key: refusal.limit, text: $_(`settings.risk.liveGrids.missing.${refusal.limit}`) }]
        : refusal.code === "live-grids-off"
          ? [{ key: refusal.code, text: $_("settings.risk.liveGrids.missing.off") }]
          : [],
    ),
  );

  function onLiveGridsToggle(event: Event) {
    riskState.setLiveGridsEnabled((event.currentTarget as HTMLInputElement).checked);
  }

  type RejectedKey = DecimalLimitKey | "maxOpenPositions";
  let rejected = $state<Partial<Record<RejectedKey, boolean>>>({});

  // Each field owns its own rejection: a rejected field keeps its error until
  // that field is edited again (and then only clears on success), so fixing
  // one limit never wipes the error message of another.
  function applyLimit(key: RejectedKey, value: string | null) {
    const ok =
      key === "maxOpenPositions"
        ? riskState.setLimit("maxOpenPositions", value)
        : riskState.setLimit(key, value);
    if (ok) {
      const { [key]: _cleared, ...rest } = rejected;
      rejected = rest;
    } else {
      rejected = { ...rejected, [key]: true };
    }
  }

  function onLimitInput(key: DecimalLimitKey, event: Event) {
    const value = (event.currentTarget as HTMLInputElement).value;
    // setLimit refuses anything that is not a non-negative number rather than
    // storing it — a typo must not silently switch a limit off.
    applyLimit(key, value === "" ? null : value);
  }

  // BUG-0557: the field distinguishes three states — empty (no limit),
  // a positive integer or explicit zero (a real ceiling), and anything
  // else, which is rejected inline without touching the stored limit.
  // Parsing is delegated to setLimit: the store is the single place that
  // decides what a count is, so the form cannot accept what the gate rejects.
  function onMaxPositionsInput(event: Event) {
    const trimmed = (event.currentTarget as HTMLInputElement).value.trim();
    applyLimit("maxOpenPositions", trimmed === "" ? null : trimmed);
  }

  async function engage() {
    // FEAT-0526: the confirmation is configurable, default on. Auto-engage
    // cannot prompt, so this only governs the manual button.
    if (config.confirmEngage) {
      const confirmed = await modalState.show(
        $_("settings.risk.killSwitch.engageConfirmTitle"),
        $_("settings.risk.killSwitch.engageConfirmMessage"),
        "confirm",
      );
      if (confirmed !== true) return;
    }
    riskState.engageKillSwitch();
  }

  function onKillSwitchToggle(
    key: "blockAdds" | "blockNonTpSlModifies" | "confirmEngage",
    event: Event,
  ) {
    const checked = (event.currentTarget as HTMLInputElement).checked;
    riskState.setKillSwitchOption(key, checked);
  }

  /** Validate without committing — the store is written on `change` only. */
  function thresholdIsValid(raw: string): boolean {
    if (raw.trim() === "") return true;
    try {
      const value = new Decimal(raw);
      return value.isFinite() && !value.isNaN() && value.gt(0);
    } catch {
      return false;
    }
  }

  function onAutoEngageInput(event: Event) {
    autoEngageDraft = (event.currentTarget as HTMLInputElement).value;
    autoEngageRejected = !thresholdIsValid(autoEngageDraft);
  }

  function onAutoEngageCommit() {
    const ok = riskState.setKillSwitchOption(
      "autoEngageDailyLossUsdt",
      autoEngageDraft.trim() === "" ? null : autoEngageDraft,
    );
    autoEngageRejected = !ok;
    // Saving a threshold today, when today is already over it, must arm now
    // rather than wait for an order that may never come. Only a committed
    // value is evaluated: a half-typed "1" of "1000" must not arm anything.
    if (ok) rmsService.maybeAutoEngageKillSwitch();
  }

  async function release() {
    const confirmed = await modalState.show(
      $_("settings.risk.killSwitch.confirmTitle"),
      $_("settings.risk.killSwitch.confirmMessage"),
      "confirm",
    );
    if (confirmed === true) {
      riskState.releaseKillSwitch({ confirmed: true });
    }
  }

  // BUG-1050 — per account can free an account the shared limit had blocked,
  // so only that direction asks first. The switch is bound to what is stored:
  // `Toggle` keeps its own state, which a declined confirmation has to undo.
  let perAccountDailyLoss = $derived(riskState.dailyLossScope === "perAccount");

  async function onDailyLossScopeToggle() {
    const wanted = perAccountDailyLoss;
    if (wanted) {
      perAccountDailyLoss = false;
      const confirmed = await modalState.show(
        $_("settings.risk.dailyLossScope.confirmTitle"),
        $_("settings.risk.dailyLossScope.confirmMessage"),
        "confirm",
      );
      if (confirmed !== true) return;
    }
    riskState.setDailyLossScope(wanted ? "perAccount" : "all");
    rmsService.maybeAutoEngageKillSwitch();
  }

  async function resetAll() {
    const confirmed = await modalState.show(
      $_("settings.risk.resetTitle"),
      $_("settings.risk.resetMessage"),
      "confirm",
    );
    if (confirmed === true) {
      riskState.resetLimits();
      rejected = {};
    }
  }

  /*
   * BUG-0513, variant c — the panic spot next to the kill switch. Same
   * shared flow as the positions panel button: one confirmation stating
   * count and total notional, then the flatten. Reachable while the kill
   * switch is engaged on purpose — see the sidebar's handler for why.
   */
  let closingAll = $state(false);
  let closeAllController: AbortController | null = null;

  $effect(() => {
    return () => {
      closeAllController?.abort("component-unmounted");
      closeAllController = null;
    };
  });

  async function closeAll() {
    if (closingAll) return;
    closingAll = true;
    const controller = new AbortController();
    closeAllController = controller;
    try {
      await confirmAndCloseAllPositions(undefined, { signal: controller.signal });
    } finally {
      if (closeAllController === controller) closeAllController = null;
      closingAll = false;
    }
  }

  function cancelCloseAll() {
    closeAllController?.abort("user-cancelled");
  }
</script>

{#snippet limitField(field: LimitField)}
  <div class="field-group" data-setting-id={`trading.risk.${field.key}`}>
    <div class="flex items-center gap-1.5">
      <label for={`risk-${field.key}`}>{field.label}</label>
      <InfoTip text={field.hint} />
    </div>
    <div class="flex items-center gap-2">
      <input
        id={`risk-${field.key}`}
        type="text"
        inputmode="decimal"
        class="input-field w-full min-w-0"
        class:border-danger={rejected[field.key] === true}
        aria-invalid={rejected[field.key] === true}
        aria-describedby={rejected[field.key] === true
          ? `risk-${field.key}-error`
          : undefined}
        placeholder={$_("settings.risk.notConfigured")}
        value={riskState.limits[field.key] ?? ""}
        oninput={(e) => onLimitInput(field.key, e)}
      />
      <span class="text-[11px] text-[var(--text-secondary)] w-10 shrink-0"
        >{field.unit}</span
      >
    </div>
    {#if rejected[field.key] === true}
      <p
        id={`risk-${field.key}-error`}
        role="alert"
        class="text-[10px] font-semibold text-[var(--danger-ink)]"
      >
        {$_("settings.risk.invalidValue")}
      </p>
    {/if}
  </div>
{/snippet}

<div class="space-y-6">
  <!-- Kill switch -->
  <section class="settings-section" data-setting-id="trading.risk.killSwitch">
    <div class="flex items-center gap-1.5 mb-3">
      <h3 class="section-title">{$_("settings.risk.killSwitch.title")}</h3>
      <InfoTip text={$_("settings.risk.killSwitch.description")} />
    </div>

    <div
      class="rounded-xl border p-4 {riskState.isKillSwitchEngaged
        ? 'bg-[var(--btn-danger-bg)] text-[var(--btn-danger-text)] border-[var(--btn-danger-bg)]'
        : 'bg-[var(--bg-secondary)] border-[var(--border-color)]'}"
    >
      <p class="text-sm font-semibold">
        {riskState.isKillSwitchEngaged
          ? $_("settings.risk.killSwitch.engaged")
          : $_("settings.risk.killSwitch.disengaged")}
      </p>

      <!--
        FEAT-0526: derived from `killSwitchScope()`, the same predicate the
        gate consults, so a toggle cannot leave the text describing the old
        rule. Permitted cases are stated, not merely omitted.
      -->
      <p class="mt-3 text-[11px] font-semibold {riskState.isKillSwitchEngaged
        ? 'text-[var(--btn-danger-text)]'
        : 'text-[var(--text-secondary)]'}">
        {$_("settings.risk.killSwitch.scopeCaption")}
      </p>
      <ul class="mt-1 space-y-1 text-[11px] {riskState.isKillSwitchEngaged
        ? 'text-[var(--btn-danger-text)]'
        : 'text-[var(--text-secondary)]'}">
        <li>{$_("settings.risk.killSwitch.scope.opensBlocked")}</li>
        <li>
          {scope.addsBlocked
            ? $_("settings.risk.killSwitch.scope.addsBlocked")
            : $_("settings.risk.killSwitch.scope.addsPermitted")}
        </li>
        <li>
          {scope.nonTpSlModifiesBlocked
            ? $_("settings.risk.killSwitch.scope.modifiesBlocked")
            : $_("settings.risk.killSwitch.scope.modifiesPermitted")}
        </li>
        <li>{$_("settings.risk.killSwitch.scope.alwaysPermitted")}</li>
      </ul>

      {#if engagedSince}
        <p class="text-[11px] mt-2">
          {$_("settings.risk.killSwitch.engagedSince", {
            values: { time: engagedSince },
          })}
        </p>
      {/if}

      {#if riskState.persistFailed}
        <p class="text-[11px] mt-2 font-semibold {riskState.isKillSwitchEngaged
          ? 'text-[var(--btn-danger-text)]'
          : 'text-[var(--danger-ink)]'}">
          {$_("settings.risk.persistFailed")}
        </p>
      {/if}

      <div class="mt-4 space-y-3 border-t border-[var(--border-color)] pt-3">
        <p class="text-xs font-semibold">
          {$_("settings.risk.killSwitch.configTitle")}
        </p>

        <div class="flex items-start justify-between gap-3" data-setting-id="trading.risk.killSwitch.blockAdds">
          <div class="flex items-start gap-1.5">
            <label class="cursor-pointer" for="kill-switch-block-adds">
              <span class="text-xs font-semibold">
                {$_("settings.risk.killSwitch.blockAdds.label")}
              </span>
            </label>
            <InfoTip text={$_("settings.risk.killSwitch.blockAdds.hint")} />
          </div>
          <Toggle
            id="kill-switch-block-adds"
            checked={config.blockAdds}
            onchange={(e) => onKillSwitchToggle("blockAdds", e)}
          />
        </div>

        <div class="flex items-start justify-between gap-3" data-setting-id="trading.risk.killSwitch.blockModifies">
          <div class="flex items-start gap-1.5">
            <label class="cursor-pointer" for="kill-switch-block-modifies">
              <span class="text-xs font-semibold">
                {$_("settings.risk.killSwitch.blockModifies.label")}
              </span>
            </label>
            <InfoTip text={$_("settings.risk.killSwitch.blockModifies.hint")} />
          </div>
          <Toggle
            id="kill-switch-block-modifies"
            checked={config.blockNonTpSlModifies}
            onchange={(e) => onKillSwitchToggle("blockNonTpSlModifies", e)}
          />
        </div>

        <div class="flex items-start justify-between gap-3" data-setting-id="trading.risk.killSwitch.confirmEngage">
          <div class="flex flex-col gap-0.5">
            <label class="cursor-pointer" for="kill-switch-confirm-engage">
              <span class="text-xs font-semibold">
                {$_("settings.risk.killSwitch.confirmEngage.label")}
              </span>
            </label>
            <p class="text-[10px] text-[var(--text-secondary)]">
              {$_("settings.risk.killSwitch.confirmEngage.hint")}
            </p>
          </div>
          <Toggle
            id="kill-switch-confirm-engage"
            checked={config.confirmEngage}
            onchange={(e) => onKillSwitchToggle("confirmEngage", e)}
          />
        </div>

        <div class="field-group" data-setting-id="trading.risk.killSwitch.autoEngage">
          <div class="flex items-center gap-1.5">
            <label for="kill-switch-auto-engage"
              >{$_("settings.risk.killSwitch.autoEngage.label")}</label
            >
            <InfoTip text={$_("settings.risk.killSwitch.autoEngage.hint")} />
          </div>
          <div class="flex items-center gap-2">
            <input
              id="kill-switch-auto-engage"
              type="text"
              inputmode="decimal"
              class="input-field w-full min-w-0"
              class:border-danger={autoEngageRejected}
              aria-invalid={autoEngageRejected}
              placeholder={$_("settings.risk.killSwitch.autoEngage.off")}
              value={autoEngageDraft}
              oninput={onAutoEngageInput}
              onchange={onAutoEngageCommit}
            />
            <span class="text-[11px] text-[var(--text-secondary)] w-10 shrink-0"
              >USDT</span
            >
          </div>
          {#if autoEngageRejected}
            <p
              role="alert"
              class="text-[10px] font-semibold text-[var(--danger-ink)]"
            >
              {$_("settings.risk.killSwitch.autoEngage.invalid")}
            </p>
          {/if}
          <p class="text-[10px] text-[var(--text-secondary)]">
            {autoEngageStatus}
          </p>
        </div>
      </div>

      <div class="mt-3">
        {#if riskState.isKillSwitchEngaged}
          <Button
            id="risk-release-kill-switch"
            variant="outline"
            size="sm"
            onClick={release}
          >
            {$_("settings.risk.killSwitch.release")}
          </Button>
        {:else}
          <Button
            id="risk-engage-kill-switch"
            variant="danger"
            size="sm"
            onClick={engage}
          >
            {$_("settings.risk.killSwitch.engage")}
          </Button>
        {/if}
      </div>
    </div>
  </section>

  <!-- Daily loss status -->
  <section class="settings-section" data-setting-id="trading.risk.closeAll">
    <div class="flex items-center gap-1.5 mb-3">
      <h3 class="section-title">{$_("settings.risk.closeAll.title")}</h3>
      <InfoTip text={$_("settings.risk.closeAll.description")} />
    </div>
    <div
      class="rounded-xl border border-[var(--danger-ink)] bg-[var(--bg-secondary)] p-4"
    >
      <p class="text-[11px] mt-1 text-[var(--text-secondary)]">
        {$_("settings.risk.closeAll.descriptionShort")}
      </p>
      <div class="mt-3 flex items-center gap-2">
        <Button
          id="risk-close-all-positions"
          variant="danger"
          size="sm"
          disabled={closingAll}
          onClick={closeAll}
        >
          {$_("settings.risk.closeAll.button")}
        </Button>
        {#if closingAll}
          <Button
            id="risk-cancel-close-all"
            variant="outline"
            size="sm"
            onClick={cancelCloseAll}
          >
            {$_("common.cancel")}
          </Button>
        {/if}
      </div>
    </div>
  </section>

  <!-- Daily loss status -->
  <section class="settings-section">
    <h3 class="section-title mb-3">{$_("settings.risk.dailyStatusTitle")}</h3>
    <div
      class="rounded-xl border border-[var(--border-color)] bg-[var(--bg-secondary)] p-4"
    >
      <p class="text-sm">
        {$_("settings.risk.realizedToday", {
          values: { amount: fmt(realizedToday) },
        })}
      </p>
      <p class="text-[11px] mt-1 text-[var(--text-secondary)]">
        {$_("settings.risk.resetBoundary", {
          values: { local: nextResetLocal },
        })}
      </p>
      <p class="text-[11px] mt-1 text-[var(--text-secondary)]">
        {$_("settings.risk.paperExcluded")}
      </p>
      {#if assessment.removedAccount}
        <p class="text-[11px] mt-1 text-[var(--danger-ink)]" role="status">
          {$_("settings.risk.dailyLossScope.removedAccount")}
        </p>
      {/if}
    </div>
  </section>

  <!-- Limits -->
  <section class="settings-section" data-setting-id="trading.risk.limits">
    <div class="flex items-center gap-1.5 mb-3">
      <h3 class="section-title">{$_("settings.risk.limitsTitle")}</h3>
      <InfoTip text={$_("settings.risk.limitsDescription")} />
    </div>

    <SettingsGrid gap="gap-4">
      {#each fields as field (field.key)}
        {@render limitField(field)}
      {/each}

      <div class="field-group" data-setting-id="trading.risk.maxOpenPositions">
        <div class="flex items-center gap-1.5">
          <label for="risk-maxOpenPositions"
            >{$_("settings.risk.maxOpenPositions")}</label
          >
          <InfoTip text={$_("settings.risk.maxOpenPositionsHint")} />
        </div>
        <div class="flex items-center gap-2">
          <input
            id="risk-maxOpenPositions"
            type="text"
            inputmode="numeric"
            class="input-field w-full min-w-0"
            class:border-danger={rejected.maxOpenPositions === true ||
              riskState.hasInvalidMaxOpenPositions}
            aria-invalid={rejected.maxOpenPositions === true ||
              riskState.hasInvalidMaxOpenPositions}
            aria-describedby={rejected.maxOpenPositions === true
              ? "risk-maxOpenPositions-error"
              : riskState.hasInvalidMaxOpenPositions
                ? "risk-maxOpenPositions-stored-error"
                : undefined}
            placeholder={$_("settings.risk.notConfigured")}
            value={riskState.maxOpenPositionsInputValue}
            oninput={onMaxPositionsInput}
          />
          <span class="text-[11px] text-[var(--text-secondary)] w-10 shrink-0"></span>
        </div>
        {#if riskState.hasInvalidMaxOpenPositions}
          <p
            id="risk-maxOpenPositions-stored-error"
            role="alert"
            class="text-[10px] font-semibold text-[var(--danger-ink)]"
          >
            {$_("settings.risk.invalidStoredMaxOpenPositions")}
          </p>
        {/if}
        {#if rejected.maxOpenPositions}
          <p
            id="risk-maxOpenPositions-error"
            role="alert"
            class="text-[10px] font-semibold text-[var(--danger-ink)]"
          >
            {$_("settings.risk.invalidMaxOpenPositions")}
          </p>
        {/if}
      </div>
    </SettingsGrid>

    <div class="flex items-start justify-between gap-3 mt-4" data-setting-id="trading.risk.dailyLossScope">
      <div class="flex items-start gap-1.5">
        <label class="cursor-pointer text-xs font-semibold" for="risk-dailyLossScope">
          {$_("settings.risk.dailyLossScope.label")}
        </label>
        <InfoTip text={$_("settings.risk.dailyLossScope.hint")} />
      </div>
      <Toggle
        id="risk-dailyLossScope"
        bind:checked={perAccountDailyLoss}
        onchange={onDailyLossScopeToggle}
      />
    </div>

    <p class="text-[11px] mt-3 text-[var(--text-secondary)]">
      {$_("settings.risk.limitsClosingNote")}
    </p>

    <Button
      id="risk-reset-limits"
      variant="outline"
      size="sm"
      extraClasses="mt-4"
      onClick={resetAll}
    >
      {$_("settings.risk.resetLimits")}
    </Button>
  </section>

  <!-- FEAT-0879 — what a live grid needs before it may start (ADR-0031). -->
  <section class="settings-section">
    <div class="flex items-center gap-1.5 mb-3" data-setting-id="trading.risk.liveGrids">
      <h3 class="section-title">{$_("settings.risk.liveGrids.title")}</h3>
      <InfoTip text={$_("settings.risk.liveGrids.description")} />
    </div>

    <div class="flex items-start justify-between gap-3 mb-4" data-setting-id="trading.risk.liveGridsEnabled">
      <div class="flex items-start gap-1.5">
        <label class="cursor-pointer text-xs font-semibold" for="risk-liveGridsEnabled">
          {$_("settings.risk.liveGrids.enabled")}
        </label>
        <InfoTip text={$_("settings.risk.liveGrids.enabledHint")} />
      </div>
      <Toggle
        id="risk-liveGridsEnabled"
        checked={riskState.liveGridsEnabled}
        onchange={onLiveGridsToggle}
      />
    </div>

    <SettingsGrid gap="gap-4">
      {#each liveGridFields as field (field.key)}
        {@render limitField(field)}
      {/each}
    </SettingsGrid>

    {#if liveGridMissing.length > 0}
      <div class="mt-4" data-testid="live-grid-missing">
        <p class="text-[11px] font-semibold text-[var(--text-secondary)]">
          {$_("settings.risk.liveGrids.missingTitle")}
        </p>
        <ul class="mt-1 list-disc pl-5 text-[11px] text-[var(--text-secondary)]">
          {#each liveGridMissing as reason (reason.key)}
            <li>{reason.text}</li>
          {/each}
        </ul>
      </div>
    {:else}
      <p class="mt-4 text-[11px] font-semibold text-[var(--success-ink)]">
        {$_("settings.risk.liveGrids.ready")}
      </p>
    {/if}

    <p class="text-[11px] mt-3 text-[var(--text-secondary)]">
      {$_("settings.risk.liveGrids.howToStart")}
    </p>
  </section>
</div>

<style>
  /* Svelte's scoped styles do not cross a component boundary, so the shapes
     TradingTab defines for its own fields are restated here rather than
     inherited. Same values, so the sub-tab does not look grafted on. */
  .section-title {
    font-size: var(--text-sm);
    font-weight: var(--font-bold);
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--text-secondary);
  }
  .field-group {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }
  .field-group label {
    font-size: var(--text-xs);
    font-weight: var(--font-semibold);
    color: var(--text-secondary);
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }
  .input-field {
    background-color: var(--bg-secondary);
    /* border is supplied by the global .input-field rule (--input-border-color) */
    border-radius: var(--radius-lg);
    padding: var(--space-2) var(--space-3);
    font-size: var(--text-sm);
    color: var(--text-primary);
    outline: none;
  }
  .border-danger {
    border-color: var(--danger-ink);
  }
</style>
