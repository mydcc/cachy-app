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
  FEAT-0749 — the operating desk: one window for the armed alerts, the firing
  log and the bots those alerts were promoted into.

  Alerts and log render `ManagePanel`, the same body the Super-Alert panel
  mounts under its own two tabs; bots render `BotsTab`, moved here from the
  settings Automation tab. The point is one implementation per list with two
  shells, so a list cannot behave differently depending on which window opened
  it.

  FEAT-0847 — one list, filtered: All / Alarms / Bots / Grids replaces the
  Alerts / Log / Bots tabs and the Signal/Grid switcher inside the bots tab.
  All shows every section under its heading; each section keeps its own table,
  actions and confirmations. The firing log is a drawer beside the list, so
  reading what fired does not mean leaving the list it fired from.

  Non-modal: Escape closes it only while it is the focused window, so the key
  that dismisses a chart menu cannot take the desk down from across the app.

  The builder stays the Super-Alert panel: "New alert" opens it rather than
  growing a second condition builder inside this window.
-->

<script lang="ts">
    import { onDestroy, onMount, tick, untrack } from "svelte";
    import { on } from "svelte/events";
    import { _ } from "../../../locales/i18n";
    import { groupThousands } from "../../../lib/i18n/formatDecimal";
    import ManagePanel from "../manage/ManagePanel.svelte";
    import BotsTab from "../bots/BotsTab.svelte";
    import AlertFilters from "../manage/AlertFilters.svelte";
    import AlertBanner from "../AlertBanner.svelte";
    import { NO_FILTERS, type ManageFilters, type ManageSort } from "../manage/manageView";
    import AlertPanelView from "../AlertPanelView.svelte";
    import { alertPanelState } from "../../../stores/alertPanel.svelte";
    import { windowManager } from "../../../lib/windows/WindowManager.svelte";
    import type { WindowBase } from "../../../lib/windows/WindowBase.svelte";
    import { startNewInComposer } from "../../../stores/alerts/openAlertPanel";
    import { controlCenterUnread } from "../../../stores/controlCenterUnread.svelte";
    import { readShadowLedger } from "../../../services/alertEngine/shadowLedger";
    import { tradeState } from "../../../stores/trade.svelte";
    import { uiState } from "../../../stores/ui.svelte";
    import { paperState } from "../../../stores/paperTrading.svelte";
    import { alertState } from "../../../stores/alerts.svelte";
    import type { TranslationKey } from "../../../locales/schema";

    let { window: win }: { window?: WindowBase } = $props();

    const FILTERS = ["all", "alarms", "bots", "grids"] as const;
    type Filter = (typeof FILTERS)[number];
    const FILTER_KEYS: Record<Filter, TranslationKey> = {
        all: "dashboard.controlCenter.filterAll",
        alarms: "dashboard.controlCenter.filterAlarms",
        bots: "dashboard.controlCenter.filterBots",
        grids: "dashboard.controlCenter.filterGrids",
    };

    let filter = $state<Filter>("all");
    let logOpen = $state(false);
    let logToggle = $state<HTMLButtonElement | null>(null);
    let root = $state<HTMLElement | null>(null);
    let inspectorPane = $state<HTMLElement | null>(null);
    let counts = $state({ alerts: 0, log: 0, total: 0, armed: 0, available: false, timeframes: [] as string[] });
    let query = $state("");
    let filters = $state<ManageFilters>(NO_FILTERS);
    let sort = $state<ManageSort>("symbol");
    let botCounts = $state({ active: 0, available: false, signals: 0, grids: 0 });

    /*
     * FEAT-0991 — the log button counts firings since the log was last open,
     * not the ledger's size. Session-only like the sidebar badge (FEAT-0749):
     * a stored "last looked" instant would be Class A metadata nobody asked
     * for. The start is what the sidebar last showed, so a firing that came
     * in before the desk opened is still unread here.
     */
    let logSeenMs = $state(untrack(() => controlCenterUnread.lastSeenMs));
    let logUnread = $derived.by(() => {
        void alertState.firingsVersion;
        if (logOpen) return 0;
        return readShadowLedger().records.filter(
            (record) => record.source === "rule" && record.recordedAtMs > logSeenMs,
        ).length;
    });
    $effect(() => {
        void alertState.firingsVersion;
        if (logOpen) logSeenMs = Date.now();
    });
    const instanceId = $props.id();

    /*
     * FEAT-0848 — the detail pane is the other host of the one inspector, and
     * the store's `host` is what decides which of the two mounts it. Deriving
     * it here rather than keeping a second flag is the whole of "two open
     * inspectors can never write the same draft": one value, one mount.
     */
    let inspectorOpen = $derived(alertPanelState.host === "desk");

    /*
     * Unknown is not zero: when a store cannot be read its chip shows a dash,
     * as the header's summary already does. Adding the halves only when both
     * are known keeps "All" from claiming a total it cannot know.
     */
    let filterCounts = $derived<Record<Filter, number | null>>({
        all:
            counts.available && botCounts.available
                ? counts.total + botCounts.signals + botCounts.grids
                : null,
        alarms: counts.available ? counts.total : null,
        bots: botCounts.available ? botCounts.signals : null,
        grids: botCounts.available ? botCounts.grids : null,
    });
    let botView = $derived<"signals" | "grids" | "all">(
        filter === "bots" ? "signals" : filter === "grids" ? "grids" : "all",
    );

    function popoverOpen(): boolean {
        try {
            return document.querySelector(":popover-open") !== null;
        } catch {
            // Older engines do not know `:popover-open`, but may still expose
            // the Popover API. Its open attribute is the safe fallback.
            return document.querySelector("[popover][open]") !== null;
        }
    }

    function onKeydown(event: KeyboardEvent) {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        // A composition being cancelled and a held key are not a new press.
        if (event.isComposing || event.repeat) return;
        if (!win?.isFocused) return;
        // Native dialogs and popovers own Escape while they are open. Closing
        // the desk underneath them would discard the trader's current work.
        if (document.querySelector("dialog[open]")) return;
        if (popoverOpen()) return;
        event.preventDefault();
        // Innermost first: the inspector, then the log drawer, then the desk.
        if (inspectorOpen) {
            void closeInspector();
            return;
        }
        if (logOpen) {
            closeLog();
            return;
        }
        windowManager.close(win.id);
    }

    /*
     * BUG-0933/0937: a window stops keydown at its wrapper, so nothing pressed
     * inside reaches `window`. The frame itself can hold the focus (header,
     * empty area), so the listener sits there. `on`, not `addEventListener`:
     * it keeps the children's delegated handlers ahead of this one. Controls in
     * here that use Escape themselves stop it or prevent its default.
     */
    $effect(() => {
        const host = root?.closest<HTMLElement>(".window-frame") ?? root;
        if (!host) return;
        return on(host, "keydown", onKeydown);
    });

    /**
     * Arrow keys move along the filter strip, as the tab pattern promises.
     * Wrapping keeps either arrow usable from either end.
     */
    function onFilterKeydown(event: KeyboardEvent) {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        const index = FILTERS.indexOf(filter);
        const step = event.key === "ArrowRight" ? 1 : FILTERS.length - 1;
        filter = FILTERS[(index + step) % FILTERS.length];
        document.getElementById(`cc-filter-${instanceId}-${filter}`)?.focus();
    }

    /* One side region at a time: the log and the inspector never share it. */
    $effect(() => {
        if (inspectorOpen) logOpen = false;
    });

    async function toggleLog() {
        if (logOpen) {
            await closeLog();
            return;
        }
        // An unsaved draft is asked about first; a kept one keeps the inspector.
        if (inspectorOpen) await closeInspector();
        if (alertPanelState.host !== "desk") logOpen = true;
    }

    async function closeLog() {
        logOpen = false;
        await tick();
        logToggle?.focus();
    }

    /**
     * FEAT-0848 — closes the detail pane; the selection ends with it.
     *
     * Focus goes back to the row that was open, which is still in the list.
     * Dropping a keyboard user at the top of the document because they closed
     * a pane is the failure this avoids.
     *
     * An unsaved draft is dropped only after the discard question (BUG-0877).
     * Closing the desk itself cannot ask: an unmount cannot wait for a dialog.
     */
    async function closeInspector() {
        const openId = alertPanelState.openId;
        if (alertPanelState.hasUnsavedDraft) {
            if (!(await alertPanelState.confirmDiscard())) {
                returnToPane();
                return;
            }
            // The answer is about the draft that was asked about, nothing else.
            if (alertPanelState.host !== "desk" || alertPanelState.openId !== openId) return;
        }
        alertPanelState.closeDeskHost();
        await tick();
        focusInspectorRow(openId);
    }

    /** The discard dialog took the focus; Escape needs the desk to have it. */
    function returnToPane(): void {
        if (win) windowManager.bringToFront(win.id);
        inspectorPane?.focus();
    }

    /** The row control that opened a rule, or the filter strip if it is gone. */
    function focusInspectorRow(id: string | null): void {
        const rows = root?.querySelectorAll<HTMLElement>("[data-inspector-row]") ?? [];
        // A filtered-out section stays mounted but `hidden`, and cannot take focus.
        const match = [...rows].find(
            (row) => row.dataset.inspectorRow === id && !row.closest("[hidden]"),
        );
        if (match) {
            match.focus();
            return;
        }
        document.getElementById(`cc-filter-${instanceId}-${filter}`)?.focus();
    }

    /**
     * The builder stays the Super-Alert panel, opened through the one entry
     * point (FEAT-0395) and seeded onto the market the trader is on. Seeding
     * matters: opening the panel blank would make them retype a symbol this
     * window already knows, and seeding before opening is the order that
     * survives the panel's own mount.
     */
    let builderAsking = false;
    async function openBuilder() {
        // A second press would be answered "no" while the question is still up
        // (BUG-0422) and pull the focus away from it.
        if (builderAsking) return;
        builderAsking = true;
        try {
            const outcome = await startNewInComposer({
                symbol: tradeState.symbol,
                condition: null,
            });
            if (outcome === "kept") returnToPane();
        } finally {
            builderAsking = false;
        }
    }

    // The title follows a locale switch while the window is open.
    $effect(() => {
        if (win) win.title = $_("dashboard.controlCenter.title");
    });

    // Looking at it counts as having seen its firings.
    $effect(() => {
        if (win?.isFocused) controlCenterUnread.markSeen();
    });

    /*
     * A row press shows the rule beside the list; the pane takes focus so the
     * keyboard follows the eye into it. Selecting another row while it is open
     * does not move focus again — the press already put it there.
     */
    $effect(() => {
        if (!inspectorOpen) return;
        void tick().then(() => inspectorPane?.focus());
    });

    /*
     * FEAT-0853 — a create from the desk replaces what an open pane shows; the
     * pane takes focus once for it, so the keyboard follows the new form.
     */
    let seenFocusRequest = untrack(() => alertPanelState.deskFocusRequest);
    $effect(() => {
        const request = alertPanelState.deskFocusRequest;
        if (request === seenFocusRequest) return;
        seenFocusRequest = request;
        void tick().then(() => inspectorPane?.focus());
    });

    onMount(() => {
        document.getElementById(`cc-filter-${instanceId}-all`)?.focus();
    });

    /*
     * FEAT-0848 — the pane belongs to this window. Closing the desk ends its
     * selection, so reopening it starts from the list rather than from a rule
     * nobody asked to see again.
     */
    onDestroy(() => {
        if (alertPanelState.host === "desk") alertPanelState.closeDeskHost();
    });
</script>

<svelte:window onkeydown={onKeydown} />

<div class="control-center" bind:this={root}>
    <div class="cc-header">
        <div class="cc-title-block">
            <div class="cc-title-row">
                <h1>{$_("dashboard.controlCenter.automationTitle")}</h1>
                <!-- BUG-0915: with paper trading off, a live grid may run here. -->
                {#if paperState.enabled}
                    <span class="cc-paper-badge" data-testid="cc-mode">{$_("dashboard.controlCenter.paperBadge")}</span>
                {:else}
                    <span class="cc-live-badge" data-testid="cc-mode">{$_("dashboard.controlCenter.liveBadge")}</span>
                {/if}
            </div>
            <!--
              The filters carry the stored counts. The header answers the other
              question: how many are active right now. If either store cannot
              be read, unknown is not zero.
            -->
            <div class="cc-summary" data-testid="cc-summary">
                {#if counts.available && botCounts.available}
                    {$_("dashboard.controlCenter.summary", {
                        values: { alerts: groupThousands(String(counts.armed)), bots: groupThousands(String(botCounts.active)) },
                    })}
                {:else}
                    {$_("dashboard.controlCenter.summaryUnavailable")}
                {/if}
            </div>
        </div>

        <div class="cc-tabs" role="tablist" aria-label={$_("dashboard.controlCenter.filterLabel")}>
            {#each FILTERS as option (option)}
                <button
                    type="button"
                    role="tab"
                    id="cc-filter-{instanceId}-{option}"
                    aria-controls={filter === option ? `cc-panel-${instanceId}` : undefined}
                    aria-selected={filter === option}
                    tabindex={filter === option ? 0 : -1}
                    class:active={filter === option}
                    data-testid="cc-filter-{option}"
                    onclick={() => (filter = option)}
                    onkeydown={onFilterKeydown}
                >
                    {$_(FILTER_KEYS[option])}
                    <span class="cc-count">{groupThousands(String(filterCounts[option] ?? "–"))}</span>
                </button>
            {/each}
        </div>

        <div class="cc-actions">
            <button
                bind:this={logToggle}
                type="button"
                class="cc-log-toggle"
                class:active={logOpen}
                aria-expanded={logOpen}
                aria-controls="cc-log-{instanceId}"
                aria-label={logUnread > 0
                    ? $_("dashboard.controlCenter.logToggleUnread", {
                          values: {
                              unread: $_("dashboard.controlCenter.logUnreadCount", { values: { count: logUnread, shown: groupThousands(String(logUnread)) } }),
                          },
                      })
                    : undefined}
                data-testid="cc-log-toggle"
                onclick={toggleLog}
            >
                {$_("dashboard.controlCenter.logToggle")}
                {#if logUnread > 0}
                    <span class="cc-count cc-log-unread" data-testid="cc-log-unread">{logUnread}</span>
                {/if}
            </button>
            <button type="button" class="cc-new" onclick={openBuilder}>
                {$_("dashboard.controlCenter.newAlert")}
            </button>
        </div>
    </div>

    <!--
      BUG-0975 — a failed engine evaluates nothing while the rows still read
      "Armed". The open inspector says so itself.
    -->
    {#if alertState.engineStatus === "failed" && !inspectorOpen}
        <AlertBanner class="cc-engine-warning" role="alert" testid="cc-engine-warning">
            {$_("dashboard.alerts.engineUnavailableHint")}
        </AlertBanner>
    {/if}

    <AlertFilters
        bind:query
        bind:filters
        bind:sort
        timeframes={counts.timeframes}
        filterable={filter === "all" || filter === "alarms"}
    />

    <div class="cc-main">
        <div
            class="cc-body"
            role="tabpanel"
            id="cc-panel-{instanceId}"
            aria-labelledby="cc-filter-{instanceId}-{filter}"
        >
            <!--
              Every section stays mounted: the counts are derived inside them,
              and unmounting one would reset the filter strip to zero. `hidden`
              keeps the inactive sections out of the accessibility tree and the
              tab order.
            -->
            <section
                class="cc-section"
                aria-labelledby="cc-alarms-{instanceId}"
                data-testid="cc-alarms"
                hidden={filter !== "all" && filter !== "alarms"}
            >
                <h2 id="cc-alarms-{instanceId}" class="cc-section-title">
                    {$_("dashboard.controlCenter.filterAlarms")}
                    <span class="cc-count" data-testid="cc-alarms-count">
                        {#if !counts.available}
                            –
                        {:else if counts.alerts !== counts.total}
                            {$_("dashboard.controlCenter.countShown", {
                                values: { shown: groupThousands(String(counts.alerts)), total: groupThousands(String(counts.total)) },
                            })}
                        {:else}
                            {groupThousands(String(counts.total))}
                        {/if}
                    </span>
                </h2>
                <ManagePanel view="alerts" {query} {filters} {sort} oncounts={(next) => (counts = next)} />
            </section>
            <div class="cc-bots" data-testid="cc-bots" hidden={filter === "alarms"}>
                <BotsTab view={botView} {query} onactive={(next) => (botCounts = next)} />
            </div>
        </div>

        {#if inspectorOpen}
            <!--
              FEAT-0848 — the master–detail detail pane: the same
              `AlertPanelView` the composer mounts, on the same draft. One
              store, one host, so a second writer cannot exist.
            -->
            <aside
                class="cc-inspector"
                id="cc-inspector-{instanceId}"
                aria-labelledby="cc-inspector-title-{instanceId}"
                data-testid="cc-inspector"
                tabindex="-1"
                bind:this={inspectorPane}
            >
                <div class="cc-log-head">
                    <h2 id="cc-inspector-title-{instanceId}" class="cc-section-title">
                        {$_("dashboard.controlCenter.inspectorTitle")}
                    </h2>
                    {#if alertPanelState.gridMode}
                        <button
                            type="button"
                            class="cc-log-close"
                            aria-label={$_("settings.automation.grid.howItWorks")}
                            title={$_("settings.automation.grid.howItWorks")}
                            data-testid="cc-inspector-gridbot-help"
                            onclick={() => uiState.toggleGridbotModal(true)}
                        >
                            ?
                        </button>
                    {/if}
                    <button
                        type="button"
                        class="cc-log-close"
                        aria-label={$_("dashboard.controlCenter.inspectorClose")}
                        title={$_("dashboard.controlCenter.inspectorClose")}
                        data-testid="cc-inspector-close"
                        onclick={closeInspector}
                    >
                        ×
                    </button>
                </div>
                <div class="cc-inspector-body">
                    <AlertPanelView trapFocus={false} />
                </div>
            </aside>
        {/if}

        {#if logOpen && !inspectorOpen}
            <aside
                class="cc-log"
                id="cc-log-{instanceId}"
                aria-labelledby="cc-log-title-{instanceId}"
                data-testid="cc-log"
            >
                <div class="cc-log-head">
                    <h2 id="cc-log-title-{instanceId}" class="cc-section-title">
                        {$_("dashboard.controlCenter.logTitle")}
                    </h2>
                    <button
                        type="button"
                        class="cc-log-close"
                        aria-label={$_("dashboard.controlCenter.logClose")}
                        title={$_("dashboard.controlCenter.logClose")}
                        onclick={closeLog}
                    >
                        ×
                    </button>
                </div>
                <div class="cc-log-body">
                    <ManagePanel view="log" showBanners={false} />
                </div>
            </aside>
        {/if}
    </div>
</div>

<style>
    .control-center {
        container-type: inline-size;
        display: flex;
        flex-direction: column;
        height: 100%;
        min-height: 0;
        padding: var(--space-3);
        gap: var(--space-2);
    }
    .cc-header {
        display: flex;
        flex-wrap: wrap;
        align-items: flex-end;
        justify-content: space-between;
        gap: var(--space-4);
        padding: var(--space-3) var(--space-4);
        border-bottom: 1px solid var(--border-color);
        flex-shrink: 0;
    }
    .cc-title-block {
        display: flex;
        flex-direction: column;
        gap: var(--space-1);
    }
    .cc-title-row {
        display: flex;
        align-items: center;
        gap: var(--space-2);
    }
    .cc-title-row h1 {
        margin: 0;
        color: var(--text-primary);
        font-size: 1.05rem;
        font-weight: 650;
        letter-spacing: -0.02em;
    }
    /* FEAT-0990 — the banner itself is AlertBanner; the desk only owns flex-shrink. */
    :global(.cc-engine-warning) {
        flex-shrink: 0;
    }
    .cc-paper-badge,
    .cc-live-badge {
        display: inline-flex;
        align-items: center;
        min-block-size: 1.25rem;
        padding: 0 var(--space-2);
        border: 1px solid var(--warning-ink);
        border-radius: var(--radius-sm);
        color: var(--warning-ink);
        font-size: var(--text-2xs);
        font-weight: 700;
        letter-spacing: 0.08em;
    }
    /* FEAT-0980: live can lose money, so it is the louder of the two. */
    .cc-live-badge {
        border-color: var(--btn-danger-bg);
        background-color: var(--btn-danger-bg);
        color: var(--btn-danger-text);
    }
    .cc-summary {
        display: flex;
        align-items: center;
        gap: var(--space-2);
        color: var(--text-secondary);
        font-size: 0.72rem;
        font-variant-numeric: tabular-nums;
    }
    .cc-tabs {
        display: flex;
        align-items: center;
        gap: var(--space-2);
    }
    .cc-tabs button {
        position: relative;
        min-block-size: 2rem;
        background: none;
        border: none;
        padding: 0 var(--space-2);
        color: var(--text-secondary);
        cursor: pointer;
        font-size: 0.78rem;
    }
    .cc-tabs button.active {
        color: var(--text-primary);
        font-weight: 650;
    }
    .cc-tabs button.active::after {
        content: "";
        position: absolute;
        inset: auto 0 -1px;
        border-block-end: 2px solid var(--accent-ink);
    }
    .cc-new {
        background: none;
        border: 1px solid var(--accent-ink);
        border-radius: var(--radius-sm);
        padding: var(--space-1) var(--space-3);
        color: var(--accent-ink);
        cursor: pointer;
        white-space: nowrap;
    }
    .cc-count {
        margin-inline-start: var(--space-1);
        color: var(--text-secondary);
        font-variant-numeric: tabular-nums;
        font-weight: 400;
    }
    .cc-actions {
        display: flex;
        align-items: center;
        gap: var(--space-2);
        margin-inline-start: auto;
    }
    .cc-log-toggle {
        background: none;
        border: 1px solid var(--border-color);
        border-radius: var(--radius-sm);
        padding: var(--space-1) var(--space-3);
        color: var(--text-secondary);
        cursor: pointer;
        white-space: nowrap;
    }
    .cc-log-toggle.active {
        border-color: var(--accent-ink);
        color: var(--text-primary);
    }
    .cc-main {
        flex: 1;
        min-height: 0;
        display: flex;
        gap: var(--space-3);
        position: relative;
    }
    .cc-body {
        flex: 1;
        min-width: 0;
        min-height: 0;
        overflow-y: auto;
        padding-top: var(--space-2);
        display: flex;
        flex-direction: column;
        gap: var(--space-4);
    }
    .cc-section {
        display: flex;
        flex-direction: column;
        gap: var(--space-2);
    }
    .cc-section[hidden],
    .cc-bots[hidden] {
        display: none;
    }
    .cc-section-title {
        margin: 0;
        color: var(--text-primary);
        font-size: 0.82rem;
        font-weight: 650;
    }
    .cc-bots {
        padding-bottom: var(--space-4);
    }
    .cc-log {
        display: flex;
        flex-direction: column;
        flex: 0 0 min(34%, 26rem);
        min-width: 0;
        min-height: 0;
        border-inline-start: 1px solid var(--border-color);
        padding-inline-start: var(--space-3);
    }
    .cc-inspector {
        display: flex;
        flex-direction: column;
        flex: 0 0 min(38%, 30rem);
        min-width: 0;
        min-height: 0;
        border-inline-start: 1px solid var(--border-color);
        padding-inline-start: var(--space-3);
    }
    .cc-inspector-body {
        flex: 1;
        min-height: 0;
        overflow-y: auto;
    }
    .cc-log-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--space-2);
        padding-block: var(--space-2);
    }
    .cc-log-close {
        background: none;
        border: none;
        color: var(--text-secondary);
        cursor: pointer;
        font-size: var(--type-base);
        min-inline-size: 2rem;
        min-block-size: 2rem;
    }
    .cc-log-body {
        flex: 1;
        min-height: 0;
        overflow-y: auto;
    }

    /*
     * A drawer beside the list needs width; in a narrow window it lies over
     * the list instead. The width of the window decides, not the viewport.
     */
    @container (max-width: 900px) {
        .cc-log,
        .cc-inspector {
            position: absolute;
            inset: 0;
            z-index: 30;
            background: var(--bg-primary);
            border-inline-start: none;
            padding-inline-start: 0;
        }
    }
</style>
