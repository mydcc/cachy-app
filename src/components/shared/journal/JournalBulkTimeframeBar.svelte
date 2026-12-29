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
    import { _ } from "../../../locales/i18n";
    import { groupThousands } from "../../../lib/i18n/formatDecimal";
    import { normalizeRepairTimeframe } from "../../../lib/journalEntry";
    import { isClosedTradeStatus } from "../../../lib/calculators/stats";
    import type { JournalEntry } from "../../../stores/types";
    import Button from "../Button.svelte";
    import SelectDropdown from "../SelectDropdown.svelte";

    interface Props {
        selectedEntries: JournalEntry[];
        filteredTotalCount: number;
        onApply: (targetTimeframe: string, overwriteExisting: boolean) => void;
        onSelectAllFiltered?: () => void;
        onClearSelection: () => void;
    }

    let {
        selectedEntries,
        filteredTotalCount,
        onApply,
        onSelectAllFiltered,
        onClearSelection,
    }: Props = $props();

    const TIMEFRAMES = ["1m", "5m", "15m", "30m", "1h", "4h", "1d"] as const;
    let timeframeOptions = $derived([
        { value: "", label: $_("journal.bulkTimeframe.selectPlaceholder") },
        ...TIMEFRAMES.map((tf) => ({ value: tf, label: tf })),
    ]);

    // ADR-0034: never preselect/guess a default timeframe; require an explicit pick.
    let targetTimeframe = $state("");
    let overwriteExisting = $state(false);

    let counts = $derived.by(() => {
        const hasTarget = Boolean(normalizeRepairTimeframe(targetTimeframe));
        let missing = 0;
        let alreadySet = 0;
        let patchCount = 0;
        let retryAtrCount = 0;
        let atrEligible = 0;
        let labelOnly = 0;

        for (const entry of selectedEntries) {
            const currentTf = normalizeRepairTimeframe(entry.timeframe);
            const isAtrEligible = !entry.isPaper && isClosedTradeStatus(entry.status);
            if (!currentTf) {
                missing++;
            } else {
                alreadySet++;
            }

            const prospectivePatch =
                !currentTf ||
                (overwriteExisting && (!hasTarget || currentTf !== targetTimeframe));

            if (prospectivePatch) {
                patchCount++;
                if (isAtrEligible) {
                    atrEligible++;
                } else {
                    labelOnly++;
                }
            } else if (
                hasTarget &&
                isAtrEligible &&
                !entry.atrValue &&
                currentTf === targetTimeframe
            ) {
                retryAtrCount++;
                atrEligible++;
            }
        }

        return {
            hasTarget,
            selected: selectedEntries.length,
            missing,
            alreadySet,
            patchCount,
            retryAtrCount,
            actionable: hasTarget ? patchCount + retryAtrCount : 0,
            atrEligible,
            labelOnly,
        };
    });
</script>

<div
    class="bulk-timeframe-bar flex flex-wrap items-center justify-between gap-3 px-3 py-2 rounded-xl border border-[var(--accent-ink)] bg-[var(--bg-secondary)] text-xs"
    data-testid="journal-bulk-timeframe-bar"
>
    <div class="flex flex-wrap items-center gap-2 min-w-0">
        <span class="font-bold text-[var(--text-primary)] whitespace-nowrap" data-testid="bulk-selected-count">
            {$_("journal.bulkTimeframe.selectedCount", {
                values: { count: groupThousands(String(counts.selected)) },
            })}
        </span>
        <span class="text-[var(--text-secondary)]" data-testid="bulk-breakdown">
            {$_("journal.bulkTimeframe.breakdown", {
                values: {
                    missing: counts.missing,
                    existing: counts.alreadySet,
                    atrEligible: counts.atrEligible,
                },
            })}
        </span>
        {#if counts.labelOnly > 0}
            <span class="text-[11px] text-[var(--text-secondary)]" data-testid="bulk-label-only-hint">
                {$_("journal.bulkTimeframe.labelOnlyHint", {
                    values: { count: groupThousands(String(counts.labelOnly)) },
                })}
            </span>
        {/if}
        {#if onSelectAllFiltered && filteredTotalCount > counts.selected}
            <Button
                variant="outline"
                size="xs"
                onClick={onSelectAllFiltered}
            >
                {$_("journal.bulkTimeframe.selectAllFiltered", {
                    values: { count: groupThousands(String(filteredTotalCount)) },
                })}
            </Button>
        {/if}
    </div>

    <div class="flex flex-wrap items-center gap-2.5">
        {#if counts.alreadySet > 0}
            <label class="flex items-center gap-1.5 cursor-pointer select-none text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
                <input
                    type="checkbox"
                    bind:checked={overwriteExisting}
                    data-testid="journal-bulk-overwrite-checkbox"
                />
                <span>{$_("journal.bulkTimeframe.overwriteExisting")}</span>
            </label>
        {/if}

        <div class="w-36">
            <SelectDropdown
                id="journal-bulk-timeframe-select"
                testId="journal-bulk-timeframe-select"
                label={$_("journal.bulkTimeframe.timeframeLabel")}
                value={targetTimeframe}
                options={timeframeOptions}
                onSelect={(v) => (targetTimeframe = v)}
            />
        </div>

        <Button
            id="journal-bulk-timeframe-apply"
            variant="accent"
            size="xs"
            disabled={!counts.hasTarget || counts.actionable === 0}
            onClick={() => onApply(targetTimeframe, overwriteExisting)}
        >
            {#if !counts.hasTarget}
                {$_("journal.bulkTimeframe.applyChoose")}
            {:else if counts.patchCount === 0 && counts.retryAtrCount > 0}
                {$_("journal.bulkTimeframe.retryAtr", {
                    values: {
                        timeframe: targetTimeframe,
                        count: groupThousands(String(counts.retryAtrCount)),
                    },
                })}
            {:else}
                {$_("journal.bulkTimeframe.apply", {
                    values: {
                        timeframe: targetTimeframe,
                        count: groupThousands(String(counts.patchCount)),
                    },
                })}
            {/if}
        </Button>

        <Button
            variant="ghost-muted"
            size="xs"
            ariaLabel={$_("journal.bulkTimeframe.clearSelection")}
            onClick={onClearSelection}
        >
            ✕ {$_("journal.bulkTimeframe.clearSelection")}
        </Button>
    </div>
</div>
