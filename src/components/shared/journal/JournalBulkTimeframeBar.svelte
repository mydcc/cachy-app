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
    import { normalizeRepairTimeframe } from "../../../lib/journalEntry";
    import { isClosedTradeStatus } from "../../../lib/calculators/stats";
    import type { JournalEntry } from "../../../stores/types";
    import Button from "../Button.svelte";
    import SelectDropdown from "../SelectDropdown.svelte";

    interface Props {
        selectedEntries: JournalEntry[];
        filteredTotalCount: number;
        isRepairing?: boolean;
        onApply: (targetTimeframe: string, overwriteExisting: boolean) => void;
        onSelectAllFiltered?: () => void;
        onClearSelection: () => void;
    }

    let {
        selectedEntries,
        filteredTotalCount,
        isRepairing = false,
        onApply,
        onSelectAllFiltered,
        onClearSelection,
    }: Props = $props();

    const TIMEFRAMES = ["1m", "5m", "15m", "30m", "1h", "4h", "1d"] as const;
    const timeframeOptions = TIMEFRAMES.map((tf) => ({ value: tf, label: tf }));

    let targetTimeframe = $state("1h");
    let overwriteExisting = $state(false);

    let counts = $derived.by(() => {
        let missing = 0;
        let alreadySet = 0;
        let applicable = 0;
        let atrEligible = 0;

        for (const entry of selectedEntries) {
            const currentTf = normalizeRepairTimeframe(entry.timeframe);
            const willUpdate = !currentTf || (overwriteExisting && currentTf !== targetTimeframe);
            if (!currentTf) {
                missing++;
            } else {
                alreadySet++;
            }
            if (willUpdate) {
                applicable++;
                if (!entry.isPaper && isClosedTradeStatus(entry.status)) {
                    atrEligible++;
                }
            }
        }

        return {
            selected: selectedEntries.length,
            missing,
            alreadySet,
            applicable,
            atrEligible,
            labelOnly: applicable - atrEligible,
        };
    });
</script>

<div
    class="bulk-timeframe-bar flex flex-wrap items-center justify-between gap-3 px-3 py-2 rounded-xl border border-[var(--accent-color)] bg-[var(--bg-secondary)] text-xs"
    data-testid="journal-bulk-timeframe-bar"
>
    <div class="flex flex-wrap items-center gap-2 min-w-0">
        <span class="font-bold text-[var(--text-primary)] whitespace-nowrap" data-testid="bulk-selected-count">
            {$_("journal.bulkTimeframe.selectedCount", {
                values: { count: counts.selected },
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
                    values: { count: counts.labelOnly },
                })}
            </span>
        {/if}
        {#if onSelectAllFiltered && filteredTotalCount > counts.selected}
            <Button
                variant="outline"
                size="xs"
                disabled={isRepairing}
                onClick={onSelectAllFiltered}
            >
                {$_("journal.bulkTimeframe.selectAllFiltered", {
                    values: { count: filteredTotalCount },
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
                    disabled={isRepairing}
                    data-testid="journal-bulk-overwrite-checkbox"
                />
                <span>{$_("journal.bulkTimeframe.overwriteExisting")}</span>
            </label>
        {/if}

        <div class="w-24">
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
            variant="accent"
            size="xs"
            disabled={isRepairing || counts.applicable === 0}
            onClick={() => onApply(targetTimeframe, overwriteExisting)}
        >
            {#if isRepairing}
                {$_("journal.bulkTimeframe.applying")}
            {:else}
                {$_("journal.bulkTimeframe.apply", {
                    values: { count: counts.applicable },
                })}
            {/if}
        </Button>

        <Button
            variant="ghost-muted"
            size="xs"
            disabled={isRepairing}
            ariaLabel={$_("journal.bulkTimeframe.clearSelection")}
            onClick={onClearSelection}
        >
            ✕ {$_("journal.bulkTimeframe.clearSelection")}
        </Button>
    </div>
</div>
