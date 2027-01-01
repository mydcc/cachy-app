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
  FEAT-0844 / FEAT-0845 — section ③ Trade: what a bot adds to the signal on
  screen, and the press that makes the bot.

  An alert never trades (ADR-0020). A bot is the same signal with an order
  attached, plus what only a trading rule needs: exits, a target, a firing
  policy and limits. The section carries all of it, using the same sections
  as the desk's bot editor, and checks it with the same helper.

  The press depends on what the draft is:

  - a stored, unchanged alert is *promoted* (`promoteAlertToBot`): the alert
    stays exactly as it is, and the bot records it as its source. Promotion
    reads the store, not the form, so it is offered only while the draft is
    the stored alert, as `storedAs` and its fingerprint say;
  - a new draft, or a stored alert with unsaved edits, is *created*
    (`createBotDraft`) from the rule on screen — the full condition tree,
    veto, evaluation mode and notify settings. No alert is armed, and an
    edited alert keeps its last armed version; the section says which;
  - a drawing alert is neither: the bot would get a new id the drawing ledger
    does not know, and lose its line. That is said in visible text.

  Either press writes a disarmed bot. Arming it is a separate act.

  FEAT-0846 — a stored bot opened for editing fills the form from the bot,
  and the footer's press saves it (`saveBotEdit`): in place, or — when the
  signal changed while the bot holds a position or an order — as a derived,
  paused version beside it. The section registers that press with the store,
  because the footer cannot reach the form it reads.
-->

<script lang="ts">
    import { fromAction } from "svelte/attachments";
    import { decimalText } from "../../../utils/inputUtils";
    import { _ } from "../../../locales/i18n";
    import { alertPanelState } from "../../../stores/alertPanel.svelte";
    import { alertState } from "../../../stores/alerts.svelte";
    import { uiState } from "../../../stores/ui.svelte";
    import { logger } from "../../../services/logger";
    import { createBotDraft, promoteAlertToBot } from "../../../services/alertEngine/promoteAlert";
    import { saveBotEdit } from "../../../services/alertEngine/editBot";
    import { botExposureIds } from "../../../services/alertEngine/botExposure";
    import { paperState } from "../../../stores/paperTrading.svelte";
    import { isRuleRefusedError } from "../../../lib/rules/ruleSchema";
    import { draftFingerprint } from "../../../lib/alerts/draftFingerprint";
    import { refusalFieldLabel } from "../../../lib/alerts/refusalFieldLabel";
    import type { ExitRule, RuleDocument, SizeBasis } from "../../../lib/rules/types";
    import type { TranslationKey } from "../../../locales/schema";
    import InspectorSection from "./InspectorSection.svelte";
    import Segmented from "./Segmented.svelte";
    import BotExitsEditor from "../bots/BotExitsEditor.svelte";
    import BotFiringEditor from "../bots/BotFiringEditor.svelte";
    import type { BotFiringState } from "../bots/botEditorTypes";
    import {
        emptyTradeForm,
        orderOf,
        tradeFieldOf,
        tradeFormViolation,
        tradeFormOf,
        tradeLayerOf,
        type TradeField,
    } from "../bots/botTradeForm";

    const SIZE_BASES: readonly SizeBasis[] = [
        "percent_of_equity",
        "percent_risk",
        "base_quantity",
        "quote_notional",
    ];

    /**
     * FEAT-0848 — the way to the Automation desk, supplied by the host.
     *
     * The section cannot import it: the desk mounts the inspector, the
     * inspector mounts this section, and the desk's entry point imports the
     * desk's window — a cycle (`cycle_ratchet.test.ts`). The composer passes
     * it through its window; the desk passes nothing, because the trader is
     * already there.
     */
    let {
        onOpenDesk,
        onRefused,
    }: {
        onOpenDesk?: () => void;
        /** A refused "make bot" marked a field; the panel moves focus to it. */
        onRefused?: () => void;
    } = $props();

    /** The DOM anchor the shared sections prefix their ids with. */
    const ANCHOR = "trade";
    const REFUSAL_ID = "trade-refusal";

    /** How the open draft becomes a bot, that it cannot, or that it is one. */
    type Path = "promote" | "create-new" | "create-edited" | "drawing" | "bot";

    /**
     * The stored bot this section edits, read once: the section is keyed on
     * the draft, so a bot loaded in place mounts a fresh section.
     */
    const bot = alertPanelState.botSnapshot;
    const initial = bot ? tradeFormOf(bot) : emptyTradeForm();
    let side = $state(initial.side);
    let sizeBasis = $state(initial.sizeBasis);
    let size = $state(initial.size);
    let stopDistance = $state(initial.stopDistance);
    let target = $state(initial.target);
    let exits = $state<ExitRule[] | undefined>(initial.exits);
    let firing = $state<BotFiringState>(initial.firing);

    /**
     * What the form, the core or the store said about the last press.
     * `field` is the visible field to mark, or `null`; `path` is the core's
     * own field path, which the refusal message may name.
     */
    let refusal = $state<{ key: string; field: TradeField | null; path: string } | null>(null);

    /**
     * The fingerprint of the rule a bot was just made from. Pressing again
     * would write a second bot for the same signal, so the section stays done
     * until the content changes.
     *
     * Content, not identity: arming the draft a bot was just made from moves
     * its id on and stores it, which leaves the signal exactly as it was — and
     * a second press then would write the same bot twice. Two bots on one
     * signal are two positions once both are armed.
     */
    let made = $state<{ fingerprint: string } | null>(null);

    let fingerprint = $derived(
        draftFingerprint($state.snapshot(alertPanelState.draft) as RuleDocument),
    );

    let path = $derived.by<Path>(() => {
        if (alertPanelState.editingBot) return "bot";
        if (alertPanelState.drawingDraft) return "drawing";
        const stored = alertPanelState.storedAs;
        if (!stored) return "create-new";
        return stored.fingerprint === fingerprint ? "promote" : "create-edited";
    });

    let done = $derived(made !== null && made.fingerprint === fingerprint);

    /**
     * Whether the open bot still holds something. An unreadable book cannot
     * say it does not, so it counts as holding: a derived version is the safe
     * answer to not knowing.
     */
    let exposed = $derived(
        bot !== null &&
            (paperState.bookUnreadable || botExposureIds(paperState).has(bot.id)),
    );

    /** The DOM id a form field carries in this section. */
    function domIdOf(field: TradeField): string {
        if (field === "size") return "trade-size";
        if (field === "stop") return "trade-stop";
        return `${ANCHOR}-${field}`;
    }

    let refusalDomId = $derived(refusal?.field ? domIdOf(refusal.field) : null);

    /** Report a failed press in the section, never as a silent no-op. */
    function report(e: unknown): void {
        // The core names the field it refused; the first is the one to act on.
        if (isRuleRefusedError(e)) {
            const first = e.refusals[0];
            const corePath = first?.field ?? "";
            refusal = {
                key: first?.i18n_key ?? e.translationKey,
                field: tradeFieldOf(corePath),
                path: corePath,
            };
            if (refusal.field) onRefused?.();
            return;
        }
        // A vanished alert or an unreadable store each carry their own key,
        // and each says more than a generic failure would.
        const keyed = (e as { translationKey?: unknown }).translationKey;
        if (typeof keyed === "string") {
            refusal = { key: keyed, field: null, path: "" };
            return;
        }
        logger.error("alerts", "[Automation] Making a bot from the open rule failed", e);
        refusal = { key: "settings.automation.promoteFailed", field: null, path: "" };
    }

    /**
     * FEAT-0846 — save the open bot. The signal is the draft as the core
     * accepts it; the order and layer are this form's. On success the stored
     * result is loaded, so the inspector shows what was written — the derived
     * version, when that is what the save made.
     */
    function saveBot(): boolean {
        refusal = null;
        if (!bot) return true;
        const form = { side, sizeBasis, size, stopDistance, target, exits, firing };
        // A stored bot may carry no stop (the core allows it for a fixed size);
        // its edit must not be blocked on inventing one. A stop the form had and
        // the trader cleared is still refused — `bot` is the document as loaded.
        const violation = tradeFormViolation(form, {
            stopOptional: bot.action.order?.stop === undefined,
        });
        if (violation) {
            refusal = { key: violation.key, field: violation.field, path: "" };
            return false;
        }
        if (alertPanelState.incompleteConditions || alertPanelState.incompleteVeto) {
            refusal = { key: "dashboard.alerts.inspector.trade.signalFirst", field: null, path: "" };
            return false;
        }
        const signal = alertPanelState.validateDraft();
        if (!signal) {
            refusal = { key: "dashboard.alerts.inspector.trade.signalFirst", field: null, path: "" };
            return false;
        }

        let saved: ReturnType<typeof saveBotEdit>;
        try {
            saved = saveBotEdit({
                snapshot: bot,
                // Matched case-sensitively by the evaluation loop; the header
                // field only displays uppercase.
                edited: { ...signal, symbol: signal.symbol.trim().toUpperCase() },
                order: orderOf(form),
                layer: tradeLayerOf(form, signal.frequency),
                exposed,
            });
        } catch (e) {
            report(e);
            return false;
        }

        // The desk derives its lists from the store, which is not reactive.
        alertState.rulesVersion += 1;
        alertPanelState.loadForEdit(saved.bot.id);
        uiState.showToast(
            $_(
                saved.derived
                    ? "dashboard.alerts.inspector.trade.savedAsVersion"
                    : "dashboard.alerts.inspector.trade.botSaved",
                { values: { name: saved.bot.name || saved.bot.symbol || "" } },
            ),
            "success",
        );
        return true;
    }

    // The footer's press, while this section is the one that can answer it.
    $effect(() => {
        if (!bot) return;
        alertPanelState.saveBot = saveBot;
        return () => {
            if (alertPanelState.saveBot === saveBot) alertPanelState.saveBot = null;
        };
    });

    function makeBot(): void {
        refusal = null;
        if (path === "drawing" || path === "bot" || done) return;
        const form = { side, sizeBasis, size, stopDistance, target, exits, firing };
        const violation = tradeFormViolation(form);
        if (violation) {
            refusal = { key: violation.key, field: violation.field, path: "" };
            onRefused?.();
            return;
        }
        const order = orderOf(form);
        const storedId = alertPanelState.storedAs?.id ?? null;

        let bot: RuleDocument;
        try {
            if (path === "promote" && storedId !== null) {
                // The draft is the stored alert, so its gate is the alert's.
                const layer = tradeLayerOf(form, alertPanelState.draft.frequency);
                bot = promoteAlertToBot(storedId, order, Date.now(), layer).bot;
            } else {
                // An unfinished combo leaf is left out of the draft, so the
                // draft would not be the rule on screen.
                if (alertPanelState.incompleteConditions || alertPanelState.incompleteVeto) {
                    refusal = { key: "dashboard.alerts.inspector.trade.signalFirst", field: null, path: "" };
                    return;
                }
                // The core's word on the signal, shown in section ① as for an
                // arm press; the bot is assembled only from what it accepted.
                const signal = alertPanelState.validateDraft();
                if (!signal) {
                    refusal = { key: "dashboard.alerts.inspector.trade.signalFirst", field: null, path: "" };
                    onRefused?.();
                    return;
                }
                const name = signal.name.trim();
                bot = createBotDraft({
                    ...(name !== "" ? { name } : {}),
                    // Matched case-sensitively by the evaluation loop, and the
                    // field only *displays* uppercase: stored as typed, a
                    // lowercase symbol makes a bot that never sees a candle.
                    symbol: signal.symbol.trim().toUpperCase(),
                    trigger_timeframe: signal.trigger_timeframe,
                    ...(signal.evaluation_mode !== undefined
                        ? { evaluation_mode: signal.evaluation_mode }
                        : {}),
                    conditions: signal.conditions,
                    ...(signal.veto !== undefined ? { veto: signal.veto } : {}),
                    order,
                    ...(signal.trigger_methods !== undefined
                        ? { trigger_methods: signal.trigger_methods }
                        : {}),
                    ...(signal.valid_until_ms !== undefined
                        ? { valid_until_ms: signal.valid_until_ms }
                        : {}),
                    ...(signal.note !== undefined ? { note: signal.note } : {}),
                    ...tradeLayerOf(form, signal.frequency),
                }).bot;
            }
        } catch (e) {
            report(e);
            return;
        }

        made = { fingerprint };
        // The desk derives its lists from the store, which is not reactive.
        alertState.rulesVersion += 1;
        uiState.showToast(
            $_("settings.automation.promoted", {
                values: { name: bot.name || bot.symbol || "" },
            }),
            "success",
        );
    }

    const PATH_NOTES: Record<Exclude<Path, "promote" | "bot">, TranslationKey> = {
        "create-new": "dashboard.alerts.inspector.trade.createNoteNew",
        "create-edited": "dashboard.alerts.inspector.trade.createNoteEdited",
        drawing: "dashboard.alerts.inspector.trade.blockedDrawing",
    };

    let summary = $derived(
        path === "bot"
            ? $_("dashboard.alerts.inspector.trade.summaryBot")
            : done
              ? $_("dashboard.alerts.inspector.trade.summaryMade")
              : $_("dashboard.alerts.inspector.trade.summaryAlert"),
    );
</script>

<InspectorSection
    step={3}
    title={$_("dashboard.alerts.inspector.section.trade")}
    scope="bot"
    {summary}
    open={bot !== null}
    muted={bot === null}
    testid="section-trade"
>
    {#if path === "bot"}
        <p class="note">{$_("dashboard.alerts.inspector.trade.botBody")}</p>
        {#if exposed}
            <p class="path-note" data-testid="trade-exposed">
                {$_("dashboard.alerts.inspector.trade.exposedNote")}
            </p>
        {/if}
    {:else}
        <p class="note">{$_("dashboard.alerts.inspector.trade.alertBody")}</p>
    {/if}

    {#if path === "drawing"}
        <p class="blocked" data-testid="trade-blocked" data-block="drawing">
            {$_(PATH_NOTES.drawing)}
        </p>
    {:else if done}
        <p class="done" role="status" data-testid="trade-done">
            {$_("dashboard.alerts.inspector.trade.madeBody")}
        </p>
    {:else}
        {#if path !== "promote" && path !== "bot"}
            <p class="path-note" data-testid="trade-path" data-path={path}>
                {$_(PATH_NOTES[path])}
            </p>
        {/if}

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
            <!-- Text, not number: the core parses it as a decimal. -->
            <input
                {@attach fromAction(decimalText, () => size)}
                id="trade-size"
                class="field-input field-input--narrow"
                type="text"
                inputmode="decimal"
                bind:value={size}
                aria-invalid={refusal?.field === "size" ? "true" : undefined}
                aria-describedby={refusal?.field === "size" ? REFUSAL_ID : undefined}
            />

            <label class="prop-label" for="trade-stop">{$_("settings.automation.stopDistance")}</label>
            <input
                {@attach fromAction(decimalText, () => stopDistance)}
                id="trade-stop"
                class="field-input field-input--narrow"
                type="text"
                inputmode="decimal"
                bind:value={stopDistance}
                aria-invalid={refusal?.field === "stop" ? "true" : undefined}
                aria-describedby={refusal?.field === "stop" ? REFUSAL_ID : undefined}
            />
        </div>

        <BotExitsEditor
            exits={exits ?? []}
            takeProfitDistance={target}
            {side}
            timeframe={alertPanelState.draft.trigger_timeframe}
            anchor={ANCHOR}
            refusalField={refusalDomId}
            refusalDescribedBy={refusalDomId ? REFUSAL_ID : undefined}
            onexits={(next) => (exits = next)}
            ontarget={(distance) => (target = distance)}
        />

        <BotFiringEditor
            initial={firing}
            anchor={ANCHOR}
            refusalField={refusalDomId}
            refusalDescribedBy={refusalDomId ? REFUSAL_ID : undefined}
            onchange={(next) => (firing = next)}
        />

        {#if refusal}
            <p id={REFUSAL_ID} class="refusal" role="alert" data-testid="trade-refusal">
                {$_(refusal.key as TranslationKey, { values: { field: refusalFieldLabel(refusal.path, $_) } })}
            </p>
        {/if}

        {#if path !== "bot"}
            <div class="actions">
                <button type="button" class="promote-btn" data-testid="trade-make" data-path={path} onclick={makeBot}>
                    {path === "promote"
                        ? $_("dashboard.alerts.inspector.trade.promote")
                        : $_("dashboard.alerts.inspector.trade.create")}
                </button>
            </div>
        {/if}
    {/if}

    {#if onOpenDesk}
        <button type="button" class="tool tool--link" data-testid="open-desk" onclick={onOpenDesk}>
            {$_("dashboard.alerts.inspector.trade.openDesk")}
        </button>
    {/if}
</InspectorSection>

<style>
    .note,
    .path-note,
    .blocked,
    .done {
        margin: 0;
        font-size: var(--text-xs);
        line-height: 1.5;
    }
    .note,
    .path-note {
        color: var(--text-secondary);
    }
    .blocked {
        color: var(--text-secondary);
        padding: var(--space-2);
        border: 1px dashed var(--border-color);
        border-radius: var(--radius-sm);
    }
    .done {
        color: var(--success-ink);
    }
    .refusal {
        margin: 0;
        color: var(--danger-ink);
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
        padding: var(--space-1) 0.4rem;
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
        border: 1px solid var(--accent-ink);
        border-radius: var(--radius-sm);
        background: transparent;
        color: var(--accent-ink);
        font-size: var(--text-xs);
        font-weight: var(--font-semibold, 600);
        cursor: pointer;
    }
    .promote-btn:hover {
        background: var(--bg-tertiary);
    }
    .promote-btn:focus-visible,
    .tool:focus-visible {
        outline: 2px solid var(--focus-ring-color);
        outline-offset: 1px;
    }
    .tool {
        display: inline-flex;
        align-items: center;
        min-block-size: 1.5rem;
        margin-top: var(--space-2);
        padding: 0;
        border: none;
        background: none;
        color: var(--accent-ink);
        font-size: var(--text-xs);
        cursor: pointer;
        text-decoration: underline;
    }
</style>
