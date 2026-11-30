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
  FEAT-0844 — section ③ Trade on an alert: the order a bot would add, and the
  press that turns the open alert into one.

  An alert never trades (ADR-0020). A bot is the same signal with an order
  attached, so turning one into the other is `promoteAlertToBot`: the alert
  stays exactly as it is, and a new, disarmed bot is written beside it. The
  desk's promote popover does the same from a dropdown of every alert; here
  the source is the alert on screen.

  Promotion reads the *store*, not the form. It is therefore only offered
  while the draft is the stored alert, as `storedAs` and its fingerprint say: a new
  draft has nothing stored, an edited one would be promoted as last armed,
  and a drawing alert would lose its line — the bot gets a new id the drawing
  ledger does not know. Each of those says why in visible text instead of a
  disabled button with a tooltip.
-->

<script lang="ts">
    import { _ } from "../../../locales/i18n";
    import { alertPanelState } from "../../../stores/alertPanel.svelte";
    import { alertState } from "../../../stores/alerts.svelte";
    import { uiState } from "../../../stores/ui.svelte";
    import { logger } from "../../../services/logger";
    import { promoteAlertToBot } from "../../../services/alertEngine/promoteAlert";
    import { isRuleRefusedError } from "../../../lib/rules/ruleSchema";
    import { draftFingerprint } from "../../../lib/alerts/draftFingerprint";
    import { openAutomationDesk } from "../../../lib/alerts/openAutomationDesk";
    import type { OrderIntent, RuleDocument, SizeBasis } from "../../../lib/rules/types";
    import type { TranslationKey } from "../../../locales/schema";
    import InspectorSection from "./InspectorSection.svelte";
    import Segmented from "./Segmented.svelte";

    const SIZE_BASES: readonly SizeBasis[] = [
        "percent_of_equity",
        "percent_risk",
        "base_quantity",
        "quote_notional",
    ];

    /** Why the open draft cannot be promoted, or `null` when it can. */
    type Block = "new" | "edited" | "drawing";

    let side = $state<"buy" | "sell">("buy");
    let sizeBasis = $state<SizeBasis>("percent_of_equity");
    let size = $state("1");
    let stopDistance = $state("");

    /** What the core or the store said about the last press. */
    let refusal = $state<{ key: string; field: string } | null>(null);

    /**
     * The alert a bot was just made from, with the fingerprint it had. Pressing
     * again would write a second bot, so the button stays done until the draft
     * becomes a different alert.
     */
    let promoted = $state<{ id: string; fingerprint: string } | null>(null);

    let fingerprint = $derived(
        draftFingerprint($state.snapshot(alertPanelState.draft) as RuleDocument),
    );

    let block = $derived.by<Block | null>(() => {
        if (alertPanelState.drawingDraft) return "drawing";
        const stored = alertPanelState.storedAs;
        if (!stored) return "new";
        return stored.fingerprint === fingerprint ? null : "edited";
    });

    let done = $derived(
        promoted !== null &&
            promoted.id === alertPanelState.storedAs?.id &&
            promoted.fingerprint === fingerprint,
    );

    const BLOCK_KEYS: Record<Block, TranslationKey> = {
        new: "dashboard.alerts.inspector.trade.blockedNew",
        edited: "dashboard.alerts.inspector.trade.blockedEdited",
        drawing: "dashboard.alerts.inspector.trade.blockedDrawing",
    };

    function promote(): void {
        refusal = null;
        const stored = alertPanelState.storedAs;
        if (block !== null || !stored || done) return;
        if (!stopDistance.trim()) {
            refusal = { key: "settings.automation.stopRequired", field: "stop" };
            return;
        }
        const order: OrderIntent = {
            side,
            size_basis: sizeBasis,
            size: size.trim(),
            stop: { basis: "percent_of_entry", distance: stopDistance.trim() },
        };
        let bot: RuleDocument;
        try {
            bot = promoteAlertToBot(stored.id, order).bot;
        } catch (e) {
            // The core names the field it refused; the first is the one to act on.
            if (isRuleRefusedError(e)) {
                const first = e.refusals[0];
                refusal = { key: first?.i18n_key ?? e.translationKey, field: first?.field ?? "" };
                return;
            }
            // A vanished alert or an unreadable store each carry their own key,
            // and each says more than a generic failure would.
            const keyed = (e as { translationKey?: unknown }).translationKey;
            if (typeof keyed === "string") {
                refusal = { key: keyed, field: "" };
                return;
            }
            logger.error("alerts", "[Automation] Promoting the open alert failed", e);
            refusal = { key: "settings.automation.promoteFailed", field: "" };
            return;
        }

        promoted = { id: stored.id, fingerprint };
        // The desk derives its lists from the store, which is not reactive.
        alertState.rulesVersion += 1;
        uiState.showToast(
            $_("settings.automation.promoted", {
                values: { name: bot.name || bot.symbol || "" },
            }),
            "success",
        );
    }

    let summary = $derived(
        done
            ? $_("dashboard.alerts.inspector.trade.summaryPromoted")
            : $_("dashboard.alerts.inspector.trade.summaryAlert"),
    );
</script>

<InspectorSection
    step={3}
    title={$_("dashboard.alerts.inspector.section.trade")}
    scope="bot"
    {summary}
    open={false}
    muted
    testid="section-trade"
>
    <p class="note">{$_("dashboard.alerts.inspector.trade.alertBody")}</p>

    {#if block !== null}
        <p class="blocked" data-testid="trade-blocked" data-block={block}>
            {$_(BLOCK_KEYS[block])}
        </p>
    {:else if done}
        <p class="done" role="status" data-testid="trade-done">
            {$_("dashboard.alerts.inspector.trade.promotedBody")}
        </p>
    {:else}
        <div class="props" data-testid="trade-order">
            <span class="prop-label">{$_("settings.automation.side")}</span>
            <Segmented
                label={$_("settings.automation.side")}
                options={[
                    { value: "buy", label: $_("rules.sentence.orderSide.buy") },
                    { value: "sell", label: $_("rules.sentence.orderSide.sell") },
                ]}
                value={side}
                onchange={(next) => (side = next)}
                testid="trade-side"
            />

            <label class="prop-label" for="trade-size-basis">{$_("settings.automation.sizeBasis")}</label>
            <select
                id="trade-size-basis"
                class="field-input"
                value={sizeBasis}
                onchange={(e) => (sizeBasis = e.currentTarget.value as SizeBasis)}
            >
                {#each SIZE_BASES as basis (basis)}
                    <option value={basis}>{$_(`rules.sentence.basis.${basis}` as TranslationKey)}</option>
                {/each}
            </select>

            <label class="prop-label" for="trade-size">{$_("settings.automation.size")}</label>
            <!-- Text, not number: the core parses it with decimal.js. -->
            <input
                id="trade-size"
                class="field-input field-input--narrow"
                type="text"
                inputmode="decimal"
                bind:value={size}
                aria-invalid={refusal?.field.endsWith("size") ? "true" : undefined}
                aria-describedby={refusal?.field.endsWith("size") ? "trade-refusal" : undefined}
            />

            <label class="prop-label" for="trade-stop">{$_("settings.automation.stopDistance")}</label>
            <input
                id="trade-stop"
                class="field-input field-input--narrow"
                type="text"
                inputmode="decimal"
                bind:value={stopDistance}
                aria-invalid={refusal?.field.endsWith("stop") || refusal?.field.endsWith("distance") ? "true" : undefined}
                aria-describedby={refusal?.field.endsWith("stop") || refusal?.field.endsWith("distance") ? "trade-refusal" : undefined}
            />
        </div>

        {#if refusal}
            <p id="trade-refusal" class="refusal" role="alert" data-testid="trade-refusal">
                {$_(refusal.key as TranslationKey, { values: { field: refusal.field } })}
            </p>
        {/if}

        <div class="actions">
            <button type="button" class="promote-btn" data-testid="trade-promote" onclick={promote}>
                {$_("dashboard.alerts.inspector.trade.promote")}
            </button>
        </div>
    {/if}

    <button type="button" class="tool tool--link" data-testid="open-desk" onclick={openAutomationDesk}>
        {$_("dashboard.alerts.inspector.trade.openDesk")}
    </button>
</InspectorSection>

<style>
    .note,
    .blocked,
    .done {
        margin: 0;
        font-size: var(--text-xs);
        line-height: 1.5;
    }
    .note {
        color: var(--text-secondary);
    }
    .blocked {
        color: var(--text-secondary);
        padding: var(--space-2);
        border: 1px dashed var(--border-color);
        border-radius: var(--radius-sm);
    }
    .done {
        color: var(--success-color);
    }
    .refusal {
        margin: 0;
        color: var(--danger-color);
        font-size: var(--text-xs);
    }
    /* Label | control, one property per row; stacked in a narrow panel. */
    .props {
        display: grid;
        grid-template-columns: max-content minmax(0, 1fr);
        align-items: center;
        gap: var(--space-2) var(--space-3);
        margin-top: var(--space-2);
    }
    @container inspector (max-width: 20rem) {
        .props {
            grid-template-columns: minmax(0, 1fr);
        }
    }
    .prop-label {
        color: var(--text-secondary);
        font-size: var(--text-xs);
    }
    .field-input {
        min-width: 0;
        max-width: 14rem;
        padding: 0.25rem 0.4rem;
        border: 1px solid var(--border-color);
        border-radius: var(--radius-sm);
        background: var(--bg-primary);
        color: var(--text-primary);
        font-size: var(--text-sm);
    }
    .field-input--narrow {
        max-width: 8rem;
    }
    .actions {
        display: flex;
        justify-content: flex-end;
        margin-top: var(--space-2);
    }
    .promote-btn {
        padding: 0.3rem 0.8rem;
        border: 1px solid var(--accent-color);
        border-radius: var(--radius-sm);
        background: transparent;
        color: var(--accent-color);
        font-size: var(--text-xs);
        font-weight: var(--font-semibold, 600);
        cursor: pointer;
    }
    .promote-btn:hover {
        background: var(--bg-tertiary);
    }
    .promote-btn:focus-visible,
    .tool:focus-visible {
        outline: 2px solid var(--accent-color);
        outline-offset: 1px;
    }
    .tool {
        margin-top: var(--space-2);
        padding: 0;
        border: none;
        background: none;
        color: var(--accent-color);
        font-size: var(--text-xs);
        cursor: pointer;
        text-decoration: underline;
    }
</style>
