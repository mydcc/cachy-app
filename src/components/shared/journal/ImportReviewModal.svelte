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
  "Review import": what a CSV file would do to the journal, before it does it.
  The plan follows the journal while the dialog is open.
-->
<script lang="ts">
  import { onDestroy, untrack } from "svelte";
  import { _ } from "../../../locales/i18n";
  import type { TranslationKey } from "../../../locales/schema";
  import ModalFrame from "../ModalFrame.svelte";
  import Button from "../Button.svelte";
  import { importReview } from "../../../stores/importReview.svelte";
  import { importUnresolved } from "../../../stores/importUnresolved.svelte";
  import { journalState } from "../../../stores/journal.svelte";
  import { releasedBy } from "../../../lib/importUnresolvedRows";
  import {
    buildImportPlan,
    emptyChoices,
    type ConflictChoice,
    type ImportChange,
    type ImportChoices,
    type StoredChoice,
  } from "../../../services/csvImportReview";
  import { KNOWN_JOURNAL_STATUSES, type JournalStatus } from "../../../lib/journalStatus";
  import { journalSymbol } from "../../../lib/journalSymbol";
  import { formatDecimalDynamic, groupThousands } from "../../../lib/i18n/formatDecimal";
  import type { JournalEntry } from "../../../stores/types";

  // The session this dialog was opened for; a later one gets its own dialog.
  const session = untrack(() => importReview.session);

  // The trades stored now: one that is gone later was deleted during the review.
  let choices = $state.raw(
    untrack(() => ({
      ...emptyChoices(),
      known: new Set(journalState.entries.map((entry) => String(entry.id).toLowerCase())),
    })),
  );

  const cache = new Map<string, unknown>();
  const plan = $derived(
    session
      ? buildImportPlan(session.text, journalState.entries, choices, { ...session.options, cache })
      : null,
  );

  // A corrected file may change nothing and still let held rows go.
  const releases = $derived(
    !!plan &&
      plan.writes.length === 0 &&
      importUnresolved.list.rows.some(releasedBy(plan, journalState.entries)),
  );
  const idle = $derived(!!plan && plan.writes.length === 0 && plan.unresolved.length === 0 && !releases);

  // Only what needs no decision, or is left out without one, may be cut off.
  const SHOWN = { statuses: 20, conflicts: 50, unreadable: 50 };

  const STATUS_KEYS: Partial<Record<JournalStatus, TranslationKey>> = {
    Won: "journal.filterWon",
    Lost: "journal.filterLost",
    Open: "journal.filterOpen",
    Closed: "journal.filterClosed",
  };
  const statusLabel = (status: JournalStatus) => {
    const key = STATUS_KEYS[status];
    return key ? $_(key) : status;
  };
  const count = (n: number) => ({ values: { count: n, shown: groupThousands(String(n)) } });
  const day = (entry: JournalEntry) => {
    const date = new Date(entry.date);
    return Number.isFinite(date.getTime()) ? date.toLocaleDateString() : entry.date;
  };
  const money = (entry: JournalEntry) => formatDecimalDynamic(entry.totalNetProfit, 8);

  function chooseStatus(word: string, value: string) {
    const status = new Map(choices.status);
    const known = KNOWN_JOURNAL_STATUSES.find((s) => s === value);
    if (known) status.set(word, known);
    else status.delete(word);
    choices = { ...choices, status };
  }

  function chooseChange(change: ImportChange, choice: StoredChoice) {
    const changes = new Map(choices.changes).set(change.key, { choice, seen: change.fingerprint });
    choices = { ...choices, changes };
  }

  function chooseConflict(id: string, value: string) {
    const choice: ConflictChoice = value === "none" || value === "all" ? value : Number(value); // audit: safe — a row number
    choices = { ...choices, conflicts: new Map(choices.conflicts).set(id, choice) };
  }

  const answer = (value: ImportChoices | null) => {
    if (importReview.session !== session) return;
    // A collision leaves only cancel: its rows hold the daily limit anyway.
    const held = !value && plan?.collision && plan.unresolved.length > 0;
    importReview.finish(held ? { ...choices, heldOnCancel: plan.unresolved } : value);
  };

  onDestroy(() => answer(null));

  const selectClass =
    "rounded border border-[var(--border-color)] bg-[var(--bg-primary)] px-2 py-1 text-xs text-[var(--text-primary)]";
</script>

<ModalFrame isOpen title={$_("modals.import.reviewTitle")} onclose={() => answer(null)} width={640} height={520}>
  {#if plan}
    <div class="flex h-full flex-col gap-3 p-1 text-xs text-[var(--text-primary)]">
      <p class="text-[var(--text-secondary)]" data-testid="import-summary">
        {$_("modals.import.summaryNew", count(plan.added.length))} ·
        {$_("modals.import.summaryChanged", count(plan.changes.length))} ·
        {$_("modals.import.summaryUnchanged", count(plan.unchanged))}
      </p>

      <div class="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto">
        {#if plan.changes.length > 0}
          <section>
            <h3 class="mb-1 font-bold">{$_("modals.import.changesHeading")}</h3>
            <ul class="space-y-1">
              {#each plan.changes as change (change.key)}
                <li class="flex items-center justify-between gap-3 rounded border border-[var(--border-color)] bg-[var(--bg-secondary)] px-2 py-1">
                  <div class="min-w-0">
                    <div class="font-mono">
                      {day(change.stored)} · {journalSymbol(change.stored.symbol)}{#if journalSymbol(change.incoming.symbol) !== journalSymbol(change.stored.symbol)}
                        → {journalSymbol(change.incoming.symbol)}{/if} ·
                      {#if change.incoming.entryPrice && !change.incoming.entryPrice.equals(change.stored.entryPrice ?? 0)}
                        {formatDecimalDynamic(change.stored.entryPrice, 8)} → {formatDecimalDynamic(change.incoming.entryPrice, 8)} ·
                      {/if}
                      {statusLabel(change.stored.status)} {money(change.stored)}
                      → {statusLabel(change.incoming.status)} {money(change.incoming)}
                    </div>
                    <div class="truncate text-[var(--text-secondary)]">
                      {$_("modals.import.changedColumns", { values: { columns: change.columns.join(", ") } })}
                    </div>
                    {#each change.missing as gap (gap)}
                      <div class="text-[var(--warning-ink)]" data-testid="import-warning">{$_(`modals.import.${gap}`)}</div>
                    {/each}
                    {#if change.incoming.unresolvedSince && !change.stored.unresolvedSince}
                      <div class="text-[var(--text-secondary)]">{$_("modals.import.resultAsked")}</div>
                    {/if}
                  </div>
                  <select
                    class={selectClass}
                    data-testid="import-change-{change.key}"
                    aria-label="{day(change.stored)} {journalSymbol(change.stored.symbol)}"
                    value={change.choice}
                    onchange={(e) => chooseChange(change, e.currentTarget.value === "replace" ? "replace" : "keep")}
                  >
                    <option value="keep">{$_("modals.import.keep")}</option>
                    <option value="replace">{$_("modals.import.replace")}</option>
                  </select>
                </li>
              {/each}
            </ul>
          </section>
        {/if}

        {#if plan.unknownStatuses.length > 0}
          <section>
            <h3 class="mb-1 font-bold">{$_("modals.import.statusHeading")}</h3>
            <ul class="space-y-1">
              {#each plan.unknownStatuses.slice(0, SHOWN.statuses) as unknown (unknown.key)}
                <li class="flex items-center justify-between gap-3">
                  <span>"{unknown.word}" ({$_("modals.import.rowCount", count(unknown.rows))})</span>
                  <select
                    class={selectClass}
                    data-testid="import-status-{unknown.key}"
                    aria-label={unknown.word}
                    value={choices.status.get(unknown.key) ?? ""}
                    onchange={(e) => chooseStatus(unknown.key, e.currentTarget.value)}
                  >
                    <option value="">{$_("modals.import.leaveOut")}</option>
                    {#each KNOWN_JOURNAL_STATUSES as status (status)}
                      <option value={status}>{statusLabel(status)}</option>
                    {/each}
                  </select>
                </li>
              {/each}
            </ul>
            {#if plan.unknownStatuses.length > SHOWN.statuses}
              <p class="text-[var(--text-secondary)]">{$_("modals.import.more", count(plan.unknownStatuses.length - SHOWN.statuses))}</p>
            {/if}
          </section>
        {/if}

        {#if plan.conflicts.length > 0}
          <section>
            <h3 class="mb-1 font-bold">{$_("modals.import.conflictHeading")}</h3>
            <p class="mb-1 text-[var(--warning-ink)]">{$_("modals.import.conflictWarning")}</p>
            <ul class="space-y-1">
              {#each plan.conflicts.slice(0, SHOWN.conflicts) as conflict (conflict.id)}
                <li class="flex items-center justify-between gap-3">
                  <div class="min-w-0 font-mono">
                    {#each conflict.rows as option (option.row)}
                      <div>
                        {$_("modals.import.rowNumber", { values: { row: groupThousands(String(option.row)) } })}: {day(option.entry)} ·
                        {journalSymbol(option.entry.symbol)} · {statusLabel(option.entry.status)}
                        {money(option.entry)} · {formatDecimalDynamic(option.entry.entryPrice, 8)}
                      </div>
                    {/each}
                  </div>
                  <select
                    class={selectClass}
                    data-testid="import-conflict-{conflict.id}"
                    aria-label={conflict.id}
                    value={String(conflict.choice)}
                    onchange={(e) => chooseConflict(conflict.id, e.currentTarget.value)}
                  >
                    <option value="none">{$_("modals.import.conflictNone")}</option>
                    {#each conflict.rows as option (option.row)}
                      <option value={String(option.row)}>
                        {$_("modals.import.rowNumber", { values: { row: groupThousands(String(option.row)) } })}
                      </option>
                    {/each}
                    {#if conflict.allAllowed}
                      <option value="all">{$_("modals.import.conflictAll")}</option>
                    {/if}
                  </select>
                </li>
              {/each}
            </ul>
            {#if plan.conflicts.length > SHOWN.conflicts}
              <p class="text-[var(--text-secondary)]">{$_("modals.import.more", count(plan.conflicts.length - SHOWN.conflicts))}</p>
            {/if}
          </section>
        {/if}

        {#if plan.unreadable.length > 0}
          <section>
            <h3 class="mb-1 font-bold">{$_("modals.import.unreadableHeading")}</h3>
            <ul class="text-[var(--text-secondary)]">
              {#each plan.unreadable.slice(0, SHOWN.unreadable) as bad (bad.row)}
                <li data-testid="import-unreadable">
                  {$_("modals.import.rowNumber", { values: { row: groupThousands(String(bad.row)) } })}:
                  {#if bad.duplicate}{$_("modals.import.rowDuplicate")}{:else if bad.column}{bad.column}: "{bad.value}"{:else}{$_("modals.import.rowShape")}{/if}
                </li>
              {/each}
            </ul>
            {#if plan.unreadable.length > SHOWN.unreadable}
              <p class="text-[var(--text-secondary)]">{$_("modals.import.more", count(plan.unreadable.length - SHOWN.unreadable))}</p>
            {/if}
          </section>
        {/if}
      </div>

      {#if plan.keptStored > 0}
        <p class="text-[var(--text-secondary)]">{$_("modals.import.skippedKeptNote", count(plan.keptStored))}</p>
      {/if}

      {#if plan.unresolved.length > 0}
        <p class="text-[var(--warning-ink)]">{$_("modals.import.unresolvedNote", count(plan.unresolved.length))}</p>
        {#if !plan.collision}
          <p class="text-[var(--text-secondary)]">{$_("modals.import.cancelStoresNothing")}</p>
        {/if}
      {/if}
      {#if plan.vanished > 0}
        <p class="text-[var(--warning-ink)]">{$_("modals.import.vanished", count(plan.vanished))}</p>
      {/if}
      {#if plan.collision}
        <p class="text-[var(--danger-ink)]">{$_("journal.csvIdCollision")}</p>
      {:else if idle}
        <p class="text-[var(--text-secondary)]">{$_("modals.import.nothing")}</p>
      {/if}

      <div class="flex justify-end gap-2">
        <Button variant="outline" testid="import-cancel" onClick={() => answer(null)}>
          {idle
            ? $_("modals.import.close")
            : $_("settings.confirmations.dialog.cancel")}
        </Button>
        <Button
          variant="accent"
          testid="import-confirm"
          disabled={idle || plan.collision}
          onClick={() => answer(choices)}
        >
          {plan.writes.length === 0 && plan.unresolved.length > 0
            ? $_(releases ? "modals.import.keepAndReleaseRows" : "modals.import.keepRows")
            : releases
            ? $_("modals.import.releaseRows")
            : $_("modals.import.confirm", count(plan.writes.length))}
        </Button>
      </div>
    </div>
  {/if}
</ModalFrame>
