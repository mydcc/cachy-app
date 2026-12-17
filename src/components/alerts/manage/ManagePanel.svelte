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
  FEAT-0747 — the Manage tab: the operating list of armed rules and the firing
  log beside it.

  FEAT-0389 moved this tab across from the old modal; FEAT-0542/0543/0746 gave
  its rows edit, full configuration and pause/duplicate. What was still missing
  was the overview: one hard-coded Active/History split, a symbol and a
  fragment of a price comparison per row, and no way to answer "what fired?".

  The tab owns the banners and the actions; the rows, the filters and the log
  are components, and the filtering lives in `manageView.ts` so that neither
  the template nor the test has to mount this file to prove it.

  The engine-failed banner stays on the shell (`AlertPanelView`), not here.
-->

<script lang="ts">
    import { alertState } from "../../../stores/alerts.svelte";
    import { _, locale } from "../../../locales/i18n";
    import { intlTagFor } from "../../../lib/i18n/intlTag";
    import {
        acknowledgeCutoverNotice,
        shouldShowCutoverNotice,
    } from "../../../services/alertEngine/cutoverNotice";
    import { alarmRows } from "../../../services/alertEngine/ruleLifecycleView";
    import { readRuleStore, removeRule } from "../../../services/alertEngine/armRule";
    import {
        duplicateRule,
        setRuleEnabled,
        type DuplicateRefusal,
        type SetRuleEnabledReason,
    } from "../../../services/alertEngine/ruleActions";
    import { readDrawingAnchorLedger } from "../../../services/alertEngine/drawingAnchors";
    import { readShadowLedger, type ShadowFiringRecord } from "../../../services/alertEngine/shadowLedger";
    import { readBotLogRows, readBots } from "../../../services/alertEngine/botStore";
    import { isBot } from "../../../services/alertEngine/botAccount";
    import { ruleSchema } from "../../../lib/rules/ruleSchema";
    import { buildRuleLineage } from "../../../lib/alerts/ruleLineage";
    import { logger } from "../../../services/logger";
    import { sendTestAnnouncement } from "../../../stores/alertDelivery";
    import { channelsLabel } from "../../../lib/alerts/lifecycleLabels";
    import { showAlertInDesk } from "../../../stores/alerts/openAlertPanel";
    import { alertPanelState } from "../../../stores/alertPanel.svelte";
    import { uiState } from "../../../stores/ui.svelte";
    import { renderVetoSentence, type SentenceTranslator } from "../../../lib/rules/ruleSentence";
    import type { RuleDocument } from "../../../lib/rules/types";
    import type { TranslationKey } from "../../../locales/schema";
    import AlertRow from "../manage/AlertRow.svelte";
    import FiringLog from "../manage/FiringLog.svelte";
    import ControlTable from "../controlcenter/ControlTable.svelte";
    import AlertBanner from "../AlertBanner.svelte";
    import {
        buildFiringLog,
        buildManageRows,
        filterManageRows,
        lastFiringByRule,
        NO_FILTERS,
        ruleNameOf,
        sortManageRows,
        timeframeOptions,
        type ManageFilters,
        type ManageRow,
        type ManageSort,
    } from "../manage/manageView";

    /**
     * FEAT-0749 — the body of the Manage surface, without a tab strip of its
     * own. The desk renders it twice since FEAT-0847: the alarms section of
     * its list, and the firing log in the drawer beside it; since FEAT-0843
     * the composer no longer carries a Manage tab — the desk owns the list,
     * and "Edit" opens the composer on the row's rule.
     */
    let {
        view,
        oncounts,
        showBanners = true,
        query = "",
        filters = NO_FILTERS,
        sort = "symbol",
        onnew,
    }: {
        view: "alerts" | "log";
        /**
         * FEAT-0847 — the desk mounts this body twice, the list and the log
         * drawer beside it; the store banners belong to one of them only.
         */
        showBanners?: boolean;
        /** The desk's filter bar, which sits above every section. */
        query?: string;
        filters?: ManageFilters;
        sort?: ManageSort;
        /** FEAT-0991 — the empty list offers the way to its first alarm. */
        onnew?: () => void;
        oncounts?: (counts: {
            timeframes: string[];
            alerts: number;
            log: number;
            total: number;
            /** FEAT-0980 — stored alarms that can fire now; the header's number. */
            armed: number;
            available: boolean;
        }) => void;
    } = $props();

    // Read once when the tab mounts, not derived from the alert list: the
    // notice must not vanish mid-read because the trader deleted the last
    // covered alert while it was on screen.
    let showCutoverNotice = $state(false);
    shouldShowCutoverNotice().then((shouldShow) => {
        showCutoverNotice = shouldShow;
    });

    function dismissCutoverNotice() {
        acknowledgeCutoverNotice();
        showCutoverNotice = false;
    }

    const translator: SentenceTranslator = (key, values) =>
        $_(key as TranslationKey, values ? { values } : undefined);

    const DUPLICATE_REFUSAL_KEYS: Record<DuplicateRefusal, TranslationKey> = {
        unknown: "dashboard.alerts.editMissing",
        bot: "dashboard.alerts.duplicateBot",
        unreadable: "dashboard.alerts.duplicateUnreadable",
        "write-failed": "dashboard.alerts.panel.storeWriteFailed",
        "anchor-failed": "dashboard.alerts.duplicateAnchorFailed",
        invalid: "dashboard.alerts.duplicateInvalid",
        "core-unavailable": "dashboard.alerts.duplicateUnavailable",
    };

    const SET_ENABLED_KEYS: Record<SetRuleEnabledReason, TranslationKey> = {
        unknown: "dashboard.alerts.editMissing",
        bot: "dashboard.alerts.editNotEditable",
        unreadable: "dashboard.alerts.editUnreadable",
        conflict: "dashboard.alerts.ruleChanged",
        "write-failed": "dashboard.alerts.panel.storeWriteFailed",
    };

    const intlTag = $derived(intlTagFor($locale));
    const dateFormatter = $derived(
        new Intl.DateTimeFormat(intlTag, {
            dateStyle: "medium",
            timeStyle: "short",
        }),
    );

    /*
      FEAT-0399 → FEAT-0747. Three dependencies, each for a distinct write:

      - `rulesVersion` — the rule set lives in localStorage, which no rune
        observes, so every path that writes it bumps that counter.
      - `firingsVersion` — an announcement writes the ledger and, for a
        repeating rule, touches no rule at all; without this the log would
        freeze on the very rules it exists to show.
      - `locale` — the sentences the row renders are built here.
    */
    let records = $derived.by(() => {
        void alertState.firingsVersion;
        return readShadowLedger().records;
    });

    let lastFiring = $derived(lastFiringByRule(records));

    let baseRows = $derived.by<ManageRow[]>(() => {
        void alertState.rulesVersion;
        const drawings = readDrawingAnchorLedger();
        const drawingIds = new Set(Object.keys(drawings.ledger));
        return buildManageRows(alarmRows(), drawingIds, translator, lastFiring);
    });

    let confirmingDeleteId = $state<string | null>(null);

    let visibleRows = $derived.by(() => {
        const filtered = filterManageRows(baseRows, filters, query);
        /*
          An open delete question keeps its row in the list: changing the
          search or a filter must not unmount the question unanswered.
        */
        if (confirmingDeleteId && !filtered.some((row) => row.id === confirmingDeleteId)) {
            const pending = baseRows.find((row) => row.id === confirmingDeleteId);
            if (pending) filtered.push(pending);
        }
        return sortManageRows(filtered, sort);
    });

    /*
     * FEAT-0847 — the bots derived from each alarm as it stands now, by the
     * core's content hash. An unreadable store costs the lineage, not the
     * list: the banners above already report the store.
     */
    let derivedBotsById = $derived.by(() => {
        void alertState.rulesVersion;
        const names = new Map<string, string[]>();
        let rules: RuleDocument[];
        try {
            rules = readRuleStore();
        } catch {
            return names;
        }
        const lineage = buildRuleLineage(
            rules,
            (rule) => ruleSchema.contentHash(rule),
            isBot,
            (rule) => ruleSchema.legacyContentHash(rule),
        );
        // Over the stored alarms, not the rows a search leaves: hashing the
        // whole store on every keystroke would put the core on the typing path.
        for (const row of baseRows) {
            const bots = lineage.derivedBotsOf(row.id);
            if (bots.length > 0) {
                names.set(row.id, bots.map((bot) => bot.name?.trim() || bot.id));
            }
        }
        return names;
    });

    // Bots fire through the same sink but never appear in `alarmRows`, so the
    // log needs them separately: otherwise an active bot reads as deleted, and
    // a bot whose ledger write failed disappears.
    let botRows = $derived.by(() => {
        void alertState.rulesVersion;
        return readBotLogRows();
    });
    // FEAT-0814 — a suppression names the veto clause that refused: the veto
    // the record stored, phrased in the reader's language, so editing the
    // veto later cannot re-attribute old entries. Only a record without one
    // falls back to the rule as it stands now; bots are looked up too, since
    // a vetoed bot is exactly the entry that must not read as "found no setup".
    let vetoClauseOf = $derived.by(() => {
        void alertState.rulesVersion;
        const documents = new Map<string, RuleDocument>();
        for (const row of baseRows) documents.set(row.id, row.rule as RuleDocument);
        try {
            for (const bot of readBots()) if (typeof bot.id === "string") documents.set(bot.id, bot);
        } catch (e) {
            // An unreadable store costs the bots their fallback clause, not
            // the log; `readBotLogRows` reports the store itself.
            logger.warn("alerts", "Could not read bots for the veto clauses", e);
        }
        return (record: ShadowFiringRecord): string | null => {
            const current = documents.get(record.id);
            // Stored data from `localStorage`: a malformed veto costs its entry
            // the clause, never the whole log -- like `sentenceFor` for a row.
            try {
                if (record.veto) {
                    const asRecorded = {
                        veto: record.veto,
                        trigger_timeframe: record.timeframe ?? current?.trigger_timeframe ?? "",
                    } as RuleDocument;
                    return renderVetoSentence(asRecorded, translator);
                }
                return current ? renderVetoSentence(current, translator) : null;
            } catch (e) {
                logger.warn("alerts", `Could not phrase the veto of a suppression for ${record.id}`, e);
                return null;
            }
        };
    });
    let logEntries = $derived(buildFiringLog(records, baseRows, botRows, vetoClauseOf));
    let timeframeChoices = $derived(timeframeOptions(baseRows));
    let armedCount = $derived(baseRows.filter((row) => row.status === "armed").length);

    // `alarmRows` degrades an unreadable rule store to an empty list. The
    // header must not turn that unknown into the definitive number zero.
    let rulesAvailable = $derived.by(() => {
        void alertState.rulesVersion;
        try {
            readRuleStore();
            return true;
        } catch {
            return false;
        }
    });

    // The shells own their tab labels; the counts come from the one place that
    // derives them, so a filtered list and its label cannot disagree.
    $effect(() => {
        // `total` is every alert regardless of filters, for a header that
        // answers "how many are there" rather than "how many does this view show".
        oncounts?.({
            alerts: visibleRows.length,
            log: logEntries.length,
            total: baseRows.length,
            armed: armedCount,
            available: rulesAvailable,
            timeframes: timeframeChoices,
        });
    });

    /*
      BUG-0485 -- the loop's inert record, keyed by rule id so each row can
      ask about itself. Read from `alertState`, which the loop feeds through
      its subscriber: the store's rule set lives in localStorage and cannot
      carry this, and the loop stays store-free by design.
    */
    let brokenById = $derived(
        new Map(alertState.unevaluableReport.map((report) => [report.ruleId, report])),
    );

    /**
     * BUG-0755 — why a suspended rule was disabled, as far as the reports
     * that did it can say. A rule disabled by the firing path has no entry in
     * either report; the generic hint is the honest answer there.
     */
    function suspendedReason(id: string): string | null {
        if (alertState.drawingReport?.suspended.includes(id)) {
            return $_("dashboard.alerts.suspendedDrawing");
        }
        if (alertState.orphanReport?.suspended.includes(id)) {
            return $_("dashboard.alerts.suspendedOrphan");
        }
        return null;
    }

    /**
     * FEAT-0748 — one labelled test to the channels this rule would use. The
     * service owns the body and the delivery; nothing here touches rule state,
     * so pressing it cannot spend a `once` rule.
     */
    function testRow(row: ManageRow) {
        // `StoredRule` is the store's partial shape; the sink has always cast it.
        const outcome = sendTestAnnouncement(row.rule as RuleDocument);
        // A toast is the only acknowledgement an external-only set produces:
        // the in-app channel is by definition not part of it.
        const label = channelsLabel(
            { local: outcome.delivered, external: outcome.external },
            $_,
        );
        uiState.showToast(
            outcome.duplicate
                ? $_("dashboard.alerts.panel.lifecycle.testSuppressed")
                : label === ""
                  ? $_("dashboard.alerts.panel.lifecycle.testNothing")
                  : $_("dashboard.alerts.panel.lifecycle.testDispatched", {
                        values: { channels: label },
                    }),
            "info",
        );
    }

    function deleteRow(id: string) {
        try {
            removeRule(id);
            alertState.rulesVersion += 1;
        } catch (e) {
            logger.error("alerts", "[Automation] Deleting a rule failed", e);
            const key =
                e !== null && typeof e === "object"
                    ? (e as { translationKey?: unknown }).translationKey
                    : undefined;
            uiState.showToast(
                $_(typeof key === "string" ? key as TranslationKey : "dashboard.alerts.panel.storeWriteFailed"),
                "error",
            );
        }
    }

    /**
     * FEAT-0542 — open the row's rule, which since FEAT-0848 means the
     * inspector beside the desk's list rather than the composer window.
     *
     * The desk is the only host of this list, so the pane is always the
     * destination; `showAlertInDesk` loads first and hands the host over only
     * when the load succeeded.
     *
     * The button only exists for rows `alarmRows()` returned, so a failure
     * here is a race (the rule vanished), a non-notification rule promoted
     * between render and click, or a rule store / drawing ledger that cannot
     * be read. Each needs its own toast: a click that opens nothing is
     * otherwise indistinguishable from a broken button.
     */
    async function editRow(id: string) {
        const outcome = await showAlertInDesk(id);
        switch (outcome) {
            case "loaded":
            case "kept":
                return;
            case "unreadable":
                uiState.showToast($_("dashboard.alerts.editUnreadable"), "error");
                return;
            case "bot":
                uiState.showToast($_("dashboard.alerts.editNotEditable"), "error");
                return;
            case "missing":
                uiState.showToast($_("dashboard.alerts.editMissing"), "error");
                return;
        }
    }

    /**
     * FEAT-0746 — pause/resume writes only `enabled`; the store keeps the
     * anchors, so resuming cannot replay a candle the rule already saw.
     */
    function toggleRow(row: ManageRow) {
        const result = setRuleEnabled(row.id, !row.enabled);
        if (!result.ok) {
            uiState.showToast($_(SET_ENABLED_KEYS[result.reason]), "error");
            return;
        }
        alertState.rulesVersion += 1;
    }

    /**
     * FEAT-0746 — the copy starts paused, with a fresh id and a provenance
     * link to the source hash. The UI composes the localised name, including
     * the "(copy)" suffix; the store carries the string but no locale logic.
     */
    function duplicateRow(row: ManageRow) {
        const baseName = ruleNameOf(row.rule) ?? row.symbol;
        const name = $_("dashboard.alerts.copyName", { values: { name: baseName } });
        const result = duplicateRule(row.id, name);
        if (!result.ok) {
            uiState.showToast($_(DUPLICATE_REFUSAL_KEYS[result.reason]), "error");
            return;
        }
        alertState.rulesVersion += 1;
        uiState.showToast($_("dashboard.alerts.duplicated"), "success");
    }
</script>

{#if showBanners}
<!--
  FEAT-0387: migrated alerts are evaluated on 1m candle close instead of per
  tick. Shown here rather than as a startup toast because this is the screen a
  trader is on when they think about their alarms.
-->
{#if showCutoverNotice}
    <div class="cutover-notice" role="status">
        <h3>{$_("dashboard.alerts.cutoverNoticeTitle")}</h3>
        <p>{$_("dashboard.alerts.cutoverNoticeBody")}</p>
        <button type="button" class="cutover-dismiss" onclick={dismissCutoverNotice}>
            {$_("dashboard.alerts.cutoverNoticeDismiss")}
        </button>
    </div>
{/if}

<!--
  FEAT-0387 cutover -- the "report" half of suspend-and-report
  (reconcileOrphanedRules.ts). Not dismissible and not derived once: `withheld`
  names alarms still armed despite unresolved doubt, and a trader has to see
  that for as long as it is true.
-->
{#if alertState.orphanReport && (alertState.orphanReport.suspended.length > 0 || alertState.orphanReport.withheld.length > 0)}
    <AlertBanner
        class="engine-warning"
        role={alertState.orphanReport.withheld.length > 0 ? "alert" : "status"}
    >
        {#if alertState.orphanReport.suspended.length > 0}
            <p>
                {$_("dashboard.alerts.orphanSuspendedHint", {
                    values: { count: alertState.orphanReport.suspended.length },
                })}
            </p>
        {/if}
        {#if alertState.orphanReport.withheld.length > 0}
            <p>
                {$_("dashboard.alerts.orphanWithheldHint", {
                    values: { count: alertState.orphanReport.withheld.length },
                })}
            </p>
        {/if}
    </AlertBanner>
{/if}

<!--
  FEAT-0399 -- the legacy alert path is gone, so an alert that never became a
  rule no longer evaluates anywhere. Named rather than counted: the trader
  cannot re-arm what the app will not tell them it dropped. `unreadable` gets
  its own line because "could not verify" must never be shown as "verified".
-->
{#if alertState.legacyMigrationReport && alertState.legacyMigrationReport.verdict !== "clean"}
    <AlertBanner class="engine-warning" role="alert">
        {#if alertState.legacyMigrationReport.verdict === "unmigrated"}
            <p>
                {$_("dashboard.alerts.legacyUnmigratedHint", {
                    values: { count: alertState.legacyMigrationReport.unmigrated.length },
                })}
            </p>
        {:else}
            <p>{$_("dashboard.alerts.legacyUnverifiedHint")}</p>
        {/if}
    </AlertBanner>
{/if}

<!--
  FEAT-0029 drawing reconciliation -- the "report" half of suspend-and-report
  (reconcileDrawingRules.ts). Same shape as the orphan banner above: a rule
  disabled because its drawing was deleted must say so in the panel, and a
  rule left armed because the drawing store proved nothing must stay visible
  for as long as it is true.
-->
{#if alertState.drawingReport && (alertState.drawingReport.suspended.length > 0 || alertState.drawingReport.withheld.length > 0)}
    <AlertBanner
        class="engine-warning"
        role={alertState.drawingReport.withheld.length > 0 ? "alert" : "status"}
    >
        {#if alertState.drawingReport.suspended.length > 0}
            <p>
                {$_("dashboard.alerts.drawingSuspendedHint", {
                    values: { count: alertState.drawingReport.suspended.length },
                })}
            </p>
        {/if}
        {#if alertState.drawingReport.withheld.length > 0}
            <p>
                {$_("dashboard.alerts.drawingWithheldHint", {
                    values: { count: alertState.drawingReport.withheld.length },
                })}
            </p>
        {/if}
    </AlertBanner>
{/if}

<!--
  The honest gap report: a candle period that never arrived for a series an
  armed rule watches. Not a toast and not an error — it is a fact about the
  data the alarm was evaluated on, and it belongs next to the alarms. One row
  per series until it is evicted (the loop keeps the record); a throttled
  background tab produces none, only a candle jump does.
-->
{#if alertState.seriesGapReport.length > 0}
    <div class="engine-info" role="status">
        <h3>{$_("dashboard.alerts.seriesGapTitle")}</h3>
        <p>{$_("dashboard.alerts.seriesGapHint")}</p>
        <ul>
            {#each alertState.seriesGapReport as gap (gap.symbol + ":" + gap.timeframe)}
                <li>
                    {$_("dashboard.alerts.seriesGapRow", {
                        values: {
                            symbol: gap.symbol,
                            timeframe: gap.timeframe,
                            candles: gap.missingCandles,
                        },
                    })}
                </li>
            {/each}
        </ul>
    </div>
{/if}

{/if}

{#if view === "alerts"}
    <div class="panel-body">
    {#if baseRows.length === 0}
        <div class="empty-state">
            {$_("dashboard.alerts.manageList.emptyAlerts")}
            {#if onnew}
                <button type="button" class="empty-new" data-testid="manage-empty-new" onclick={onnew}>
                    {$_("dashboard.controlCenter.newAlert")}
                </button>
            {/if}
        </div>
    {:else if visibleRows.length === 0}
        <div class="empty-state">
            {$_("dashboard.alerts.manageList.noMatches")}
        </div>
    {:else}
        <ControlTable label={$_("dashboard.alerts.manageList.tabAlerts", { values: { count: visibleRows.length } })} wide>
            <thead>
                <tr>
                    <th scope="col">{$_("dashboard.alerts.manageList.colName")}</th>
                    <th scope="col">{$_("dashboard.alerts.manageList.colSymbol")}</th>
                    <th scope="col">{$_("dashboard.alerts.manageList.colStatus")}</th>
                    <th scope="col" class="col-wide">{$_("dashboard.alerts.manageList.colCondition")}</th>
                    <th scope="col" class="col-wide">{$_("dashboard.alerts.manageList.colTiming")}</th>
                    <th scope="col" class="col-wide">{$_("dashboard.alerts.manageList.colLastFired")}</th>
                    <th scope="col" class="col-wide">{$_("common.channels")}</th>
                    <th scope="col">{$_("dashboard.alerts.manageList.colActions")}</th>
                </tr>
            </thead>
            <tbody>
                {#each visibleRows as row (row.id)}
                    <AlertRow
                        {row}
                        broken={brokenById.get(row.id)}
                        derivedBots={derivedBotsById.get(row.id)}
                        suspendedReason={suspendedReason(row.id)}
                        selected={alertPanelState.openId === row.id}
                        {dateFormatter}
                        onToggle={toggleRow}
                        onSelect={editRow}
                        onDuplicate={duplicateRow}
                        onDelete={deleteRow}
                        onTest={testRow}
                        onConfirming={(id) => (confirmingDeleteId = id)}
                    />
                {/each}
            </tbody>
        </ControlTable>
    {/if}
    </div>
{:else}
    <div class="panel-body">
        <FiringLog entries={logEntries} {dateFormatter} onOpenRule={editRow} />
    </div>
{/if}

<style>
    /* FEAT-0990 — the banner itself is AlertBanner; the panel only owns its margin. */
    :global(.engine-warning) {
        margin-bottom: var(--space-4);
    }
    .cutover-notice {
        margin-bottom: var(--space-4);
        padding: var(--space-3);
        background: var(--bg-secondary);
        border-radius: var(--radius-sm);
        border-left: 3px solid var(--accent-color, var(--border-color));
        color: var(--text-primary);
        font-size: 0.85rem;
    }
    .engine-info {
        margin-bottom: var(--space-4);
        padding: var(--space-3);
        background: var(--bg-secondary);
        border-radius: var(--radius-sm);
        border-left: 3px solid var(--accent-color, var(--border-color));
        color: var(--text-primary);
        font-size: 0.85rem;
    }
    .engine-info h3 {
        margin: 0 0 var(--space-2) 0;
        font-size: 0.9rem;
    }
    .engine-info p {
        margin: 0 0 var(--space-2) 0;
        color: var(--text-secondary);
        line-height: 1.5;
    }
    .engine-info ul {
        margin: 0;
        padding-left: 1.25rem;
        color: var(--text-secondary);
    }
    .cutover-notice h3 {
        margin: 0 0 var(--space-2) 0;
        font-size: 0.9rem;
    }
    .cutover-notice p {
        margin: 0 0 var(--space-3) 0;
        color: var(--text-secondary);
        line-height: 1.5;
    }
    .cutover-dismiss {
        padding: var(--space-1) var(--space-3);
        background: transparent;
        color: var(--text-primary);
        border: 1px solid var(--border-color);
        border-radius: var(--radius-sm);
        cursor: pointer;
        font-size: 0.8rem;
    }
    .cutover-dismiss:hover {
        background: var(--bg-tertiary, var(--bg-secondary));
    }
    .panel-body {
        display: flex;
        flex-direction: column;
        gap: var(--space-2);
    }
    .empty-state {
        text-align: center;
        color: var(--text-secondary);
        padding: var(--space-6);
    }
    .empty-new {
        display: block;
        margin: var(--space-3) auto 0;
        min-block-size: 1.5rem;
        padding: var(--space-1) var(--space-3);
        background: none;
        border: 1px solid var(--accent-ink);
        border-radius: var(--radius-sm);
        color: var(--accent-ink);
        cursor: pointer;
    }
    .empty-new:focus-visible {
        outline: 2px solid var(--focus-ring-color);
        outline-offset: 1px;
    }
</style>
