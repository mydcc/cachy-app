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
  CSV rows that did not reach the journal (FEAT-1079). Discarding one is the
  trader's statement that it holds no loss of today.
-->
<script lang="ts">
  import { _ } from "../../../locales/i18n";
  import Button from "../Button.svelte";
  import { modalState } from "../../../stores/modal.svelte";
  import { uiState } from "../../../stores/ui.svelte";
  import { importUnresolved, mayCloseOn, type UnresolvedRow } from "../../../stores/importUnresolved.svelte";
  import { utcDayStart } from "../../../utils/utcDay";
  import { journalSymbol } from "../../../lib/journalSymbol";
  import { groupThousands } from "../../../lib/i18n/formatDecimal";

  const held = $derived(importUnresolved.list);
  const count = (n: number) => ({ values: { count: n, shown: groupThousands(String(n)) } });

  async function discard(row?: UnresolvedRow) {
    const confirmed = await modalState.show(
      $_("journal.unresolvedImport.discardTitle"),
      $_("journal.unresolvedImport.discardMessage"),
      "confirm",
    );
    if (!confirmed) return;
    const stored = row ? importUnresolved.remove((other) => other.key === row.key) : importUnresolved.clear();
    if (!stored) uiState.showToast($_("journal.unresolvedImport.notStored"), "error");
  }
</script>

{#if held.damaged || held.rows.length > 0}
  <section
    class="rounded-xl border border-[var(--border-color)] bg-[var(--bg-secondary)] px-3 py-2 text-xs text-[var(--text-primary)]"
    data-testid="unresolved-import"
  >
    <div class="flex items-center justify-between gap-3">
      <h3 class="font-bold">
        {held.damaged ? $_("journal.unresolvedImport.damaged") : $_("journal.unresolvedImport.heading", count(held.rows.length))}
      </h3>
      <Button variant="outline" size="sm" testid="unresolved-discard-all" onClick={() => discard()}>
        {$_("journal.unresolvedImport.discardAll")}
      </Button>
    </div>
    <ul class="mt-1 max-h-40 space-y-1 overflow-y-auto">
      {#each held.rows as row (row.key)}
        <li class="flex items-center justify-between gap-3" data-testid="unresolved-row">
          <div class="min-w-0">
            <span class="font-mono">
              {$_("modals.import.rowNumber", { values: { row: groupThousands(String(row.row)) } })}:
              {journalSymbol(row.symbol)} · {row.status} {row.amount}
            </span>
            {#if row.column}<span class="text-[var(--text-secondary)]">· {row.column}</span>{/if}
            {#if mayCloseOn(row, utcDayStart(Date.now()))}
              <div class="text-[var(--warning-ink)]" data-testid="unresolved-blocks">{$_("journal.unresolvedImport.blocks")}</div>
            {/if}
          </div>
          <!-- Damaged text cannot be rewritten row by row; only "discard all" can. -->
          {#if !held.damaged}
            <Button variant="outline" size="sm" testid="unresolved-discard" onClick={() => discard(row)}>
              {$_("journal.unresolvedImport.discard")}
            </Button>
          {/if}
        </li>
      {/each}
    </ul>
  </section>
{/if}
