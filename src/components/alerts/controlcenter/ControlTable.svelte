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

    /* FEAT-0982 — a tab stop only while there is something to scroll to. */
    let wrap: HTMLElement | null = $state(null);
    let scrollable = $state(false);

    $effect(() => {
        const node = wrap;
        if (!node) return;
        const measure = () => (scrollable = node.scrollWidth > node.clientWidth || node.scrollHeight > node.clientHeight);
        measure();
        if (typeof ResizeObserver === "undefined") return;
        const observer = new ResizeObserver(measure);
        observer.observe(node);
        if (node.firstElementChild) observer.observe(node.firstElementChild);
        return () => observer.disconnect();
    });
</script>

<!-- The overflow region must be keyboard-scrollable when the table is wider than the panel. -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div
    class="control-table-wrap"
    class:wide
    role="region"
    aria-label={label}
    tabindex={scrollable ? 0 : undefined}
    bind:this={wrap}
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
        outline: 2px solid var(--focus-ring-color);
        outline-offset: 2px;
    }

    .control-table-wrap :global(table) {
        inline-size: 100%;
        min-inline-size: 0;
        border-collapse: collapse;
        font-variant-numeric: tabular-nums;
    }

    .control-table-wrap.wide :global(table) {
        min-inline-size: 0;
    }

    .control-table-wrap :global(thead) {
        position: sticky;
        inset-block-start: 0;
        z-index: 2;
        background: var(--bg-primary);
    }

    .control-table-wrap :global(th),
    .control-table-wrap :global(td) {
        padding: var(--space-2) var(--space-3);
        border-block-end: 1px solid var(--border-color);
        text-align: start;
        vertical-align: middle;
        white-space: normal;
    }

    /*
     * FEAT-0990 — long text wraps instead of pushing the actions column off
     * the window; only short facts stay on one line. The rule sentence is the
     * exception in the other direction: in the wide layout it shows in full
     * (`.sentence`), the details row repeats it only in the narrow one.
     */
    .control-table-wrap :global(td.control-table-nowrap),
    .control-table-wrap :global(td.control-table-mono),
    .control-table-wrap :global(th.control-table-mono),
    .control-table-wrap :global(.status-badge),
    .control-table-wrap :global(.kind-chip),
    .control-table-wrap :global(.mode-badge) {
        white-space: nowrap;
    }

    .control-table-wrap :global(.control-table-condition.sentence) {
        white-space: normal;
        overflow: visible;
        max-inline-size: none;
        text-overflow: clip;
    }

    /* The actions stay reachable even where a table still overflows. */
    .control-table-wrap :global(td:has(> .control-table-actions)) {
        position: sticky;
        inset-inline-end: 0;
        z-index: 1;
        background: var(--bg-secondary);
    }

    .control-table-wrap :global(th) {
        color: var(--text-secondary);
        font-size: var(--text-2xs);
        font-weight: 650;
        letter-spacing: 0.06em;
        text-transform: uppercase;
    }

    .control-table-wrap :global(tbody th) {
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

    .control-table-wrap :global(tbody tr:last-child th),
    .control-table-wrap :global(tbody tr:last-child td) {
        border-block-end: 0;
    }

    .control-table-wrap :global(tbody tr:hover th),
    .control-table-wrap :global(tbody tr:hover td) {
        background: color-mix(in srgb, var(--bg-tertiary) 65%, transparent);
    }

    .control-table-wrap :global(.control-table-actions) {
        display: flex;
        align-items: center;
        justify-content: flex-end;
        gap: var(--space-1);
    }

    .control-table-wrap :global(.control-table-mono) {
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    }

    .control-table-wrap :global(.control-table-muted) {
        color: var(--text-secondary);
    }

    .control-table-wrap :global(.control-table-condition) {
        white-space: nowrap;
        max-inline-size: 11rem;
        overflow: hidden;
        text-overflow: ellipsis;
    }

    .control-table-wrap :global(.control-table-details) {
        white-space: normal;
        color: var(--text-secondary);
        font-size: var(--type-xs);
    }

    .control-table-wrap :global(.col-narrow) {
        display: none;
    }

    /* FEAT-0990 — in the wide layout everything the details row held stands
       in a column or under the name; the row itself is a narrow-layout aid. */
    .control-table-wrap :global(.alert-details-row) {
        display: none;
    }

    /*
     * A narrow list keeps name, symbol, mode, status, PnL and actions without
     * side-scrolling. What leaves the row is repeated under the name or in the
     * configuration block.
     */
    @container (max-width: 960px) {
        .control-table-wrap table,
        .control-table-wrap.wide table {
            min-inline-size: 0;
        }
        .control-table-wrap :global(.col-wide) {
            display: none;
        }
        .control-table-wrap :global(.col-narrow) {
            display: block;
        }
        .control-table-wrap :global(.alert-details-row) {
            display: table-row;
        }
        .control-table-wrap :global(.row-note) {
            display: none;
        }
        .control-table-wrap :global(th),
        .control-table-wrap :global(td) {
            padding-inline: var(--space-2);
            white-space: normal;
        }
        .control-table-wrap :global(.control-table-actions) {
            flex-wrap: wrap;
        }
    }

    @media (pointer: coarse) {
        .control-table-wrap :global(th),
        .control-table-wrap :global(td) {
            padding-block: var(--space-3);
        }
    }
</style>
