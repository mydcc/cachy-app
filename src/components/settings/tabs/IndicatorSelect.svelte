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

    interface Props {
        label: string;
        id: string;
        // Bound to many different string-literal-union fields across
        // IndicatorSettings.svelte (engine, mode, source, maType, anchor, ...);
        // a precise union here would have to be re-derived per call site.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        value: any;
        options: string[] | {value: string, label: string}[];
        /** Anchor of the settings search (FEAT-0022). */
        settingId?: string;
    }

    let { label, id, value = $bindable(), options, settingId }: Props = $props();
</script>

<div class="flex flex-col gap-1 flex-1" data-setting-id={settingId}>
    <label for={id} class="text-xs text-[var(--text-secondary)]">
        {label}
    </label>
    <select
        {id}
        bind:value
        class="input-field p-1 rounded text-xs bg-[var(--bg-secondary)] border border-[var(--input-border-color)] w-full outline-none focus:ring-1 focus:ring-[var(--focus-ring-color)] focus:border-[var(--focus-ring-color)] transition-shadow input-field-xs"
    >
        {#each options as opt}
            <option value={typeof opt === "string" ? opt : opt.value}>{typeof opt === "string" ? opt.toUpperCase() : opt.label}</option>
        {/each}
    </select>
</div>
