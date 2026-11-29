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
    import type { Snippet } from "svelte";

    let {
        label,
        wide = false,
        children,
    }: {
        label: string;
        wide?: boolean;
        children: Snippet;
    } = $props();
</script>

<!-- The overflow region must be keyboard-scrollable when the table is wider than the panel. -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div
    class="control-table-wrap"
    class:wide
    role="region"
    aria-label={label}
    tabindex="0"
>
    <table>
        {@render children()}
    </table>
</div>

<style>
    .control-table-wrap {
        max-inline-size: 100%;
        overflow: auto;
        border: 1px solid var(--border-color);
        border-radius: var(--radius-sm);
        background: var(--bg-secondary);
        container-type: inline-size;
    }

    .control-table-wrap:focus-visible {
        outline: 2px solid var(--accent-color);
        outline-offset: 2px;
    }

    :global(table) {
        inline-size: 100%;
        min-inline-size: 680px;
        border-collapse: collapse;
        font-variant-numeric: tabular-nums;
    }

    .wide :global(table) {
        min-inline-size: 1080px;
    }

    :global(thead) {
        position: sticky;
        inset-block-start: 0;
        z-index: 2;
        background: var(--bg-primary);
    }

    :global(th),
    :global(td) {
        padding: var(--space-2) var(--space-3);
        border-block-end: 1px solid var(--border-color);
        text-align: start;
        vertical-align: middle;
        white-space: nowrap;
    }

    :global(th) {
        color: var(--text-secondary);
        font-size: 0.68rem;
        font-weight: 650;
        letter-spacing: 0.06em;
        text-transform: uppercase;
    }

    :global(tbody th) {
        position: sticky;
        inset-inline-start: 0;
        z-index: 1;
        background: var(--bg-secondary);
        color: var(--text-primary);
        font-size: 0.78rem;
        font-weight: 600;
        letter-spacing: normal;
        text-transform: none;
    }

    :global(tbody tr:last-child th),
    :global(tbody tr:last-child td) {
        border-block-end: 0;
    }

    :global(tbody tr:hover th),
    :global(tbody tr:hover td) {
        background: color-mix(in srgb, var(--bg-tertiary) 65%, transparent);
    }

    :global(.control-table-actions) {
        display: flex;
        align-items: center;
        justify-content: flex-end;
        gap: var(--space-1);
    }

    :global(.control-table-mono) {
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    }

    :global(.control-table-muted) {
        color: var(--text-secondary);
    }

    :global(.control-table-condition) {
        max-inline-size: 320px;
        overflow: hidden;
        text-overflow: ellipsis;
    }

    :global(.control-table-details) {
        white-space: normal;
        color: var(--text-secondary);
        font-size: 0.75rem;
    }

    @media (pointer: coarse) {
        :global(th),
        :global(td) {
            padding-block: var(--space-3);
        }
    }
</style>
