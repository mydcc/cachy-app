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
  FEAT-0817 — describe a setup in prose, get a draft back unarmed.

  ## Why the state lives here and not in a `.svelte.ts` beside the port

  `useLiveExplanation.svelte.ts` is the obvious model, and copying it would
  have been wrong: when this was written it sat in `src/lib/academy/` and
  imported `aiState`, which is `lib -> stores` — an **uphill** edge, the
  direction `arch-cycles.mjs` freezes. (It has since moved to
  `src/stores/academy/`, where that read is legal; the shape below is still the
  one this tab wants.) A component is layer `components`, from which every
  import here is downhill, so the state belongs in the component and the logic
  stays in the pure modules under `lib/ai/ruleAuthoring/`.

  ## What this component is careful about

  - **The preview is the request.** `payload` is one `$derived` object; the
    preview renders from it and `requestRuleDraft` sends it. There is no second
    construction that could drift from what the trader read.
  - **Resolution happens here, the decision does not.** `resolveChatTarget`
    runs in this component; whether its answer may receive strategy prose is
    `decideAuthoringEgress`'s call, inside the port.
  - **Saving is not arming.** Two buttons, and the save writes
    `enabled: false` explicitly. The footer's Arm button is the other act.
  - **Exits are staged, not written.** The core refuses `exits` on a `notify`
    document (`ExitsAtNotifyLevel` — an alert owns no position to close), so a
    proposed exit is shown and held, never forced into the draft.
-->

<script lang="ts">
    import { _ } from "../../../locales/i18n";
    import { refusalFieldLabel, refusalText } from "../../../lib/alerts/refusalFieldLabel";
    import type { TranslationKey } from "../../../locales/schema";
    import { alertPanelState } from "../../../stores/alertPanel.svelte";
    import { alertState } from "../../../stores/alerts.svelte";
    import { settingsState } from "../../../stores/settings.svelte";
    import { aiState } from "../../../stores/ai.svelte";
    import { uiState } from "../../../stores/ui.svelte";
    import { resolveChatTarget, type ChatTarget } from "../../../lib/ai/completion";
    import { buildConditionLanguageDescription } from "../../../lib/ai/ruleAuthoring/conditionLanguage";
    import {
        buildAuthoringPayload,
        previewAuthoringPayload,
    } from "../../../lib/ai/ruleAuthoring/authoringPayload";
    import {
        requestRuleDraft,
        type AuthoringOutcome,
    } from "../../../lib/ai/ruleAuthoring/requestRuleDraft";
    import { authoringTransport } from "../../../lib/ai/ruleAuthoring/authoringTransport";
    import {
        isRuleRefusedError,
        ruleSchema,
    } from "../../../lib/rules/ruleSchema";
    import {
        renderRuleSentence,
        type SentenceTranslator,
    } from "../../../lib/rules/ruleSentence";
    import type {
        ExitRule,
        RuleDocument,
        RuleRefusal,
    } from "../../../lib/rules/types";
    import {
        armRule,
        readRuleStore,
    } from "../../../services/alertEngine/armRule";
    import { freeRuleId } from "../../../services/alertEngine/ruleIdentity";
    import { logger } from "../../../services/logger";
    import RowConfirm from "../../shared/RowConfirm.svelte";
    import { flushSync } from "svelte";

    /**
     * The shell's contract for every builder tab: the symbol the panel header
     * fixed. It is the payload's symbol too, so the preview names exactly what
     * the trader reads in the header — and the candidate document inherits the
     * same value from `alertPanelState.draft`, which is where the shell writes
     * it, so the preview and the document cannot disagree about the market.
     */
    let { symbol }: { symbol: string } = $props();

    let prose = $state("");
    let isSending = $state(false);
    let outcome = $state<AuthoringOutcome | null>(null);
    /** The document the draft would become, validated or refused. */
    let candidate = $state<RuleDocument | null>(null);
    let refusals = $state<RuleRefusal[]>([]);
    /** Exits the model proposed. Shown and held; see the file comment. */
    let stagedExits = $state<ExitRule[] | null>(null);

    let controller: AbortController | null = null;

    /**
     * Abort an in-flight request when the tab unmounts.
     *
     * Every `$effect` that registers something must return a cleanup, and here
     * it is not cosmetic: the tabs are code-split and unmount on a tab switch,
     * so without this a trader who switches away leaves a request running
     * whose answer nothing will read.
     */
    $effect(() => {
        return () => {
            controller?.abort();
            controller = null;
        };
    });

    const translate: SentenceTranslator = (key, values) =>
        $_(key as TranslationKey, { values: values || {} });

    let language = $derived(
        buildConditionLanguageDescription(
            ruleSchema.isReady() ? ruleSchema.schemaVersion() : 1,
        ),
    );

    /**
     * Exactly what a request would carry. One object: the preview below reads
     * it and the request sends it, so they cannot differ.
     */
    let payload = $derived(
        buildAuthoringPayload(
            prose,
            symbol,
            alertPanelState.draft.trigger_timeframe,
            language,
        ),
    );

    let preview = $derived(previewAuthoringPayload(payload));

    /**
     * Who would answer, resolved from the same input the chat uses.
     *
     * A throw means the provider is not configured, which is a state the panel
     * has to render rather than a crash — `resolveChatTarget` throws for a
     * missing key, base URL or model.
     */
    let resolved = $derived.by<
        { target: ChatTarget; error?: undefined } | { target: null; error: string }
    >(() => {
        try {
            return { target: resolveChatTarget(aiState.resolveInput()) };
        } catch (error) {
            return {
                target: null,
                error: error instanceof Error ? error.message : String(error),
            };
        }
    });

    let consentOff = $derived(!settingsState.aiRuleAuthoringEgress);
    let relayOnly = $derived(resolved.target?.kind === "relay");
    let canSend = $derived(
        !isSending &&
            prose.trim().length > 0 &&
            !consentOff &&
            !relayOnly &&
            resolved.target !== null,
    );

    /**
     * The read-back sentence.
     *
     * Guarded, and not out of habit: the refusal branch below deliberately
     * keeps a document the core *rejected* so the trader can read what was
     * proposed, and a rejected document may be malformed in ways the renderer
     * does not tolerate — a `compare` whose `right` the model omitted reaches
     * `formatOperand` as `undefined`. An exception thrown inside this
     * `$derived` would take the panel down and the refusal list with it, and
     * the refusal list is the one output that has to survive a bad answer.
     */
    let sentence = $derived.by(() => {
        if (!candidate) return "";
        try {
            return renderRuleSentence(candidate, translate);
        } catch (error) {
            logger.warn("alerts", "refused draft could not be read back", error);
            return "";
        }
    });

    /** Refusals grouped by the field they name, so each is read once. */
    let refusalsByField = $derived.by(() => {
        const grouped = new Map<string, RuleRefusal[]>();
        for (const refusal of refusals) {
            const list = grouped.get(refusal.field) ?? [];
            list.push(refusal);
            grouped.set(refusal.field, list);
        }
        return [...grouped.entries()];
    });

    /**
     * The model's conditions in the shape the builders need: a group.
     *
     * The language allows a single `compare` and the core accepts one, but
     * `alertPanelState.setConditionGroup` replaces anything that is not a
     * group with an *empty* group — deliberately, because an armed rule that
     * can never fire is worse than a disabled arm button. Normalising here
     * rather than at adoption keeps the candidate, the sentence, the stored
     * draft and the adopted document one shape, so what the trader read is
     * what the builder opens.
     */
    function asGroup(
        condition: RuleDocument["conditions"],
    ): RuleDocument["conditions"] {
        return condition.kind === "group"
            ? condition
            : { kind: "group", op: "all", of: [condition] };
    }

    /**
     * Build the document the model's conditions would produce, and ask the
     * core about it.
     *
     * The draft is assembled from the panel's current document, so the symbol,
     * the anchor and the lifecycle fields stay the trader's. The model
     * contributes `conditions`, `veto` and a name — and `provenance` records
     * that it did, which per ADR-0030 decision 7 authorises nothing.
     */
    function buildCandidate(
        answered: Extract<AuthoringOutcome, { kind: "draft" }>,
    ): void {
        const base = alertPanelState.draft;
        const proposed: RuleDocument = {
            ...base,
            name: answered.draft.name || base.name,
            conditions: asGroup(answered.draft.conditions),
            // Never armed by arriving. ADR-0030 decision 5.
            enabled: false,
            provenance: {
                source: "model",
                created_at_ms: Date.now(),
                model: answered.model,
            },
        };
        if (answered.draft.veto) {
            proposed.veto = answered.draft.veto;
        } else {
            // Removed rather than set to undefined: a document without a veto
            // must keep the hash it had before the field was touched.
            delete proposed.veto;
        }

        stagedExits = answered.draft.exits ?? null;

        try {
            candidate = ruleSchema.validate(proposed);
            refusals = [];
        } catch (error) {
            if (isRuleRefusedError(error)) {
                // Keep the refused document so the sentence still renders:
                // a trader repairing a draft needs to read what was proposed.
                candidate = proposed;
                refusals = error.refusals;
                return;
            }
            logger.warn("alerts", "authoring draft could not be validated", error);
            candidate = null;
            refusals = [];
        }
    }

    async function ask(): Promise<void> {
        if (isSending) return;

        controller?.abort();
        const own = new AbortController();
        controller = own;

        isSending = true;
        outcome = null;
        candidate = null;
        refusals = [];
        stagedExits = null;

        const result = await requestRuleDraft({
            egress: {
                consent: settingsState.aiRuleAuthoringEgress,
                target: resolved.target,
                resolveError: resolved.error,
            },
            payload,
            transport: authoringTransport,
            signal: own.signal,
        });

        // A later request replaced this one; its answer is not the current one.
        if (controller !== own) return;
        controller = null;
        isSending = false;

        if (result.kind === "cancelled") return;
        outcome = result;
        if (result.kind === "draft") buildCandidate(result);
    }

    function cancel(): void {
        controller?.abort();
        controller = null;
        isSending = false;
    }

    /**
     * Put the proposed conditions into the panel's draft and hand over to the
     * Combo builder, where every value is editable before anything is armed.
     */
    /*
     * FEAT-0980 — adoption replaces the conditions and the veto being built,
     * so over a draft with either it asks first, as loading a template does.
     * The question belongs to the candidate it was asked about: a new answer
     * from the model withdraws it.
     */
    let hasRuleInProgress = $derived(
        alertPanelState.draft.conditions.kind !== "group" ||
            alertPanelState.draft.conditions.of.length > 0 ||
            alertPanelState.draft.veto !== undefined,
    );
    let confirmingAdoptOf = $state<RuleDocument | null>(null);
    let adoptButton = $state<HTMLButtonElement | null>(null);
    let confirmingAdopt = $derived(confirmingAdoptOf !== null && confirmingAdoptOf === candidate);

    function requestAdopt(): void {
        if (!candidate) return;
        if (hasRuleInProgress) {
            confirmingAdoptOf = candidate;
            return;
        }
        adopt();
    }

    function cancelAdopt(): void {
        confirmingAdoptOf = null;
        // The button is enabled again by this update; focus it once it is.
        flushSync();
        adoptButton?.focus();
    }

    function adopt(): void {
        confirmingAdoptOf = null;
        if (!candidate) return;
        // One call, because adoption *replaces* the draft. The footer keys its
        // veto section on the draft object so that a draft arriving from
        // outside is read rather than written over by the section's old form;
        // three field writes left that form stale and let the trader's next
        // timeframe edit flush it back over the model's veto.
        alertPanelState.adoptModelDraft(candidate);
        uiState.showToast(
            $_("dashboard.alerts.panel.authoring.adopted"),
            "success",
        );
    }

    /**
     * Store the draft disarmed, as a rule of its own.
     *
     * Three things are deliberate.
     *
     * **It is a new rule.** `armRule` upserts by id, and `loadForEdit` leaves
     * a stored rule's id in the panel draft — which the candidate inherits by
     * being built from it. Writing under that id would replace a live alert
     * with a disarmed AI draft and quietly stop it firing. So a save takes a
     * *free* id; editing an existing rule is the footer's job, not this
     * button's. The id is then kept on the candidate, so saving again after a
     * tweak updates that one rule instead of leaving a near-identical twin
     * for the trader to arm by mistake.
     *
     * **The lifecycle fields are the live ones.** The header, the lifecycle
     * fields and the veto section go on editing `alertPanelState.draft` while
     * this tab holds an answer, so the document is composed at save time. A
     * candidate frozen when the reply arrived would silently drop a frequency
     * or an expiry the trader changed afterwards — and then validated as
     * though it had not.
     *
     * **It is not armed.** `enabled: false` is written explicitly and the rule
     * loop skips a disabled rule, so a saved draft cannot fire. Arming is the
     * footer's button, a second deliberate act (ADR-0030 decision 5).
     */
    function saveDraft(): void {
        if (!candidate || refusals.length > 0) return;

        const composed: RuleDocument = {
            ...alertPanelState.draft,
            name: candidate.name,
            conditions: candidate.conditions,
            provenance: candidate.provenance,
            enabled: false,
        };
        if (candidate.veto) composed.veto = candidate.veto;
        else delete composed.veto;

        let validated: RuleDocument;
        try {
            // Re-validated, because this is not the document the core already
            // approved: its lifecycle fields came from the live draft.
            validated = ruleSchema.validate(composed);
        } catch (error) {
            if (isRuleRefusedError(error)) {
                refusals = error.refusals;
                return;
            }
            logger.error(
                "alerts",
                "authoring draft could not be validated",
                error,
            );
            uiState.showToast(
                $_("dashboard.alerts.panel.storeUnreadable"),
                "error",
            );
            return;
        }

        try {
            // Already stored once under an id of its own, or still carrying
            // the panel draft's id and therefore needing a free one.
            const own = candidate.id !== alertPanelState.draft.id;
            const id = own
                ? candidate.id
                : freeRuleId(new Set(readRuleStore().map((rule) => rule.id)));
            armRule({ ...validated, id, enabled: false });
            candidate = { ...candidate, id };
            alertState.rulesVersion += 1;
            uiState.showToast(
                $_("dashboard.alerts.panel.authoring.saved"),
                "success",
            );
        } catch (error) {
            logger.error("alerts", "authoring draft could not be stored", error);
            uiState.showToast(
                $_("dashboard.alerts.panel.storeUnreadable"),
                "error",
            );
        }
    }
</script>

<div class="authoring">
    <p class="intro">{$_("dashboard.alerts.panel.authoring.intro")}</p>

    {#if consentOff}
        <!--
          The feature is unavailable without its own consent, and the reason
          says which switch and where — a disabled button with no explanation
          is the shape this panel avoids elsewhere too.
        -->
        <div class="banner" role="note">
            <strong>{$_("dashboard.alerts.panel.authoring.consentOff")}</strong>
            <span>{$_("dashboard.alerts.panel.authoring.consentOffHint")}</span>
        </div>
    {/if}

    <label class="field">
        <span class="field-label"
            >{$_("dashboard.alerts.panel.authoring.prose")}</span
        >
        <textarea
            class="prose-input"
            bind:value={prose}
            rows="4"
            disabled={consentOff}
            placeholder={$_("dashboard.alerts.panel.authoring.prosePlaceholder")}
        ></textarea>
    </label>

    <!--
      ADR-0030 decision 4: the closed list, shown before the first request.
      Rendered from the payload object itself, not from a copy of its parts.
    -->
    <section class="payload" aria-label={$_("dashboard.alerts.panel.authoring.previewTitle")}>
        <h3 class="payload-heading">
            {$_("dashboard.alerts.panel.authoring.previewTitle")}
        </h3>
        <dl class="payload-list">
            <dt>{$_("dashboard.alerts.panel.authoring.previewProse")}</dt>
            <dd class="payload-prose">
                {preview.prose ||
                    $_("dashboard.alerts.panel.authoring.previewProseEmpty")}
            </dd>
            <dt>{$_("dashboard.alerts.panel.symbol")}</dt>
            <dd>{preview.symbol}</dd>
            <dt>{$_("dashboard.alerts.panel.timeframe")}</dt>
            <dd>{preview.triggerTimeframe}</dd>
            <dt>{$_("dashboard.alerts.panel.authoring.previewLanguage")}</dt>
            <dd>
                {$_("dashboard.alerts.panel.authoring.previewLanguageValue", {
                    values: { count: preview.indicatorCount },
                })}
            </dd>
        </dl>
        <p class="payload-note">
            {$_("dashboard.alerts.panel.authoring.previewExcluded")}
        </p>

        {#if resolved.target}
            <p class="recipient">
                {$_("dashboard.alerts.panel.authoring.recipient", {
                    values: {
                        provider: resolved.target.label,
                        baseUrl: resolved.target.baseUrl,
                    },
                })}
            </p>
        {:else}
            <p class="recipient recipient--missing">
                {$_("dashboard.alerts.panel.authoring.recipientMissing", {
                    values: { detail: resolved.error },
                })}
            </p>
        {/if}
    </section>

    {#if relayOnly && resolved.target}
        <!--
          ADR-0030 decision 2. The relay carries a credential to a provider
          that refuses a cross-origin request; carrying strategy prose through
          it would make Cachy a recipient of Class A strategy. Named, never a
          silent fallback.
        -->
        <div class="banner banner--refused" role="alert">
            <strong>{$_("dashboard.alerts.panel.authoring.relayRefused")}</strong>
            <span>
                {$_("dashboard.alerts.panel.authoring.relayRefusedHint", {
                    values: { provider: resolved.target.label },
                })}
            </span>
        </div>
    {/if}

    <!--
      FEAT-0982 — present before the request, so what arrives in it is
      announced. Failures and refusals are role="alert" banners of their own.
    -->
    <p class="visually-hidden" role="status" aria-busy={isSending} data-testid="authoring-status">
        {#if isSending}
            {$_("dashboard.alerts.panel.authoring.sending")}
        {:else if outcome?.kind === "not_expressible"}
            {$_("dashboard.alerts.panel.authoring.notExpressible")}
            {outcome.reason}
        {:else if candidate}
            {$_("dashboard.alerts.panel.authoring.draftTitle")}
        {/if}
    </p>

    <div class="actions">
        <button class="send-btn" type="button" onclick={ask} disabled={!canSend}>
            {isSending
                ? $_("dashboard.alerts.panel.authoring.sending")
                : $_("dashboard.alerts.panel.authoring.send")}
        </button>
        {#if isSending}
            <button class="ghost-btn" type="button" onclick={cancel}>
                {$_("dashboard.alerts.panel.authoring.cancel")}
            </button>
        {/if}
    </div>

    {#if outcome && outcome.kind === "not_expressible"}
        <!--
          A stated inability, with the model's own reason. ADR-0030 decision 6
          calls a plausible document for an inexpressible request the worst
          available outcome, so this is deliberately not an error box: nothing
          is broken, the language simply has no equivalent.
        -->
        <div class="banner">
            <strong
                >{$_("dashboard.alerts.panel.authoring.notExpressible")}</strong
            >
            <span>{outcome.reason}</span>
        </div>
    {:else if outcome && outcome.kind === "unreadable"}
        <div class="banner banner--refused" role="alert">
            <strong>{$_("dashboard.alerts.panel.authoring.unreadable")}</strong>
            <span>{outcome.detail}</span>
        </div>
    {:else if outcome && outcome.kind === "failed"}
        <div class="banner banner--refused" role="alert">
            <strong>{$_("dashboard.alerts.panel.authoring.failed")}</strong>
            <span>{outcome.detail}</span>
        </div>
    {:else if outcome && outcome.kind === "refused" && outcome.refusal === "unresolved"}
        <div class="banner banner--refused" role="alert">
            <strong>{$_("dashboard.alerts.panel.authoring.unresolved")}</strong>
            <span>{outcome.detail}</span>
        </div>
    {/if}

    {#if candidate}
        <section class="draft" aria-label={$_("dashboard.alerts.panel.authoring.draftTitle")}>
            <h3 class="payload-heading">
                {$_("dashboard.alerts.panel.authoring.draftTitle")}
            </h3>

            <p class="sentence-text">{sentence}</p>

            {#if outcome?.kind === "draft" && outcome.draft.notes}
                <p class="notes">
                    {$_("dashboard.alerts.panel.authoring.notes", {
                        values: { notes: outcome.draft.notes },
                    })}
                </p>
            {/if}

            {#if refusalsByField.length > 0}
                <!--
                  Field by field, not a wall of text — the item's first
                  acceptance criterion. The core reports every problem in one
                  pass, so a trader repairs a draft without one round trip per
                  mistake.
                -->
                <div class="refusals" role="alert">
                    <strong
                        >{$_(
                            "dashboard.alerts.panel.authoring.refusalsTitle",
                        )}</strong
                    >
                    <ul>
                        {#each refusalsByField as [field, list] (field)}
                            <li>
                                <!-- FEAT-0981: the form's words; the raw path is the tooltip. -->
                                <span class="refusal-field" title={field}>{refusalFieldLabel(field, $_)}</span>
                                <ul>
                                    {#each list as refusal (refusal.code + refusal.field)}
                                        <li>
                                            {refusalText(refusal, $_)}
                                        </li>
                                    {/each}
                                </ul>
                            </li>
                        {/each}
                    </ul>
                </div>
            {/if}

            {#if stagedExits}
                <!--
                  Held, not written. An exit on a `notify` document is refused
                  by the core, so these travel when the trader makes a bot.
                -->
                <div class="banner" role="note">
                    <strong
                        >{$_("dashboard.alerts.panel.authoring.exitsStaged", {
                            values: { count: stagedExits.length },
                        })}</strong
                    >
                    <span
                        >{$_(
                            "dashboard.alerts.panel.authoring.exitsStagedHint",
                        )}</span
                    >
                </div>
            {/if}

            <div class="actions">
                <button
                    class="send-btn"
                    type="button"
                    bind:this={adoptButton}
                    onclick={requestAdopt}
                    disabled={refusals.length > 0 || confirmingAdopt}
                    title={refusals.length > 0
                        ? $_("dashboard.alerts.panel.authoring.adoptRefused")
                        : undefined}
                >
                    {$_("dashboard.alerts.panel.authoring.adopt")}
                </button>
                <button
                    class="ghost-btn"
                    type="button"
                    onclick={saveDraft}
                    disabled={refusals.length > 0}
                >
                    {$_("dashboard.alerts.panel.authoring.save")}
                </button>
            </div>
            {#if confirmingAdopt}
                <RowConfirm oncancel={cancelAdopt} testid="authoring-adopt-confirm">
                    <span>{$_("dashboard.alerts.panel.authoring.adoptReplaceHint")}</span>
                    <div class="actions">
                        <button class="send-btn" type="button" data-testid="authoring-adopt-replace" onclick={adopt}>
                            {$_("dashboard.alerts.panel.authoring.adoptReplace")}
                        </button>
                        <button class="ghost-btn" type="button" data-testid="authoring-adopt-cancel" onclick={cancelAdopt}>
                            {$_("common.cancel")}
                        </button>
                    </div>
                </RowConfirm>
            {/if}
            <p class="payload-note">
                {$_("dashboard.alerts.panel.authoring.notArmed")}
            </p>
        </section>
    {/if}
</div>

<style>
    .authoring {
        display: flex;
        flex-direction: column;
        gap: var(--space-3);
    }
    .intro {
        margin: 0;
        font-size: 0.8rem;
        line-height: 1.5;
        color: var(--text-secondary);
    }
    .field {
        display: flex;
        flex-direction: column;
        gap: 0.25rem;
        min-width: 0;
    }
    .field-label {
        font-size: 0.75rem;
        color: var(--text-secondary);
    }
    .prose-input {
        width: 100%;
        min-width: 0;
        background: var(--bg-primary);
        border: 1px solid var(--input-border-color, var(--border-color));
        border-radius: var(--radius-sm);
        color: var(--text-primary);
        padding: var(--space-2);
        font-family: inherit;
        font-size: 0.85rem;
        resize: vertical;
    }
    .prose-input:disabled {
        opacity: 0.75;
    }
    .payload,
    .draft {
        display: flex;
        flex-direction: column;
        gap: var(--space-2);
        background: var(--bg-secondary);
        border-radius: var(--radius-sm);
        padding: var(--space-3);
    }
    .payload-heading {
        margin: 0;
        font-size: 0.7rem;
        font-weight: var(--font-bold);
        letter-spacing: 0.04em;
        text-transform: uppercase;
        color: var(--text-secondary);
    }
    .payload-list {
        display: grid;
        grid-template-columns: auto 1fr;
        gap: 0.25rem var(--space-3);
        margin: 0;
        font-size: 0.8rem;
    }
    .payload-list dt {
        color: var(--text-secondary);
    }
    .payload-list dd {
        margin: 0;
        min-width: 0;
        color: var(--text-primary);
        overflow-wrap: anywhere;
    }
    .payload-prose {
        white-space: pre-wrap;
    }
    .payload-note {
        margin: 0;
        font-size: 0.7rem;
        line-height: 1.5;
        color: var(--text-secondary);
    }
    .recipient {
        margin: 0;
        font-size: 0.75rem;
        color: var(--text-primary);
        overflow-wrap: anywhere;
    }
    .recipient--missing {
        color: var(--danger-ink);
    }
    .banner {
        display: flex;
        flex-direction: column;
        gap: 0.25rem;
        padding: var(--space-3);
        background: var(--bg-secondary);
        border-left: 3px solid var(--warning-color, var(--border-color));
        border-radius: var(--radius-sm);
        font-size: 0.8rem;
        line-height: 1.5;
    }
    .banner--refused {
        border-left-color: var(--danger-ink);
    }
    .banner span {
        color: var(--text-secondary);
    }
    .actions {
        display: flex;
        flex-wrap: wrap;
        gap: var(--space-2);
    }
    .send-btn {
        background: var(--btn-accent-bg);
        color: var(--btn-accent-text);
        border: none;
        padding: var(--space-2) var(--space-4);
        border-radius: var(--radius-sm);
        cursor: pointer;
        font-weight: var(--font-bold);
        font-size: 0.85rem;
    }
    .ghost-btn {
        background: none;
        color: var(--text-primary);
        border: 1px solid var(--border-color);
        padding: var(--space-2) var(--space-4);
        border-radius: var(--radius-sm);
        cursor: pointer;
        font-size: 0.85rem;
    }
    .send-btn:disabled,
    .ghost-btn:disabled {
        opacity: 0.75;
        cursor: not-allowed;
    }
    .sentence-text {
        margin: 0;
        font-size: 0.9rem;
        line-height: 1.5;
        color: var(--text-primary);
    }
    .notes {
        margin: 0;
        font-size: 0.75rem;
        line-height: 1.5;
        color: var(--text-secondary);
    }
    .refusals {
        font-size: 0.8rem;
        line-height: 1.5;
        color: var(--danger-ink);
    }
    .refusals ul {
        margin: var(--space-1) 0 0 0;
        padding-left: var(--space-4);
    }
    .refusals .refusal-field {
        color: var(--text-primary);
    }
    .visually-hidden {
        position: absolute;
        width: 1px;
        height: 1px;
        margin: -1px;
        overflow: hidden;
        clip-path: inset(50%);
        white-space: nowrap;
    }
</style>
