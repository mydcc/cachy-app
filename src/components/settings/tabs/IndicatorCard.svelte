<!--
  Copyright (C) 2026 MYDCT

  This program is free software: you can redistribute it and/or modify
  it under the terms of the GNU Affero General Public License as
  published by the Free Software Foundation, either version 3 of the
  License, or (at your option) any later version.

  This program is distributed in the hope that it will be useful,
  but WITHOUT ANY WARRANTY; without even the implied warranty of
  MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
  GNU Affero General Public License for more details.

  You should have received a copy of the GNU Affero General Public License
  along with this program.  If not, see <https://www.gnu.org/licenses/>.
-->

<script lang="ts">
    import type { Snippet } from "svelte";

    import Toggle from "../../shared/Toggle.svelte";
    import IndicatorAlertAction from "./IndicatorAlertAction.svelte";

    /*
     * `alertKey` is the card's key on the indicator store, e.g. `rsi` or
     * `bollingerBands` (FEAT-0395). Passing it is what offers the "alert on
     * this indicator" action; whether the action actually appears is decided
     * by the settings-to-core mapping, not here.
     */
    let {
        title,
        enabled = $bindable(),
        alertKey = null,
        settingId = undefined,
        children,
    }: {
        title: string;
        enabled?: boolean;
        alertKey?: string | null;
        /** Anchor of the settings search (FEAT-0022). */
        settingId?: string;
        children: Snippet;
    } = $props();
</script>

<div class="indicator-card" data-setting-id={settingId}>
    <div class="card-header">
        <span class="title">{title}</span>
        {#if alertKey}
            <IndicatorAlertAction settingsKey={alertKey} />
        {/if}
        <Toggle bind:checked={enabled} />
    </div>
    <!-- ALWAYS show body now, as requested -->
    <div class="card-body" class:disabled={!enabled}>
        {@render children()}
    </div>
</div>

<style>
    .indicator-card {
        background-color: var(--bg-secondary);
        border: 1px solid var(--border-color);
        border-radius: var(--radius-lg);
        overflow: hidden;
        transition: border-color 0.2s, box-shadow 0.2s;
    }
    .indicator-card:hover {
        border-color: color-mix(in srgb, var(--border-color) 70%, var(--accent-ink));
        box-shadow: 0 2px 4px color-mix(in srgb, var(--shade) 5%, transparent); /* very subtle */
    }
    .card-header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        padding: 0.6rem 0.8rem; /* slightly tighter */
        background-color: var(--bg-tertiary);
        border-bottom: 1px solid var(--border-color);
    }
    .title {
        font-weight: var(--font-bold);
        font-size: var(--text-xs);
        text-transform: uppercase;
        color: var(--text-primary);
    }
    .card-body {
        padding: var(--space-4);
        transition: opacity 0.3s;
    }
    .card-body.disabled {
        opacity: 0.75; /* Disabled readability floor */
        pointer-events: none; /* Prevent interaction if desired, or remove to allow editing while disabled */
    }
</style>
