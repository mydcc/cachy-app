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
  FEAT-0389 -- the Super-Alert side panel shell.

  Owns four things no builder tab owns: the header that fixes the symbol and
  the evaluation anchor for the whole rule (price source and evaluation mode
  apply only where a condition reads them — a drawing rule reads neither); the
  tab strip and its lazy loader; the plain-language sentence; and the
  engine-failed banner. Each builder tab (FEAT-0028, FEAT-0030, FEAT-0390,
  FEAT-0391, FEAT-0394) edits `alertPanelState.draft` and lands into this shell
  without changing it. The drawing tab is the exception (FEAT-0752): it renders
  the seeded line read-only and leaves the draft alone.

  Dragging, resizing and viewport clamping are not implemented here:
  this component is the body of an `AlertPanelWindow`, and WindowFrame
  provides all of that once (ADR-0006).

  Escape and Tab-focus containment ARE implemented here, because WindowFrame
  does not provide either centrally yet: Escape-close is wired through
  WindowManager's own global handler (this panel is named there explicitly
  since it's `closeOnBlur: false`), and the Tab-trap below has no shared
  home to live in instead. Both should move out once WindowFrame grows the
  capability -- see the ADR-0006 gap noted in review on PR #2727.
-->

<script lang="ts">
    import type { Component } from "svelte";
    import { _ } from "../../locales/i18n";
    import { alertState } from "../../stores/alerts.svelte";
    import {
        DEFAULT_ALERT_PANEL_TABS,
        alertPanelState,
        refusalsForField,
        unclaimedRefusals,
        type AlertPanelTab,
    } from "../../stores/alertPanel.svelte";
    import { drawingStore } from "../../stores/drawings.svelte";
    import { marketState } from "../../stores/market.svelte";
    import { armDrawingAlert } from "../../services/alertEngine/createDrawingAlert";
    import { resolveMarketQuote } from "../../services/priceResolution";
    import { renderRuleSentence, type SentenceTranslator } from "../../lib/rules/ruleSentence";
    import { armRule, RuleStoreUnreadableError } from "../../services/alertEngine/armRule";
    import { clearRuleState } from "../../services/alertEngine/ruleStateStore";
    import type { EvaluationMode, PriceField, TimeframeString } from "../../lib/rules/types";
    import type { TranslationKey } from "../../locales/schema";
    import { uiState } from "../../stores/ui.svelte";
    import { logger } from "../../services/logger";
    import RuleLifecycleFields from "./RuleLifecycleFields.svelte";
    import VetoSection from "./veto/VetoSection.svelte";

let rootElement: HTMLElement | null = null;

    /**
     * One dynamic import per tab, so opening the panel pulls in the Manage tab
     * and nothing else. Written as a literal map rather than a computed
     * `import(\`./tabs/${tab}.svelte\`)`: Vite can only split what it can see
     * statically, and a template-literal import silently bundles the whole
     * directory into one chunk -- the acceptance criterion would then pass by
     * inspection and fail in the build.
     */
    const TAB_LOADERS: Record<AlertPanelTab, () => Promise<{ default: Component<{ symbol: string }> }>> = {
        templates: () => import("./tabs/TemplatesTab.svelte"),
        authoring: () => import("./tabs/AuthoringTab.svelte"),
        combo: () => import("./tabs/ComboTab.svelte"),
        price: () => import("./tabs/PriceTab.svelte"),
        indicators: () => import("./tabs/IndicatorsTab.svelte"),
        candlesticks: () => import("./tabs/CandlesticksTab.svelte"),
        drawing: () => import("./tabs/DrawingTab.svelte"),
        manage: () => import("./tabs/ManageTab.svelte"),
    };

    /**
     * Explicit key maps rather than `$_(\`rules.sentence.price.${field}\`)`: the
     * generated `TranslationKey` union is what catches a locale entry someone
     * deleted, and a computed key silently opts out of it.
     */
    const PRICE_FIELD_KEYS: Record<PriceField, TranslationKey> = {
        close: "rules.sentence.price.close",
        open: "rules.sentence.price.open",
        high: "rules.sentence.price.high",
        low: "rules.sentence.price.low",
        hl2: "rules.sentence.price.hl2",
        hlc3: "rules.sentence.price.hlc3",
    };

    const TAB_LABEL_KEYS: Record<AlertPanelTab, TranslationKey> = {
        templates: "dashboard.alerts.panel.tab.templates",
        authoring: "dashboard.alerts.panel.tab.authoring",
        combo: "dashboard.alerts.panel.tab.combo",
        price: "dashboard.alerts.panel.tab.price",
        indicators: "dashboard.alerts.panel.tab.indicators",
        candlesticks: "dashboard.alerts.panel.tab.candlesticks",
        drawing: "dashboard.alerts.panel.tab.drawing",
        manage: "dashboard.alerts.panel.tab.manage",
    };

    const PRICE_FIELDS: PriceField[] = ["close", "open", "high", "low", "hl2", "hlc3"];
    const TIMEFRAMES: TimeframeString[] = ["1m", "5m", "15m", "1h", "4h", "1d", "1w"];

    /**
     * FEAT-0477 — when the trigger candle is read.
     *
     * The same axis `TIMEFRAMES` sits on: the timeframe says *which* candle,
     * the mode says *when inside it*. Both are inside the document's content
     * hash, which is why this control belongs in the header beside them and not
     * in the lifecycle footer, where every field is deliberately unhashed.
     */
    const EVALUATION_MODES: EvaluationMode[] = ["close", "intrabar"];

    /** Explicit, for the same reason as `PRICE_FIELD_KEYS` above. */
    const EVALUATION_MODE_KEYS: Record<EvaluationMode, TranslationKey> = {
        close: "dashboard.alerts.panel.evaluationModeOption.close",
        intrabar: "dashboard.alerts.panel.evaluationModeOption.intrabar",
    };

    /** Fields the shell renders a control for, and can therefore anchor a
     *  refusal against -- each mapped to the id its messages live at.
     *
     *  One entry is the whole registration. `SHELL_FIELDS`, every control's aria
     *  wiring and the `fieldRefusals` snippet all read this map, and each of them
     *  takes a `ShellField`, so a header control for a field nobody registered
     *  does not compile.
     *
     *  It is a map and not a list because FEAT-0477 shipped the evaluation-mode
     *  select with the control but without the registration: its refusal showed
     *  up only in the catch-all below, and the select never went `aria-invalid`.
     *  Three loose literals per field made that possible -- the field name twice
     *  and a freely chosen id. The id is the dangerous one, because it is not
     *  derivable (`trigger_timeframe` anchors at `alert-refusal-timeframe`), so a
     *  typo in `aria-describedby` leaves a dangling IDREF: no type error, no
     *  failing test, no console warning, and the association a screen reader
     *  follows is simply gone.
     *
     *  `conditions` is deliberately NOT here, even though FEAT-0390's Price tab
     *  now anchors those refusals inline. A builder tab only renders while it is
     *  the open one -- a trader sitting on Manage with a refused condition would
     *  otherwise see nothing at all, which is the BUG-0382 shape this catch-all
     *  exists to prevent. Showing it in both places is the cheaper mistake. */
    const SHELL_REFUSAL_IDS = {
        symbol: "alert-refusal-symbol",
        trigger_timeframe: "alert-refusal-timeframe",
        evaluation_mode: "alert-refusal-evaluation-mode",
    } as const;

    type ShellField = keyof typeof SHELL_REFUSAL_IDS;

    const SHELL_FIELDS = Object.keys(SHELL_REFUSAL_IDS) as readonly ShellField[];

    /** Whether a registered field currently carries a refusal, for the control's
     *  `aria-invalid`. Typed on `ShellField` rather than `string`, so the field a
     *  control claims is checked against the registry. */
    function hasRefusal(field: ShellField): boolean {
        return refusalsForField(alertPanelState.refusals, field).length > 0;
    }

    let TabComponent = $state<Component<{ symbol: string }> | null>(null);
    let tabLoadFailed = $state(false);

    /**
     * Loads the active tab's chunk. `token` guards the race a fast tab switch
     * creates: two imports are then in flight, and without the check the
     * slower one wins and shows a tab the trader already left.
     */
    let loadToken = 0;
    $effect(() => {
        const tab = alertPanelState.activeTab;
        const token = ++loadToken;
        TabComponent = null;
        tabLoadFailed = false;
        TAB_LOADERS[tab]()
            .then((module) => {
                if (token !== loadToken) return;
                TabComponent = module.default;
            })
            .catch((error) => {
                if (token !== loadToken) return;
                logger.error("alerts", `failed to load alert panel tab: ${tab}`, error);
                tabLoadFailed = true;
            });
    });

    // The renderer composes its own keys from the document's shape, so the
    // cast is unavoidable here; `ruleSentence.test.ts` resolves the same keys
    // against the real locale files, which is the check the union would have
    // given us.
    const translate: SentenceTranslator = (key, values) =>
        $_(key as TranslationKey, { values: values || {} });

    let sentence = $derived(renderRuleSentence(alertPanelState.draft, translate));

    let hasCondition = $derived(
        !alertPanelState.incompleteConditions &&
            !alertPanelState.incompleteVeto &&
            (alertPanelState.draft.conditions.kind !== "group" ||
                alertPanelState.draft.conditions.of.length > 0),
    );

    /**
     * FEAT-0752 — a drawing draft hides the other builders.
     *
     * Leaving them visible would let a trader edit a price condition while the
     * arm button still built the drawing rule, which is the kind of
     * two-drafts-one-button confusion the footer exists to avoid. Manage stays
     * (FEAT-0542): it is a list, not a builder, and it is the way back to the
     * rules a trader came from.
     */
    let visibleTabs = $derived<readonly AlertPanelTab[]>(
        alertPanelState.drawingDraft
            ? ["drawing", "manage"]
            : DEFAULT_ALERT_PANEL_TABS,
    );

    // A remembered tab can stop existing: the panel keeps its last tab across
    // closes, and the drawing tab disappears with the seed. Fall back rather
    // than rendering a builder with nothing in it.
    $effect(() => {
        if (!visibleTabs.includes(alertPanelState.activeTab)) {
            // A drawing draft's strip holds Drawing and Manage; falling back
            // to a tab outside the strip would leave nothing selected.
            alertPanelState.activeTab = visibleTabs.includes("manage")
                ? "manage"
                : (visibleTabs[0] ?? "manage");
        }
    });

    /*
     * Manage is a list, not a builder: the heading, the lifecycle fields, the
     * sentence and the arm button describe a draft that tab does not show, and
     * they took the height the list needs. The banners stay -- a refusal or a
     * missing core must not vanish because the trader went to check the list.
     *
     * The veto editor itself stays mounted, only hidden: its local form and
     * `incompleteVeto` are arming state, not presentation. Unmounting it on a
     * tab switch silently discarded an unfinished suppression condition.
     */
    let builderFooter = $derived(alertPanelState.activeTab !== "manage");

    // `veto` is claimed only while its editor is visible. On Manage it is
    // hidden, so its refusals must fall back to the banner instead of vanishing.
    let otherRefusals = $derived(
        unclaimedRefusals(
            alertPanelState.refusals,
            alertPanelState.drawingDraft || !builderFooter
                ? SHELL_FIELDS
                : [...SHELL_FIELDS, "veto"],
        ),
    );
    let hasFooterBanners = $derived(
        alertPanelState.coreUnavailable || otherRefusals.length > 0,
    );

    function selectTab(tab: AlertPanelTab) {
        alertPanelState.activeTab = tab;
    }

    /**
     * Arrow-key movement across the tab strip, which is what `role="tablist"`
     * promises a screen-reader user. Without it the strip announces itself as
     * a tablist and then behaves like seven unrelated buttons.
     */
    function onTabKeydown(event: KeyboardEvent, index: number) {
        const delta = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
        if (delta === 0) return;
        event.preventDefault();
        const next = (index + delta + visibleTabs.length) % visibleTabs.length;
        selectTab(visibleTabs[next]);
        document.getElementById(`alert-tab-${visibleTabs[next]}`)?.focus();
    }

    /**
     * Tab-cycle focus containment. Escape-close is handled centrally by
     * WindowManager (which now treats `windowType: "alertpanel"` as
     * dismissible despite `closeOnBlur: false`) rather than here, so it
     * fires regardless of where focus currently is -- not just while it's
     * inside this panel.
     */
    function handleKeydown(event: KeyboardEvent) {
        if (event.key === "Tab" && rootElement) {
            const focusables = rootElement.querySelectorAll(
                "button:not([disabled]), summary, input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])"
            ) as NodeListOf<HTMLElement>;
            if (focusables.length > 0) {
                const first = focusables[0];
                const last = focusables[focusables.length - 1];
                if (event.shiftKey && document.activeElement === first) {
                    event.preventDefault();
                    last.focus();
                } else if (!event.shiftKey && document.activeElement === last) {
                    event.preventDefault();
                    first.focus();
                }
            }
        }
    }

    /**
     * FEAT-0752 — a drawing draft arms through the anchor path.
     *
     * The rule is rebuilt here with the price of this moment, so a panel left
     * open while the market moved cannot arm a direction that was true when
     * the chart was clicked. The footer's four fields travel with the request;
     * `armDrawingAlert` stays the only writer of a drawing rule.
     */
    function armDrawing(): void {
        const draft = alertPanelState.drawingDraft;
        if (!draft) return;

        const drawing = drawingStore.byId(draft.id);
        if (!drawing) {
            uiState.showToast($_("dashboard.alerts.panel.drawingMissing"), "error");
            return;
        }

        const accepted = alertPanelState.validateDraft();
        if (!accepted) return;

        /*
         * The ticker, not the chart's kline close the bell used to seed the
         * draft: the panel has no series of its own, and the market store is
         * the one price source both surfaces share. A stale tick would pick
         * the wrong side of the line, so it refuses instead of guessing.
         */
        const data = marketState.data[drawing.symbol];
        const quote = resolveMarketQuote(
            {
                lastPrice: data?.lastPrice,
                lastPriceUpdatedAt: data?.lastPriceUpdatedAt,
                lastPriceSource: data?.lastPriceSource,
            },
            Date.now(),
        );
        if (!quote.price) {
            uiState.showToast($_("chartView.drawings.alertNoPrice"), "error");
            return;
        }
        if (quote.stale) {
            uiState.showToast($_("dashboard.alerts.panel.priceStale"), "error");
            return;
        }

        const result = armDrawingAlert({
            id: alertPanelState.draft.id,
            drawing,
            timeframe: accepted.trigger_timeframe,
            currentPrice: quote.price,
            nowMs: Date.now(),
            name: accepted.name || undefined,
            evaluationMode: accepted.evaluation_mode,
            provenance: accepted.provenance,
            lifecycle: {
                frequency: accepted.frequency,
                valid_until_ms: accepted.valid_until_ms,
                trigger_methods: accepted.trigger_methods,
                note: accepted.note,
            },
        });

        if (result.ok) {
            clearRearmedState(accepted.id);
            alertPanelState.continueAfterArm();
            alertState.rulesVersion += 1;
            uiState.showToast($_("dashboard.alerts.panel.armed"), "success");
            return;
        }

        // The chart's own refusals: this is the same path, so the reason a
        // trader sees must not depend on which surface they came from.
        uiState.showToast(
            $_(
                result.reason === "drawing-has-no-level"
                    ? "chartView.drawings.alertNoLevel"
                    : result.reason === "drawing-anchor-not-persisted"
                      ? "chartView.drawings.alertAnchorFailed"
                      : "chartView.drawings.alertOnTheLine",
            ),
            "error",
        );
    }

    /**
     * A rule loaded from History was disarmed by the firing path. Pressing
     * Arm must forget that fire state, or a `once` rule is stored enabled and
     * can never announce again — the core refuses while `fired_count` is set.
     * Called only after a successful write; a failed arm must not spend the
     * trader's history.
     */
    function clearRearmedState(ruleId: string) {
        if (!alertPanelState.rearmedFromDisarmed) return;
        clearRuleState(ruleId);
        alertPanelState.rearmedFromDisarmed = false;
    }

    function arm() {
        if (alertPanelState.drawingDraft) {
            armDrawing();
            return;
        }
        // FEAT-0813: an unfinished combo leaf is left out of the draft, so the
        // draft is not the rule on screen. The button is disabled too; this
        // keeps a keyboard or programmatic arm from slipping past it.
        if (alertPanelState.incompleteConditions || alertPanelState.incompleteVeto) return;
        const accepted = alertPanelState.validateDraft();
        if (!accepted) return;
        try {
            armRule(accepted);
            clearRearmedState(accepted.id);
            // For a new draft the stored rule keeps this id; the next press gets its own.
            alertPanelState.continueAfterArm();
            // FEAT-0399: Manage derives its list from the rule store, and
            // localStorage is not reactive. Without this bump the alarm is
            // armed and evaluated while the list the trader checks it against
            // still shows the state from before they armed it.
            alertState.rulesVersion += 1;
            uiState.showToast($_("dashboard.alerts.panel.armed"), "success");
        } catch (e) {
            const key: TranslationKey =
                e instanceof RuleStoreUnreadableError
                    ? (e.translationKey as TranslationKey)
                    : "dashboard.alerts.panel.storeUnreadable";
            logger.error("alerts", "failed to arm rule", e);
            uiState.showToast($_(key), "error");
        }
    }
</script>

<!--
  role/aria-label are not decoration: the Tab-trap below hangs off this
  element's keydown, and a container that handles keys without a role is a
  thing a screen reader cannot announce or reach (a11y_no_static_element_
  interactions). `region` rather than `dialog` -- WindowFrame owns the
  window's own role, and this panel is deliberately not modal.
-->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div
    class="alert-panel"
    role="region"
    aria-label={$_("dashboard.alerts.panel.title")}
    bind:this={rootElement}
    onkeydown={handleKeydown}
>
    <!--
      BUG-0382: while the engine failed to load, rules are stored but nothing
      evaluates them. In the shell rather than in a tab, so it stays on screen
      whichever builder the trader is in.
    -->
    {#if alertState.engineStatus === "failed"}
        <div class="banner banner--warning" role="alert">
            {$_("dashboard.alerts.engineUnavailableHint")}
        </div>
    {/if}

    <!--
      One field's refusal messages, at exactly the id `SHELL_REFUSAL_IDS` gives
      it. A snippet rather than three near-identical blocks: the element's `id`
      and the refusals listed inside it then come from the same lookup the
      control's `aria-describedby` reads, so the association a screen reader
      follows cannot go stale on one side only.

      Declared outside `<header>` although all three call sites are inside it:
      the header is a grid whose first cell spans the row via
      `.field:first-child`, and a declaration that renders nothing still has no
      business sitting among the cells that rule counts.
    -->
    {#snippet fieldRefusals(field: ShellField)}
        <div class="field-refusals" id={SHELL_REFUSAL_IDS[field]}>
            {#each refusalsForField(alertPanelState.refusals, field) as refusal (refusal.code + refusal.field)}
                <span class="refusal">{$_(refusal.i18n_key as TranslationKey, { values: { field: refusal.field } })}</span>
            {/each}
        </div>
    {/snippet}

    <header class="panel-header">
        <label class="field">
            <span class="field-label">{$_("dashboard.alerts.panel.symbol")}</span>
            <input
                class="field-input"
                type="text"
                value={alertPanelState.draft.symbol}
                oninput={(e) => alertPanelState.setSymbol(e.currentTarget.value)}
                disabled={alertPanelState.drawingDraft !== null}
                title={alertPanelState.drawingDraft
                    ? $_("dashboard.alerts.panel.drawing.symbolFixed")
                    : undefined}
                aria-invalid={hasRefusal("symbol")}
                aria-describedby={SHELL_REFUSAL_IDS.symbol}
            />
            {@render fieldRefusals("symbol")}
            {#if alertPanelState.drawingDraft}
                <!--
                  A disabled control is skipped by keyboard and its `title` is
                  not reliably announced, so the reason is visible text too.
                -->
                <span class="field-hint">
                    {$_("dashboard.alerts.panel.drawing.symbolFixed")}
                </span>
            {/if}
        </label>

        <label class="field">
            <span class="field-label">{$_("dashboard.alerts.panel.priceSource")}</span>
            <select
                class="field-input"
                bind:value={alertPanelState.priceField}
                disabled={alertPanelState.drawingDraft !== null}
                title={alertPanelState.drawingDraft
                    ? $_("dashboard.alerts.panel.drawing.symbolFixed")
                    : undefined}
            >
                {#each PRICE_FIELDS as field (field)}
                    <option value={field}>{$_(PRICE_FIELD_KEYS[field])}</option>
                {/each}
            </select>
        </label>

        <label class="field">
            <span class="field-label">{$_("dashboard.alerts.panel.timeframe")}</span>
            <select
                class="field-input"
                value={alertPanelState.draft.trigger_timeframe}
                onchange={(e) => alertPanelState.setTimeframe(e.currentTarget.value)}
                aria-invalid={hasRefusal("trigger_timeframe")}
                aria-describedby={SHELL_REFUSAL_IDS.trigger_timeframe}
            >
                {#each TIMEFRAMES as tf (tf)}
                    <option value={tf}>{tf}</option>
                {/each}
                {#if !TIMEFRAMES.includes(alertPanelState.draft.trigger_timeframe)}
                    <!-- A chart timeframe the panel does not list (30m, 6h, …)
                         still has to render, or the select looks empty while
                         the rule arms on that value. -->
                    <option value={alertPanelState.draft.trigger_timeframe}>
                        {alertPanelState.draft.trigger_timeframe}
                    </option>
                {/if}
            </select>
            {@render fieldRefusals("trigger_timeframe")}
        </label>

        <label class="field field--wide">
            <span class="field-label">{$_("dashboard.alerts.panel.evaluationMode")}</span>
            <select
                class="field-input"
                value={alertPanelState.draft.evaluation_mode ?? "close"}
                onchange={(e) =>
                    alertPanelState.setEvaluationMode(e.currentTarget.value as EvaluationMode)}
                disabled={alertPanelState.drawingDraft !== null}
                title={alertPanelState.drawingDraft
                    ? $_("dashboard.alerts.panel.drawing.symbolFixed")
                    : undefined}
                aria-invalid={hasRefusal("evaluation_mode")}
                aria-describedby={SHELL_REFUSAL_IDS.evaluation_mode}
            >
                {#each EVALUATION_MODES as mode (mode)}
                    <option value={mode}>{$_(EVALUATION_MODE_KEYS[mode])}</option>
                {/each}
            </select>
            {@render fieldRefusals("evaluation_mode")}
            <!--
              Shown only for `intrabar`, and not as a refusal: nothing is wrong
              with the choice, but a trader has to know *before* arming that
              this alarm can fire on a value the candle later takes back
              (FEAT-0477 AC5). Attaching it to the closed-candle default too
              would train the eye to skip it, which is how a warning stops
              being one.
            -->
            {#if alertPanelState.draft.evaluation_mode === "intrabar"}
                <span class="field-hint">
                    {$_("dashboard.alerts.panel.evaluationModeHint")}
                </span>
            {/if}
        </label>
    </header>

    <div class="tab-strip" role="tablist" aria-label={$_("dashboard.alerts.panel.tabs")}>
        {#each visibleTabs as tab, index (tab)}
            <button
                id="alert-tab-{tab}"
                role="tab"
                type="button"
                aria-selected={alertPanelState.activeTab === tab}
                aria-controls="alert-tab-panel"
                tabindex={alertPanelState.activeTab === tab ? 0 : -1}
                class:active={alertPanelState.activeTab === tab}
                onclick={() => selectTab(tab)}
                onkeydown={(e) => onTabKeydown(e, index)}
            >
                {$_(TAB_LABEL_KEYS[tab])}
            </button>
        {/each}
    </div>

    <div
        class="tab-body"
        id="alert-tab-panel"
        role="tabpanel"
        tabindex="-1"
        aria-labelledby="alert-tab-{alertPanelState.activeTab}"
    >
        {#if tabLoadFailed}
            <div class="banner banner--warning" role="alert">
                {$_("dashboard.alerts.panel.tabLoadFailed")}
            </div>
        {:else if TabComponent}
            <TabComponent symbol={alertPanelState.draft.symbol} />
        {:else}
            <div class="loading" role="status">{$_("dashboard.alerts.panel.loading")}</div>
        {/if}
    </div>

    <footer
        class="panel-footer"
        class:panel-footer--banners-only={!builderFooter}
        class:panel-footer--hidden={!builderFooter && !hasFooterBanners}
    >
        {#if builderFooter}
        <h3 class="footer-heading">
            {$_(
                alertPanelState.isEditing
                    ? "dashboard.alerts.panel.editingAlert"
                    : "dashboard.alerts.panel.newAlert",
            )}
        </h3>
        <!--
          The lifecycle fields sit above the sentence, in the one footer every
          builder tab shares: frequency, expiry, channels and note are per-rule
          regardless of which tab wrote the condition.
        -->
        <RuleLifecycleFields />
        {/if}

        <!--
          FEAT-0814 -- the veto belongs to the rule, not to one builder, so it
          sits in the shared footer. Keyed on the draft object: a reset or a
          rule loaded for editing replaces the draft, and the section must
          read the new one instead of writing its old form over it.

          Hidden, not unmounted, on Manage: the local form and
          `incompleteVeto` are arming state. A tab change must not discard an
          unfinished suppression condition and make the rule armable again.
        -->
        {#if !alertPanelState.drawingDraft}
            <div class="veto-mount" hidden={!builderFooter}>
                {#key alertPanelState.draft}
                    <VetoSection {translate} />
                {/key}
            </div>
        {/if}

        {#if builderFooter}
        <!--
          The rule in words, above the arm button and never behind a toggle.
          For every builder except a drawing draft this is what a trader arms
          from: the sentence is rendered from the document the core will be
          handed, so the two cannot drift apart. A drawing draft hides it
          deliberately — its seeded condition is a snapshot while the arm press
          rebuilds the rule from the live line (FEAT-0752) — and the Drawing
          tab's own text is the readable form.
        -->
        <div class="sentence" aria-live="polite">
            {#if !alertPanelState.drawingDraft}
                <span class="sentence-label">{$_("dashboard.alerts.panel.sentenceLabel")}</span>
                <p class="sentence-text">{sentence}</p>
            {/if}
        </div>
        {/if}

        {#if alertPanelState.coreUnavailable}
            <div class="banner banner--warning" role="alert">
                {$_("dashboard.alerts.panel.coreUnavailable")}
            </div>
        {/if}

        <!--
          Refusals no header control claimed -- typically against a field a
          builder tab owns. Shown rather than dropped: a refused arm with
          nothing on screen explaining it is the shape of BUG-0382.
        -->
        {#if otherRefusals.length > 0}
            <div class="banner banner--warning" role="alert">
                <strong>{$_("dashboard.alerts.panel.otherRefusals")}</strong>
                <ul>
                    {#each otherRefusals as refusal (refusal.code + refusal.field)}
                        <li><code>{refusal.field}</code> — {$_(refusal.i18n_key as TranslationKey, { values: { field: refusal.field } })}</li>
                    {/each}
                </ul>
            </div>
        {/if}

        {#if builderFooter}
        <button
            class="arm-btn"
            type="button"
            onclick={arm}
            disabled={!hasCondition}
            title={hasCondition
                ? undefined
                : alertPanelState.incompleteConditions || alertPanelState.incompleteVeto
                  ? $_("dashboard.alerts.panel.armIncomplete")
                  : $_("dashboard.alerts.panel.armDisabled")}
        >
            {$_("dashboard.alerts.panel.arm")}
        </button>
        {/if}
    </footer>
</div>

<style>
    .alert-panel {
        display: flex;
        flex-direction: column;
        height: 100%;
        min-height: 0;
        gap: var(--space-3);
        padding: var(--space-3);
        color: var(--text-primary);
    }
    .banner {
        padding: var(--space-3);
        background: var(--bg-secondary);
        border-radius: var(--radius-sm);
        font-size: 0.85rem;
        line-height: 1.5;
    }
    .banner--warning {
        border-left: 3px solid var(--warning-color, var(--border-color));
    }
    .banner ul {
        margin: var(--space-2) 0 0 0;
        padding-left: var(--space-4);
    }
    .panel-header {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: var(--space-2);
    }
    .field {
        display: flex;
        flex-direction: column;
        gap: 0.25rem;
        min-width: 0;
    }
    .field:first-child {
        grid-column: 1 / -1;
    }
    .field-label {
        font-size: 0.75rem;
        color: var(--text-secondary);
    }
    .field-input {
        width: 100%;
        min-width: 0;
        background: var(--bg-primary);
        border: 1px solid var(--border-color);
        color: var(--text-primary);
        padding: var(--space-2);
        border-radius: var(--radius-sm);
    }
    .field-input[aria-invalid="true"] {
        border-color: var(--danger-color);
    }
    .field-refusals:empty {
        display: none;
    }
    .refusal {
        display: block;
        color: var(--danger-color);
        font-size: 0.75rem;
        line-height: 1.4;
    }
    .tab-strip {
        display: flex;
        flex-wrap: wrap;
        gap: 0.25rem;
        border-bottom: 1px solid var(--border-color);
    }
    .tab-strip button {
        background: none;
        border: none;
        border-bottom: 2px solid transparent;
        padding: var(--space-2);
        color: var(--text-secondary);
        cursor: pointer;
        font-size: 0.8rem;
    }
    .tab-strip button.active {
        color: var(--text-primary);
        border-bottom-color: var(--accent-color);
    }
    .tab-body {
        flex: 1 1 auto;
        /*
          A floor, not `min-height: 0`. With zero the body is the first thing the
          flex column sacrifices, so a footer that grows squeezes the builder off
          screen entirely rather than scrolling it — which is what happened when
          the FEAT-0393 lifecycle fields landed.
        */
        min-height: 8rem;
        overflow-y: auto;
    }
    .loading {
        padding: var(--space-6);
        text-align: center;
        color: var(--text-secondary);
        font-size: 0.85rem;
    }
    .panel-footer {
        display: flex;
        flex-direction: column;
        gap: var(--space-2);
        border-top: 1px solid var(--border-color);
        padding-top: var(--space-3);
    }
    /* Only banners left: no rule above an empty footer. */
    .panel-footer--banners-only {
        border-top: none;
        padding-top: 0;
    }
    /* No builder and no banner: remove the flex item and its parent gap.
       The hidden veto stays mounted inside it, so no arming state is lost. */
    .panel-footer--hidden {
        display: none;
    }
    .veto-mount[hidden] {
        display: none;
    }
    .footer-heading {
        margin: 0;
        color: var(--text-secondary);
        font-size: 0.75rem;
        font-weight: var(--font-bold);
        letter-spacing: 0.04em;
        text-transform: uppercase;
    }
    .sentence {
        background: var(--bg-secondary);
        border-radius: var(--radius-sm);
        padding: var(--space-3);
    }
    .sentence-label {
        font-size: 0.7rem;
        text-transform: uppercase;
        letter-spacing: 0.04em;
        color: var(--text-secondary);
    }
    .sentence-text {
        margin: var(--space-1) 0 0 0;
        font-size: 0.9rem;
        line-height: 1.5;
    }
    .arm-btn {
        background: var(--accent-color);
        color: var(--bg-primary);
        border: none;
        padding: var(--space-3);
        border-radius: var(--radius-sm);
        cursor: pointer;
        font-weight: var(--font-bold);
    }
    .arm-btn:disabled {
        opacity: 0.5;
        cursor: not-allowed;
    }
</style>
