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
  FEAT-0389 -- the alert composer's shell.
  FEAT-0843 -- rebuilt as the rule inspector (FEAT-0842).

  A rule is shown in layers rather than in builder tabs:

  ① Signal  -- what the rule watches: the market and candle in the header,
               the condition list and the veto in the section.
  ② Notify  -- how it reports: channels, frequency, expiry, note.
  ③ Trade   -- what a bot adds to the same signal: order, exits, firing
               and limits. An alert never trades; the section promotes the
               stored alert, or creates a paused bot from the rule on
               screen (FEAT-0844, FEAT-0845). A stored bot opens here with
               all three, and the footer saves it (FEAT-0846).

  The header's level badge and each section's scope chip answer, at all
  times, whether the open rule only notifies or also trades, and which
  settings act on which (ADR-0020: a bot is the same document with an order
  attached). The header fixes the evaluation anchor for the whole rule --
  timeframe and evaluation instant are inside the content hash, which is why
  they sit there and not among the lifecycle fields.

  Templates and the AI draft are ways to start a draft: they take the body
  over and hand a document back. The sections stay mounted while they do, so
  an unfinished condition or veto is not lost by looking at a template.

  Dragging, resizing and viewport clamping are not implemented here: this
  component is the body of an `AlertPanelWindow`, and WindowFrame provides all
  of that once (ADR-0006). Escape-close is wired through WindowManager's global
  handler for the composer, and through `ControlCenterView` where the desk is
  the host (FEAT-0848); the Tab-trap below has no shared home yet.
-->

<script lang="ts">
    import type { Component } from "svelte";
    import { flushSync } from "svelte";
    import { _ } from "../../locales/i18n";
    import { refusalFieldLabel, refusalText } from "../../lib/alerts/refusalFieldLabel";
    import { alertState, gridEditorContext } from "../../stores/alerts.svelte";
    import {
        alertPanelState,
        refusalsForField,
        unclaimedRefusals,
        type AlertPanelMode,
    } from "../../stores/alertPanel.svelte";
    import { drawingStore } from "../../stores/drawings.svelte";
    import { marketState } from "../../stores/market.svelte";
    import { armDrawingAlert } from "../../services/alertEngine/createDrawingAlert";
    import { resolveMarketQuote } from "../../services/priceResolution";
    import { renderRuleSentence, type SentenceTranslator } from "../../lib/rules/ruleSentence";
    import { armRule, RuleStoreUnreadableError } from "../../services/alertEngine/armRule";
    import { clearRuleState } from "../../services/alertEngine/ruleStateStore";
    import type { Condition, EvaluationMode, GridDocument, TimeframeString } from "../../lib/rules/types";
    import type { TranslationKey } from "../../locales/schema";
    import type { GridEditorContext } from "../../services/alertEngine/editGrid";
    import { uiState } from "../../stores/ui.svelte";
    import { logger } from "../../services/logger";
    import { isLiveGrid } from "../../services/alertEngine/botAccount";
    import RuleLifecycleFields from "./RuleLifecycleFields.svelte";
    import AlertBanner from "./AlertBanner.svelte";
    import VetoSection from "./veto/VetoSection.svelte";
    import InspectorSection from "./inspector/InspectorSection.svelte";
    import Segmented from "./inspector/Segmented.svelte";
    import SignalConditions from "./inspector/SignalConditions.svelte";
    import TradeSection from "./inspector/TradeSection.svelte";
    import DrawingTab from "./tabs/DrawingTab.svelte";

    type StarterMode = Exclude<AlertPanelMode, "build">;

    /**
     * FEAT-0848 — whether Tab is contained inside the inspector.
     *
     * True in the composer, which is a window: its body traps Tab so focus
     * does not wander behind it. False in the desk, where the inspector sits
     * beside the list and keyboard focus has to reach the list.
     */
    let { trapFocus = true, onOpenDesk }: {
        trapFocus?: boolean;
        /**
         * FEAT-0848 — how the Trade section reaches the Automation desk. The
         * composer's window supplies it; the desk's pane does not, because the
         * list beside it is the desk. Passing it instead of importing it keeps
         * the desk out of an import cycle with this component.
         */
        onOpenDesk?: () => void;
    } = $props();

    let rootElement: HTMLElement | null = null;

    /**
     * One dynamic import per starter, so opening the composer pulls in
     * neither the template library nor the AI draft until it is asked for.
     * Written as a literal map rather than a computed
     * a computed `import()` of `./tabs/${name}.svelte`: Vite can only split what it can see
     * statically, and a template-literal import silently bundles the whole
     * directory into one chunk.
     */
    const STARTER_LOADERS: Record<StarterMode, () => Promise<{ default: Component<{ symbol: string }> }>> = {
        templates: () => import("./tabs/TemplatesTab.svelte"),
        authoring: () => import("./tabs/AuthoringTab.svelte"),
    };

    const STARTERS: readonly StarterMode[] = ["templates", "authoring"];

    const STARTER_LABEL_KEYS: Record<StarterMode, TranslationKey> = {
        templates: "dashboard.alerts.panel.tab.templates",
        authoring: "dashboard.alerts.panel.tab.authoring",
    };

    const TIMEFRAMES: TimeframeString[] = ["1m", "5m", "15m", "1h", "4h", "1d", "1w"];

    /**
     * FEAT-0477 — when the trigger candle is read. The timeframe says *which*
     * candle, the mode says *when inside it*; both are inside the document's
     * content hash, which is why this control belongs in the header beside
     * the timeframe and not among the lifecycle fields.
     */
    const EVALUATION_MODES: EvaluationMode[] = ["close", "intrabar"];

    /**
     * Explicit key maps rather than a key composed from `mode`: the generated
     * `TranslationKey` union is what catches a locale entry someone deleted,
     * and a computed key silently opts out of it.
     */
    const EVALUATION_MODE_KEYS: Record<EvaluationMode, TranslationKey> = {
        close: "dashboard.alerts.inspector.evaluation.close",
        intrabar: "dashboard.alerts.inspector.evaluation.intrabar",
    };
    const EVALUATION_MODE_TITLE_KEYS: Record<EvaluationMode, TranslationKey> = {
        close: "dashboard.alerts.panel.evaluationModeOption.close",
        intrabar: "dashboard.alerts.panel.evaluationModeOption.intrabar",
    };

    /** Fields the header renders a control for, and can therefore anchor a
     *  refusal against -- each mapped to the id its messages live at.
     *
     *  One entry is the whole registration. `SHELL_FIELDS`, every control's aria
     *  wiring and the `fieldRefusals` snippet all read this map, and each of them
     *  takes a `ShellField`, so a header control for a field nobody registered
     *  does not compile. The id is not derivable (`trigger_timeframe` anchors at
     *  `alert-refusal-timeframe`), so a typo in `aria-describedby` would leave a
     *  dangling IDREF a screen reader follows into nothing.
     *
     *  `conditions` is deliberately NOT here. The condition list can be locked
     *  on a document it cannot show, and a refusal there must still reach the
     *  trader through the catch-all; showing it twice is the cheaper mistake
     *  (BUG-0382). */
    const SHELL_REFUSAL_IDS = {
        symbol: "alert-refusal-symbol",
        trigger_timeframe: "alert-refusal-timeframe",
        evaluation_mode: "alert-refusal-evaluation-mode",
    } as const;

    type ShellField = keyof typeof SHELL_REFUSAL_IDS;

    const SHELL_FIELDS = Object.keys(SHELL_REFUSAL_IDS) as readonly ShellField[];

    /** Whether a registered field currently carries a refusal, for the control's
     *  `aria-invalid`. Typed on `ShellField`, so the field a control claims is
     *  checked against the registry. */
    function hasRefusal(field: ShellField): boolean {
        return refusalsForField(alertPanelState.refusals, field).length > 0;
    }

    let StarterComponent = $state<Component<{ symbol: string }> | null>(null);
    let starterLoadFailed = $state(false);

    /**
     * Loads the open starter's chunk. `token` guards the race a fast switch
     * creates: two imports are then in flight, and without the check the
     * slower one wins and shows a starter the trader already left.
     */
    let loadToken = 0;
    $effect(() => {
        const mode = alertPanelState.mode;
        const token = ++loadToken;
        StarterComponent = null;
        starterLoadFailed = false;
        if (mode === "build") return;
        STARTER_LOADERS[mode]()
            .then((module) => {
                if (token !== loadToken) return;
                StarterComponent = module.default;
            })
            .catch((error) => {
                if (token !== loadToken) return;
                logger.error("alerts", `failed to load alert panel starter: ${mode}`, error);
                starterLoadFailed = true;
            });
    });

    // The renderer composes its own keys from the document's shape, so the
    // cast is unavoidable here; `ruleSentence.test.ts` resolves the same keys
    // against the real locale files, which is the check the union would have
    // given us.
    const translate: SentenceTranslator = (key, values) =>
        $_(key as TranslationKey, { values: values || {} });

    let sentence = $derived(renderRuleSentence(alertPanelState.draft, translate));

    let building = $derived(alertPanelState.mode === "build");
    /** FEAT-0850 — the composer shows the grid editor instead of a rule. */
    let gridMode = $derived(alertPanelState.gridMode);
    /** BUG-0915 — a stored live grid sends real orders; a new one is paper. */
    let liveGrid = $derived(
        alertPanelState.gridSnapshot !== null && isLiveGrid(alertPanelState.gridSnapshot),
    );

    /*
     * The grid editor is loaded on first use, as the starters are: a trader
     * who never opens a grid in the composer does not pay for it.
     */
    let GridHost = $state<Component<{
        grid: GridDocument | null;
        context: GridEditorContext;
        startable?: boolean;
        defaultSymbol?: string;
        onedit?: () => void;
        onsaved: (written: GridDocument, started: boolean) => void;
        oncancel: () => void;
    }> | null>(null);
    let gridHostFailed = $state(false);

    $effect(() => {
        if (!gridMode || GridHost) return;
        let cancelled = false;
        gridHostFailed = false;
        import("./bots/GridEditorHost.svelte")
            .then((module) => {
                if (!cancelled) GridHost = module.default;
            })
            .catch((e) => {
                logger.error("alerts", "grid editor could not be loaded", e);
                if (!cancelled) gridHostFailed = true;
            });
        return () => {
            cancelled = true;
        };
    });

    // BUG-0938: both ask only over unsaved input. A clean draft is replaced
    // within the click, without an await.
    async function newGrid() {
        if (alertPanelState.hasUnsavedDraft && !(await alertPanelState.confirmDiscard())) return;
        alertPanelState.startGrid();
    }

    /**
     * A saved grid stays open, so the next press edits what was written. A
     * started one is running and may no longer be edited, so the composer
     * goes back to a new alert rather than show a form that would refuse.
     */
    function gridSaved(written: GridDocument, started: boolean) {
        uiState.showToast(
            $_(started ? "settings.automation.grid.savedAndStarted" : "settings.automation.grid.saved", {
                values: { name: written.name },
            }),
            "success",
        );
        if (started) {
            alertPanelState.reset(written.symbol);
            return;
        }
        alertPanelState.loadGridForEdit(written.id);
    }
    let drawing = $derived(alertPanelState.drawingDraft !== null);

    let hasCondition = $derived(
        !alertPanelState.incompleteConditions &&
            !alertPanelState.incompleteVeto &&
            (alertPanelState.draft.conditions.kind !== "group" ||
                alertPanelState.draft.conditions.of.length > 0),
    );

    /** Leaves in the condition tree, for the Signal section's summary. */
    function leafCount(condition: Condition | undefined): number {
        if (!condition) return 0;
        return condition.kind === "group"
            ? condition.of.reduce((sum, child) => sum + leafCount(child), 0)
            : 1;
    }

    let signalSummary = $derived.by(() => {
        if (drawing) return $_("dashboard.alerts.inspector.summary.drawing");
        const conditions = alertPanelState.draft.conditions;
        const count = leafCount(conditions);
        const parts = [
            count === 0
                ? $_("dashboard.alerts.inspector.summary.noCondition")
                : $_("dashboard.alerts.inspector.summary.conditions", { values: { count } }),
        ];
        if (count > 1 && conditions.kind === "group") {
            parts.push($_(`dashboard.alerts.inspector.op.${conditions.op}` as TranslationKey));
        }
        if (alertPanelState.draft.veto) parts.push($_("dashboard.alerts.inspector.summary.veto"));
        return parts.join(" · ");
    });

    // Open by default; folding is the trader's choice. A refused arm opens
    // the section the refusal points into, so the reason is on screen.
    let signalOpen = $state(true);
    let refusedRowEl: HTMLElement | null = null;

    // The temporary tab stop focusRefused sets does not outlive the refusals.
    $effect(() => {
        if (alertPanelState.refusals.length === 0 && refusedRowEl) {
            refusedRowEl.removeAttribute("tabindex");
            refusedRowEl = null;
        }
    });
    $effect(() => {
        const refused = alertPanelState.refusals.some(
            (r) => r.field.startsWith("conditions") || r.field.startsWith("veto"),
        );
        if (refused) signalOpen = true;
    });

    /*
     * The veto is claimed only while its editor is on screen: in a starter
     * mode or on a drawing draft it is hidden or absent, and its refusals must
     * fall back to the banner instead of vanishing.
     */
    let otherRefusals = $derived(
        unclaimedRefusals(
            alertPanelState.refusals,
            drawing || !building ? SHELL_FIELDS : [...SHELL_FIELDS, "veto"],
        ),
    );

    function openStarter(mode: StarterMode) {
        alertPanelState.mode = alertPanelState.mode === mode ? "build" : mode;
    }

    async function startNew() {
        if (alertPanelState.hasUnsavedDraft && !(await alertPanelState.confirmDiscard())) return;
        alertPanelState.startSignal(alertPanelState.draft.symbol);
    }

    /**
     * Tab-cycle focus containment. Escape-close is handled centrally by
     * WindowManager (which now treats `windowType: "alertpanel"` as
     * dismissible despite `closeOnBlur: false`) rather than here, so it
     * fires regardless of where focus currently is -- not just while it's
     * inside this panel.
     */
    function handleKeydown(event: KeyboardEvent) {
        if (!trapFocus) return;
        if (event.key === "Tab" && rootElement) {
            // FEAT-0982 — only what Tab can actually reach: nothing in a hidden
            // section or a folded one, or the cycle's ends are never met.
            const focusables = Array.from(
                rootElement.querySelectorAll<HTMLElement>(
                    "button:not([disabled]), summary, input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])",
                ),
            ).filter((node) => {
                if (node.closest("[hidden], [inert]")) return false;
                const folded = node.closest("details:not([open])");
                return !folded || (node.tagName === "SUMMARY" && node.parentElement === folded);
            });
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
    function armDrawing(savedOnly: boolean): void {
        const draft = alertPanelState.drawingDraft;
        if (!draft) return;

        const drawing = drawingStore.byId(draft.id);
        if (!drawing) {
            uiState.showToast($_("dashboard.alerts.panel.drawingMissing"), "error");
            return;
        }

        const accepted = alertPanelState.validateDraft();
        if (!accepted) {
            focusRefused();
            return;
        }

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
            uiState.showToast($_(savedOnly ? "dashboard.alerts.panel.saved" : "dashboard.alerts.panel.armed"), "success");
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

    /*
      FEAT-0982 — a refused press lands on what that press marked. The trade
      section's marks are its own answer, reset on every press; the header
      fields and combo rows carry the core's refusals. A mark an earlier press
      left elsewhere, or one a leaf sets on its own input, is not the answer.
    */
    function focusRefused(fromTrade = false): void {
        flushSync();
        const find = (selector: string) => rootElement?.querySelector<HTMLElement>(selector);
        const marked =
            (fromTrade ? find('[data-testid="section-trade"] [aria-invalid="true"]') : null) ??
            find('[data-testid="inspector-head"] [aria-invalid="true"], [data-testid="combo-leaf"][aria-describedby]');
        if (!marked) return;
        for (let d = marked.closest("details"); d; d = d.parentElement?.closest("details") ?? null) d.open = true;
        // A radiogroup is not focusable itself; its checked radio is.
        const target =
            (marked.getAttribute("role") === "radiogroup"
                ? marked.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]')
                : null) ?? marked;
        if (!target.matches("input, select, textarea, button")) {
            if (refusedRowEl && refusedRowEl !== target) refusedRowEl.removeAttribute("tabindex");
            refusedRowEl = target;
            target.setAttribute("tabindex", "-1");
        }
        target.focus();
    }

    function arm() {
        // FEAT-0846: a bot is saved through section ③, which owns its order
        // and checks it; writing the draft here would skip both, and the
        // derived-version rule for a bot that holds a position.
        if (alertPanelState.editingBot) {
            if (alertPanelState.saveBot?.() === false) focusRefused(true);
            return;
        }
        // FEAT-0991 — read before the arm resets it: saving an alarm that is
        // already armed says "saved", a re-arm of a paused one still says "armed".
        // Taken ahead of the drawing branch so both paths agree with the button.
        const savedOnly = alertPanelState.isEditing && !alertPanelState.rearmedFromDisarmed;
        if (alertPanelState.drawingDraft) {
            armDrawing(savedOnly);
            return;
        }
        // FEAT-0813: an unfinished combo leaf is left out of the draft, so the
        // draft is not the rule on screen. The button is disabled too; this
        // keeps a keyboard or programmatic arm from slipping past it.
        if (alertPanelState.incompleteConditions || alertPanelState.incompleteVeto) return;
        const accepted = alertPanelState.validateDraft();
        if (!accepted) {
            focusRefused();
            return;
        }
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
            uiState.showToast($_(savedOnly ? "dashboard.alerts.panel.saved" : "dashboard.alerts.panel.armed"), "success");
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
  role/aria-label are not decoration: the Tab-trap hangs off this element's
  keydown, and a container that handles keys without a role is a thing a
  screen reader cannot announce or reach. `region` rather than `dialog` --
  WindowFrame owns the window's own role, and this panel is not modal.
-->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div
    class="alert-panel"
    role="region"
    aria-label={$_("dashboard.alerts.panel.title")}
    bind:this={rootElement}
    data-focus-home
    onkeydown={handleKeydown}
>
    <h2 class="visually-hidden">{$_("dashboard.alerts.panel.title")}</h2>
    <!--
      BUG-0382: while the engine failed to load, rules are stored but nothing
      evaluates them. In the shell, so it stays on screen whatever is open.
    -->
    {#if alertState.engineStatus === "failed"}
        <AlertBanner role="alert" class="panel-banner">
            {$_("dashboard.alerts.engineUnavailableHint")}
        </AlertBanner>
    {/if}

    <!--
      One field's refusal messages, at exactly the id `SHELL_REFUSAL_IDS` gives
      it. The element's `id` and the refusals inside it come from the same
      lookup the control's `aria-describedby` reads, so the association cannot
      go stale on one side only.
    -->
    {#snippet fieldRefusals(field: ShellField)}
        <div class="field-refusals" id={SHELL_REFUSAL_IDS[field]}>
            {#each refusalsForField(alertPanelState.refusals, field) as refusal (refusal.code + refusal.field)}
                <span class="refusal">{refusalText(refusal, $_)}</span>
            {/each}
        </div>
    {/snippet}

    <header class="inspector-head" data-testid="inspector-head">
        <div class="head-row">
            <!--
              The level of the rule, always in view. An alert announces and
              nothing else: it cannot read the account and cannot place an
              order (ADR-0020). A bot is the same signal with an order added,
              and it trades on paper only (FEAT-0846).
            -->
            {#if gridMode}
                <span
                    class="level level--bot"
                    data-testid="rule-level"
                    data-level="grid"
                    title={$_(
                        liveGrid
                            ? "dashboard.alerts.inspector.level.gridLiveHint"
                            : "dashboard.alerts.inspector.level.gridHint",
                    )}
                >
                    {$_(
                        liveGrid
                            ? "dashboard.alerts.inspector.level.gridLive"
                            : "dashboard.alerts.inspector.level.grid",
                    )}
                </span>
            {:else if alertPanelState.editingBot}
                <span
                    class="level level--bot"
                    data-testid="rule-level"
                    data-level="bot"
                    title={$_("dashboard.alerts.inspector.level.botHint")}
                >
                    {$_("dashboard.alerts.inspector.level.bot")}
                </span>
            {:else}
                <span
                    class="level level--alert"
                    data-testid="rule-level"
                    data-level="alert"
                    title={$_("dashboard.alerts.inspector.level.alertHint")}
                >
                    {$_("dashboard.alerts.inspector.level.alert")}
                </span>
            {/if}
            {#if gridMode}
                <!-- The grid editor carries its own name field. -->
                <span class="name-spacer"></span>
            {:else}
                <input
                    class="name-input"
                    type="text"
                    maxlength="80"
                    value={alertPanelState.draft.name}
                    placeholder={$_("dashboard.alerts.inspector.namePlaceholder")}
                    aria-label={$_("dashboard.alerts.inspector.name")}
                    oninput={(e) => (alertPanelState.draft.name = e.currentTarget.value)}
                />
            {/if}
            <span class="draft-state" data-testid="draft-state">
                {$_(
                    gridMode
                        ? alertPanelState.isEditing
                            ? "dashboard.alerts.panel.editingGrid"
                            : "dashboard.alerts.panel.newGrid"
                        : alertPanelState.editingBot
                        ? "dashboard.alerts.panel.editingBot"
                        : alertPanelState.isEditing
                          ? "dashboard.alerts.panel.editingAlert"
                          : "dashboard.alerts.panel.newAlert",
                )}
            </span>
            {#if alertPanelState.hasUnsavedDraft}
                <span class="unsaved" data-testid="unsaved-indicator">{$_("dashboard.alerts.panel.unsaved")}</span>
            {/if}
        </div>

        <div class="head-row head-row--tools">
            {#if alertPanelState.isEditing || gridMode}
                <button type="button" class="tool tool--primary" data-testid="start-new" onclick={startNew}>
                    {$_("dashboard.alerts.inspector.startNew")}
                </button>
            {/if}
            {#if !gridMode}
                <button
                    type="button"
                    class="tool"
                    data-testid="start-grid"
                    disabled={drawing}
                    onclick={newGrid}
                >
                    {$_("dashboard.alerts.panel.newGrid")}
                </button>
            {/if}
            {#if !gridMode}
                <!-- FEAT-0991 — templates and the AI draft are ways to begin, not the main action. -->
                <div class="tool-group" role="group" aria-label={$_("dashboard.alerts.panel.startersGroup")}>
                    {#each STARTERS as starter (starter)}
                        <button
                            type="button"
                            class="tool"
                            aria-pressed={alertPanelState.mode === starter}
                            data-testid="starter-{starter}"
                            disabled={drawing}
                            onclick={() => openStarter(starter)}
                        >
                            {$_(STARTER_LABEL_KEYS[starter])}
                        </button>
                    {/each}
                </div>
            {/if}
        </div>

        {#if !gridMode}
        <div class="props">
            <label class="prop-label" for="alert-symbol">{$_("dashboard.alerts.panel.symbol")}</label>
            <div class="prop-value">
                <input
                    id="alert-symbol"
                    class="symbol-input"
                    type="text"
                    value={alertPanelState.draft.symbol}
                    oninput={(e) => alertPanelState.setSymbol(e.currentTarget.value)}
                    disabled={drawing}
                    title={drawing ? $_("dashboard.alerts.panel.drawing.symbolFixed") : undefined}
                    aria-invalid={hasRefusal("symbol")}
                    aria-describedby={SHELL_REFUSAL_IDS.symbol}
                />
                {@render fieldRefusals("symbol")}
                {#if drawing}
                    <!-- A disabled control is skipped by keyboard and its
                         `title` is not reliably announced, so the reason is
                         visible text too. -->
                    <span class="field-hint">{$_("dashboard.alerts.panel.drawing.symbolFixed")}</span>
                {/if}
            </div>

            <span class="prop-label" id="alert-timeframe-label">{$_("dashboard.alerts.panel.timeframe")}</span>
            <div class="prop-value">
                <Segmented
                    label={$_("dashboard.alerts.panel.timeframe")}
                    options={(TIMEFRAMES.includes(alertPanelState.draft.trigger_timeframe)
                        ? TIMEFRAMES
                        : [...TIMEFRAMES, alertPanelState.draft.trigger_timeframe]
                    ).map((tf) => ({ value: tf, label: tf }))}
                    value={alertPanelState.draft.trigger_timeframe}
                    onchange={(tf) => alertPanelState.setTimeframe(tf)}
                    invalid={hasRefusal("trigger_timeframe")}
                    describedby={SHELL_REFUSAL_IDS.trigger_timeframe}
                    testid="timeframe"
                />
                {@render fieldRefusals("trigger_timeframe")}
            </div>

            <span class="prop-label">{$_("dashboard.alerts.panel.evaluationMode")}</span>
            <div class="prop-value">
                <Segmented
                    label={$_("dashboard.alerts.panel.evaluationMode")}
                    options={EVALUATION_MODES.map((mode) => ({
                        value: mode,
                        label: $_(EVALUATION_MODE_KEYS[mode]),
                        title: $_(EVALUATION_MODE_TITLE_KEYS[mode]),
                    }))}
                    value={alertPanelState.draft.evaluation_mode ?? "close"}
                    onchange={(mode) => alertPanelState.setEvaluationMode(mode)}
                    disabled={drawing}
                    invalid={hasRefusal("evaluation_mode")}
                    describedby={SHELL_REFUSAL_IDS.evaluation_mode}
                    testid="evaluation-mode"
                />
                {@render fieldRefusals("evaluation_mode")}
                <!--
                  Shown only for `intrabar`, and not as a refusal: nothing is
                  wrong with the choice, but a trader has to know *before*
                  arming that this alert can fire on a value the candle later
                  takes back (FEAT-0477 AC5).
                -->
                {#if alertPanelState.draft.evaluation_mode === "intrabar"}
                    <span class="field-hint field-hint--warn">{$_("dashboard.alerts.panel.evaluationModeHint")}</span>
                {/if}
            </div>
        </div>
        {/if}
    </header>

    <div class="inspector-body" id="alert-inspector-body" tabindex="-1">
        {#if gridMode}
            <!-- svelte-ignore a11y_no_static_element_interactions -->
            <div
                class="grid-body"
                data-testid="grid-body"
                oninput={() => (alertPanelState.gridTouched = true)}
                onchange={() => (alertPanelState.gridTouched = true)}
            >
                {#if gridHostFailed}
                    <AlertBanner role="alert" class="panel-banner">
                        {$_("dashboard.alerts.panel.gridLoadFailed")}
                    </AlertBanner>
                {:else if GridHost}
                    <!-- Keyed on each start or load (FEAT-0853): a save that
                         reopens what it wrote, and one new grid replacing
                         another, both remount the form. -->
                    {#key alertPanelState.gridRunId}
                        <GridHost
                            grid={alertPanelState.gridSnapshot}
                            context={gridEditorContext}
                            startable={!alertPanelState.isEditing}
                            defaultSymbol={alertPanelState.draft.symbol}
                            onedit={() => (alertPanelState.gridTouched = true)}
                            onsaved={gridSaved}
                            oncancel={startNew}
                        />
                    {/key}
                {:else}
                    <div class="loading" role="status">{$_("dashboard.alerts.panel.loading")}</div>
                {/if}
            </div>
        {:else}
        {#if !building}
            <div class="starter" data-testid="starter-body">
                <div class="starter-bar">
                    <button type="button" class="tool" data-testid="starter-back" onclick={() => (alertPanelState.mode = "build")}>
                        ← {$_("dashboard.alerts.inspector.backToRule")}
                    </button>
                    <span class="starter-title">{$_(STARTER_LABEL_KEYS[alertPanelState.mode as StarterMode])}</span>
                </div>
                {#if starterLoadFailed}
                    <AlertBanner role="alert" class="panel-banner">
                        {$_("dashboard.alerts.panel.tabLoadFailed")}
                    </AlertBanner>
                {:else if StarterComponent}
                    <StarterComponent symbol={alertPanelState.draft.symbol} />
                {:else}
                    <div class="loading" role="status">{$_("dashboard.alerts.panel.loading")}</div>
                {/if}
            </div>
        {/if}

        <!--
          The sections stay mounted while a starter is open: the condition
          list's unfinished rows and the veto's form are arming state, and
          looking at a template must not discard them. Keyed on the draft
          object, so a draft replaced from outside (a seed, a template, a rule
          loaded for editing) is read again instead of written over.
        -->
        <div class="sections" hidden={!building}>
            <InspectorSection
                step={1}
                title={$_("dashboard.alerts.inspector.section.signal")}
                scope="shared"
                summary={signalSummary}
                bind:open={signalOpen}
                testid="section-signal"
            >
                {#key alertPanelState.draft}
                    {#if drawing}
                        <DrawingTab symbol={alertPanelState.draft.symbol} />
                    {:else}
                        <SignalConditions symbol={alertPanelState.draft.symbol} />
                        <VetoSection {translate} />
                    {/if}
                {/key}
            </InspectorSection>

            <RuleLifecycleFields />

            <!--
              Keyed the same way, for the same reason: the order typed for one
              alert, and a refusal about it, must not stay on screen when the
              desk loads another one in place — the next press would write it
              into that alert's bot. An arm press keeps the object (it only
              moves the id on), so a just-made bot still reads as done.
            -->
            {#key alertPanelState.draft}
                <TradeSection {onOpenDesk} onRefused={() => focusRefused(true)} />
            {/key}
        </div>
        {/if}
    </div>

    {#if !gridMode}
    <footer class="inspector-foot">
        <!--
          The rule in words, above the arm button and never behind a toggle:
          it is rendered from the document the core will be handed, so the
          two cannot drift apart. A drawing draft hides it deliberately — its
          seeded condition is a snapshot while the arm press rebuilds the rule
          from the live line (FEAT-0752) — and the line's own text is the
          readable form.
        -->
        {#if building && !drawing}
            <div class="sentence">
                <span class="sentence-label">{$_("dashboard.alerts.panel.sentenceLabel")}</span>
                <p class="sentence-text">{sentence}</p>
            </div>
        {/if}

        {#if alertPanelState.coreUnavailable}
            <AlertBanner role="alert" class="panel-banner">
                {$_("dashboard.alerts.panel.coreUnavailable")}
            </AlertBanner>
        {/if}

        <!--
          Refusals no header control claimed. Shown rather than dropped: a
          refused arm with nothing on screen explaining it is BUG-0382.
        -->
        {#if otherRefusals.length > 0}
            <AlertBanner role="alert" class="panel-banner">
                <strong>{$_("dashboard.alerts.panel.otherRefusals")}</strong>
                <ul>
                    {#each otherRefusals as refusal (refusal.code + refusal.field)}
                        <!-- FEAT-0981: the form's words for the field; the raw path stays as a tooltip for support. -->
                        <li><span class="refusal-field" title={refusal.field}>{refusalFieldLabel(refusal.field, $_)}</span> — {refusalText(refusal, $_)}</li>
                    {/each}
                </ul>
            </AlertBanner>
        {/if}

        {#if building}
            <div class="arm-row">
                <span class="arm-status" data-testid="arm-status">
                    {hasCondition
                        ? alertPanelState.editingBot
                            ? $_("dashboard.alerts.panel.saveBotReady")
                            : $_("dashboard.alerts.inspector.status.ready")
                        : alertPanelState.incompleteConditions || alertPanelState.incompleteVeto
                          ? $_("dashboard.alerts.panel.armIncomplete")
                          : $_("dashboard.alerts.panel.armDisabled")}
                </span>
                <button
                    class="arm-btn"
                    type="button"
                    data-testid="arm-btn"
                    onclick={arm}
                    disabled={!hasCondition}
                    title={hasCondition
                        ? undefined
                        : alertPanelState.incompleteConditions || alertPanelState.incompleteVeto
                          ? $_("dashboard.alerts.panel.armIncomplete")
                          : $_("dashboard.alerts.panel.armDisabled")}
                >
                    {alertPanelState.editingBot
                        ? $_("dashboard.alerts.panel.saveBot")
                        : alertPanelState.isEditing
                          ? $_(
                                alertPanelState.rearmedFromDisarmed
                                    ? "dashboard.alerts.panel.saveAndArm"
                                    : "dashboard.alerts.panel.saveChanges",
                            )
                          : $_("dashboard.alerts.panel.arm")}
                </button>
            </div>
        {/if}
    </footer>
    {/if}
</div>

<style>
    .alert-panel {
        container: inspector / inline-size;
        display: flex;
        flex-direction: column;
        height: 100%;
        min-height: 0;
        color: var(--text-primary);
        font-size: var(--text-sm);
    }
    /* FEAT-0990 — the banner itself is AlertBanner; the panel only owns its margin. */
    :global(.panel-banner) {
        margin: var(--space-2);
    }

    /* ---- header: identity of the rule and its evaluation anchor ---- */
    .inspector-head {
        display: flex;
        flex-direction: column;
        gap: var(--space-2);
        padding: var(--space-2) var(--space-3);
        border-bottom: 1px solid var(--border-color);
        background: var(--bg-secondary);
    }
    .head-row {
        display: flex;
        align-items: center;
        gap: var(--space-2);
        min-width: 0;
    }
    .head-row--tools {
        flex-wrap: wrap;
        justify-content: flex-end;
        gap: var(--space-1);
    }
    .level {
        flex: none;
        padding: 0.1rem 0.45rem;
        border-radius: var(--radius-sm);
        font-size: var(--text-2xs);
        font-weight: var(--font-bold);
        letter-spacing: 0.08em;
        text-transform: uppercase;
    }
    .level--alert {
        border: 1px solid var(--accent-ink);
        color: var(--accent-ink);
    }
    .name-spacer {
        flex: 1 1 auto;
    }
    .grid-body {
        padding: var(--space-2) 0;
    }
    .level--bot {
        border: 1px solid var(--warning-ink);
        color: var(--warning-ink);
    }
    .name-input {
        flex: 1 1 auto;
        min-width: 0;
        padding: 0.15rem 0.3rem;
        border: 1px solid transparent;
        border-radius: var(--radius-sm);
        background: transparent;
        color: var(--text-primary);
        font-size: var(--text-sm);
        font-weight: var(--font-semibold, 600);
    }
    .name-input:hover,
    .name-input:focus {
        border-color: var(--border-color);
        background: var(--bg-primary);
    }
    .draft-state {
        flex: none;
        color: var(--text-secondary);
        font-size: var(--text-xs);
        white-space: nowrap;
    }
    .tool {
        min-block-size: 1.5rem;
        padding: 0.15rem var(--space-2);
        border: 1px solid var(--border-color);
        border-radius: var(--radius-sm);
        background: transparent;
        color: var(--text-secondary);
        font-size: var(--text-xs);
        cursor: pointer;
    }
    .tool--primary {
        border-color: var(--accent-ink);
        color: var(--accent-ink);
    }
    .tool-group {
        display: inline-flex;
        flex-wrap: wrap;
        gap: var(--space-1);
        padding-inline-start: var(--space-2);
        border-inline-start: 1px solid var(--border-color);
    }
    .unsaved {
        flex: none;
        color: var(--warning-ink);
        font-size: var(--text-xs);
        white-space: nowrap;
    }
    .tool:hover:not(:disabled),
    .tool[aria-pressed="true"] {
        border-color: var(--accent-ink);
        color: var(--text-primary);
    }
    .tool:disabled {
        opacity: 0.75;
        cursor: not-allowed;
    }
    .tool:focus-visible,
    .name-input:focus-visible,
    .symbol-input:focus-visible {
        outline: 2px solid var(--focus-ring-color);
        outline-offset: 1px;
    }

    /*
      The property grid: label | control, one row per property. A label column
      sized to its longest label keeps every control on one vertical line,
      which is what makes a panel scannable. Under 22rem of panel width the
      labels go above their controls instead of squeezing them.
    */
    .props {
        display: grid;
        grid-template-columns: max-content minmax(0, 1fr);
        align-items: center;
        gap: var(--space-1) var(--space-3);
    }
    .prop-label {
        color: var(--text-secondary);
        font-size: var(--text-xs);
    }
    .prop-value {
        display: flex;
        flex-direction: column;
        gap: 0.15rem;
        min-width: 0;
    }
    @container inspector (max-width: 22rem) {
        .props {
            grid-template-columns: minmax(0, 1fr);
        }
    }
    .symbol-input {
        width: 9rem;
        max-width: 100%;
        padding: 0.2rem 0.4rem;
        border: 1px solid var(--border-color);
        border-radius: var(--radius-sm);
        background: var(--bg-primary);
        color: var(--text-primary);
        font-size: var(--text-sm);
        font-weight: var(--font-semibold, 600);
        text-transform: uppercase;
    }
    .symbol-input[aria-invalid="true"] {
        border-color: var(--danger-ink);
    }
    .field-refusals:empty {
        display: none;
    }
    .refusal {
        display: block;
        color: var(--danger-ink);
        font-size: var(--text-xs);
        line-height: 1.4;
    }
    .field-hint {
        color: var(--text-secondary);
        font-size: var(--text-xs);
        line-height: 1.4;
    }
    .field-hint--warn {
        color: var(--warning-ink);
    }

    /* ---- body: the sections, or a starter ---- */
    .inspector-body {
        flex: 1 1 auto;
        /*
          A floor, not zero. With zero the body is the first thing the flex
          column sacrifices, so a footer that grows squeezes the sections off
          screen entirely rather than scrolling them (FEAT-0393).
        */
        min-height: 8rem;
        overflow-y: auto;
        padding: 0 var(--space-3);
    }
    .inspector-body:focus {
        outline: none;
    }
    .sections[hidden] {
        display: none;
    }
    .starter {
        display: flex;
        flex-direction: column;
        gap: var(--space-2);
        padding: var(--space-2) 0;
    }
    .starter-bar {
        display: flex;
        align-items: center;
        gap: var(--space-2);
    }
    .starter-title {
        color: var(--text-secondary);
        font-size: var(--text-xs);
        font-weight: var(--font-bold);
        letter-spacing: 0.06em;
        text-transform: uppercase;
    }
    .loading {
        padding: var(--space-6);
        text-align: center;
        color: var(--text-secondary);
        font-size: var(--text-xs);
    }

    /* ---- footer: the rule in words, its state, the one action ---- */
    .inspector-foot {
        display: flex;
        flex-direction: column;
        gap: var(--space-2);
        padding: var(--space-2) var(--space-3);
        border-top: 1px solid var(--border-color);
        background: var(--bg-secondary);
    }
    .inspector-foot :global(.panel-banner) {
        margin: 0;
    }
    .sentence {
        max-height: 6.5rem;
        overflow-y: auto;
    }
    .sentence-label {
        color: var(--text-secondary);
        font-size: var(--text-2xs);
        letter-spacing: 0.06em;
        text-transform: uppercase;
    }
    .sentence-text {
        margin: 0.1rem 0 0 0;
        font-size: var(--text-sm);
        line-height: 1.45;
    }
    .arm-row {
        display: flex;
        align-items: center;
        gap: var(--space-2);
    }
    .arm-status {
        flex: 1 1 auto;
        min-width: 0;
        color: var(--text-secondary);
        font-size: var(--text-xs);
    }
    .arm-btn {
        flex: none;
        padding: 0.4rem 0.9rem;
        border: none;
        border-radius: var(--radius-sm);
        background: var(--btn-accent-bg);
        color: var(--btn-accent-text);
        font-weight: var(--font-bold);
        cursor: pointer;
    }
    .arm-btn:focus-visible {
        outline: 2px solid var(--text-primary);
        outline-offset: 2px;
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
    .arm-btn:disabled {
        opacity: 0.75;
        cursor: not-allowed;
    }
</style>
