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
  FEAT-0747 — the Log tab: what was announced, read from the firing ledger.

  The ledger is the record of announcements, not a second history of rules.
  An entry survives deleting its rule, because a trader removing an obsolete
  alert is not asking to erase the evidence that it fired.
-->
<script lang="ts">
    import { _ } from "../../../locales/i18n";
    import { groupThousands } from "../../../lib/i18n/formatDecimal";
    import ControlTable from "../controlcenter/ControlTable.svelte";
    import { SHADOW_LEDGER_MAX_RECORDS } from "../../../services/alertEngine/shadowLedger";
    import type { FiringEntry } from "./manageView";
    import type { TranslationKey } from "../../../locales/schema";

    let {
        entries,
        dateFormatter,
        onOpenRule,
    }: {
        entries: readonly FiringEntry[];
        dateFormatter: Intl.DateTimeFormat;
        onOpenRule: (ruleId: string) => void;
    } = $props();

    /** FEAT-0814 — which entries the log shows: one chronology, two kinds. */
    type LogFilter = "all" | "fired" | "suppressed";
    const LOG_FILTERS: readonly LogFilter[] = ["all", "fired", "suppressed"];
    let filter = $state<LogFilter>("all");
    let shown = $derived(
        filter === "all"
            ? entries
            : entries.filter((entry) => entry.suppressed === (filter === "suppressed")),
    );

    function format(ms: number | null): string {
        return ms === null ? "" : dateFormatter.format(new Date(ms));
    }
</script>

<div class="log-toolbar">
    <label class="log-filter">
        <span>{$_("dashboard.alerts.manageList.logFilter")}</span>
        <select bind:value={filter} data-testid="log-filter">
            {#each LOG_FILTERS as option (option)}
                <option value={option}>
                    {$_(`dashboard.alerts.manageList.logFilterOption.${option}` as TranslationKey)}
                </option>
            {/each}
        </select>
    </label>
    <span class="log-cap">
        {$_("dashboard.alerts.manageList.logCap", { values: { count: groupThousands(String(SHADOW_LEDGER_MAX_RECORDS)) } })}
    </span>
</div>

{#if shown.length === 0}
    <div class="empty-state">{$_("dashboard.alerts.manageList.logEmpty")}</div>
{:else}
    <ControlTable label={$_("dashboard.alerts.manageList.tabLog", { values: { count: groupThousands(String(shown.length)) } })} wide>
        <thead>
            <tr>
                <th scope="col">{$_("dashboard.alerts.manageList.colSymbol")}</th>
                <th scope="col">{$_("dashboard.alerts.manageList.colTime")}</th>
                <th scope="col">{$_("dashboard.alerts.manageList.colRule")}</th>
                <th scope="col">{$_("dashboard.alerts.manageList.colTimeframe")}</th>
                <th scope="col">{$_("dashboard.alerts.manageList.colResult")}</th>
                <th scope="col">{$_("dashboard.alerts.manageList.colCandle")}</th>
            </tr>
        </thead>
        <tbody>
            {#each shown as entry, index (`${entry.ruleId}:${entry.recordedAtMs}:${entry.anchorMs}:${index}`)}
                {@const anchor = format(entry.anchorMs)}
                <tr class="log-item" data-suppressed={entry.suppressed} data-testid={`log-row-${entry.ruleId}-${index}`}>
                    <th scope="row">{entry.symbol}</th>
                    <td class="control-table-muted">
                        {#if entry.recordedAtMs !== null}
                            {format(entry.recordedAtMs)}
                        {:else}
                            <span
                                class="anchor-time"
                                title={$_("dashboard.alerts.manageList.logAnchorOnly")}
                            >
                                {$_("dashboard.alerts.manageList.logAnchorOnly")} {anchor}
                            </span>
                        {/if}
                    </td>
                    <td>
                        {#if entry.ruleIsBot}
                            <span class="bot-rule">
                                {$_("dashboard.alerts.manageList.logBotRule")}
                            </span>
                        {:else if entry.ruleExists}
                            <button
                                type="button"
                                class="rule-link"
                                aria-label={$_("dashboard.alerts.manageList.openRule", {
                                    values: { name: entry.ruleName ?? entry.ruleId },
                                })}
                                onclick={() => onOpenRule(entry.ruleId)}
                            >
                                {entry.ruleName ?? entry.ruleId}
                            </button>
                        {:else}
                            <span class="deleted-rule">
                                {$_("dashboard.alerts.manageList.logDeletedRule")}
                            </span>
                        {/if}
                    </td>
                    <td class="control-table-muted">{entry.timeframe || "—"}</td>
                    <td>
                        <div class="result-stack">
                            {#if entry.suppressed}
                                <span class="veto-badge">
                                    {$_("dashboard.alerts.manageList.logSuppressed")}
                                </span>
                            {:else if entry.verdict}
                                <span>{entry.verdict}</span>
                            {/if}
                            {#if entry.suppressed && entry.vetoClause}
                                <span class="veto-clause" data-testid="veto-clause">
                                    {$_("dashboard.alerts.manageList.logVetoClause", { values: { clause: entry.vetoClause } })}
                                </span>
                            {/if}
                        </div>
                    </td>
                    <td class="control-table-muted">
                        {#if anchor && entry.recordedAtMs !== null}
                            {anchor}
                        {:else}
                            —
                        {/if}
                    </td>
                </tr>
            {/each}
        </tbody>
    </ControlTable>
{/if}

<style>
    .log-toolbar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--space-3);
        flex-wrap: wrap;
    }

    .log-filter {
        display: inline-flex;
        align-items: center;
        gap: var(--space-2);
        color: var(--text-secondary);
        font-size: var(--type-xs);
    }

    .log-filter select {
        min-block-size: 1.75rem;
        padding: 0 var(--space-2);
        border: 1px solid var(--border-color);
        border-radius: var(--radius-sm);
        background: var(--bg-primary);
        color: var(--text-primary);
    }

    .log-cap {
        color: var(--text-secondary);
        font-size: var(--text-2xs);
    }

    .veto-badge {
        display: inline-flex;
        align-items: center;
        min-block-size: 1.25rem;
        padding: 0 var(--space-2);
        border: 1px solid var(--warning-ink);
        border-radius: var(--radius-sm);
        color: var(--warning-ink);
        font-size: var(--text-2xs);
        font-weight: 650;
        text-transform: uppercase;
    }

    .result-stack {
        display: flex;
        flex-direction: column;
        gap: var(--space-1);
    }

    .veto-clause {
        max-inline-size: 360px;
        color: var(--text-secondary);
        font-size: var(--text-2xs);
        white-space: normal;
    }

    .rule-link {
        padding: 0;
        border: none;
        background: none;
        color: var(--accent-ink);
        cursor: pointer;
        font-size: var(--type-xs);
        text-decoration: underline;
    }

    .deleted-rule,
    .bot-rule,
    .anchor-time {
        color: var(--text-secondary);
        font-size: 0.72rem;
    }

    .empty-state {
        padding: var(--space-6);
        color: var(--text-secondary);
        text-align: center;
    }
</style>
