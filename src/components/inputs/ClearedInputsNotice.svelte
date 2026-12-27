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
  /*
   * BUG-1016 — says what a change of symbol removed from the form and the
   * trader has to enter again. The region stays mounted, so a screen reader
   * hears the text when it appears.
   */
  import { untrack } from "svelte";
  import { _ } from "../../locales/i18n";
  import { tradeState } from "../../stores/trade.svelte";
  import { enteredInputs } from "../../lib/symbolInputs";

  const LABELS = {
    targets: "dashboard.clearedInputs.targets",
    stopLoss: "dashboard.clearedInputs.stopLoss",
    positionSize: "dashboard.clearedInputs.positionSize",
  } as const;

  const removed = $derived(tradeState.clearedInputs);

  // What the trader has entered again is done, also if it is emptied later.
  $effect(() => {
    const entered = enteredInputs(tradeState);
    untrack(() => {
      const open = tradeState.clearedInputs.filter((field) => !entered.includes(field));
      if (open.length !== tradeState.clearedInputs.length) tradeState.clearedInputs = open;
    });
  });
</script>

<div role="status" data-testid="cleared-inputs-notice">
  {#if removed.length > 0}
    <div
      class="flex items-start justify-between gap-2 mb-4 p-2 rounded-md border border-[var(--warning-ink)] text-xs text-[var(--text-primary)]"
    >
      <span>
        {$_("dashboard.clearedInputs.message", {
          values: { fields: removed.map((field) => $_(LABELS[field])).join(", ") },
        })}
      </span>
      <button
        type="button"
        class="shrink-0 underline text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
        data-track-id="btn-dismiss-cleared-inputs"
        onclick={() => (tradeState.clearedInputs = [])}
      >
        {$_("dashboard.clearedInputs.dismiss")}
      </button>
    </div>
  {/if}
</div>
