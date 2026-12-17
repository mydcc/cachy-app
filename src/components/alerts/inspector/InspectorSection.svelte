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
  FEAT-0843 — one layer of a rule in the inspector (FEAT-0842).

  A rule is read in layers — what it watches, how it reports, what it
  trades — and each layer is one of these: a numbered header that names the
  layer, says which rules it acts on (the scope chip) and what it is set to
  right now (the summary), and the controls below it.

  `<details>` rather than a hand-rolled disclosure: the open state, the
  keyboard toggle and the expanded state a screen reader announces come with
  the element. A collapsed section keeps its controls mounted, so nothing a
  trader typed is lost by folding it away.
-->

<script lang="ts">
    import type { Snippet } from "svelte";
    import { _ } from "../../../locales/i18n";
    import type { SectionScope } from "./inspectorTypes";

    let {
        step,
        title,
        scope,
        summary = "",
        open = $bindable(true),
        muted = false,
        testid,
        children,
    }: {
        /** The layer's number, ① ② ③ in the concept. */
        step: number;
        title: string;
        scope: SectionScope;
        /** The layer's current setting in one line, readable while folded. */
        summary?: string;
        open?: boolean;
        /** A layer this rule does not use (Trade on an alarm). */
        muted?: boolean;
        testid?: string;
        children: Snippet;
    } = $props();
</script>

<details class="section" class:muted bind:open data-testid={testid} data-scope={scope}>
    <summary class="head">
        <span class="step" aria-hidden="true">{step}</span>
        <span class="title" role="heading" aria-level="3">{title}</span>
        <span class="scope scope--{scope}" data-testid="section-scope">
            {scope === "bot"
                ? $_("dashboard.alerts.inspector.scope.bot")
                : $_("dashboard.alerts.inspector.scope.shared")}
        </span>
        {#if summary}
            <span class="summary" data-testid="section-summary">{summary}</span>
        {/if}
        <span class="chevron" aria-hidden="true"></span>
    </summary>
    <div class="body">
        {@render children()}
    </div>
</details>

<style>
    .section {
        border-top: 1px solid var(--border-color);
    }
    .head {
        display: grid;
        grid-template-columns: auto auto auto minmax(0, 1fr) auto;
        align-items: center;
        gap: var(--space-2);
        padding: var(--space-2) var(--space-1);
        cursor: pointer;
        list-style: none;
        user-select: none;
    }
    .head::-webkit-details-marker {
        display: none;
    }
    .head:hover .title {
        color: var(--accent-ink);
    }
    .head:focus-visible {
        outline: 2px solid var(--focus-ring-color);
        outline-offset: -2px;
        border-radius: var(--radius-sm);
    }
    .step {
        display: inline-grid;
        place-items: center;
        width: 1.15rem;
        height: 1.15rem;
        border-radius: var(--radius-full);
        background: var(--bg-tertiary);
        color: var(--text-primary);
        font-size: var(--text-2xs);
        font-weight: var(--font-bold);
    }
    .title {
        color: var(--text-primary);
        font-size: var(--text-xs);
        font-weight: var(--font-bold);
        letter-spacing: 0.06em;
        text-transform: uppercase;
    }
    .scope {
        padding: 0 0.4rem;
        border: 1px solid var(--border-color);
        border-radius: var(--radius-full);
        color: var(--text-secondary);
        font-size: var(--text-2xs);
        line-height: 1.5;
        white-space: nowrap;
    }
    .scope--bot {
        border-color: var(--warning-ink);
        color: var(--warning-ink);
    }
    .summary {
        min-width: 0;
        overflow: hidden;
        color: var(--text-secondary);
        font-size: var(--text-xs);
        text-align: right;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .chevron {
        grid-column: 5;
        width: 0.45rem;
        height: 0.45rem;
        border-right: 1.5px solid var(--text-secondary);
        border-bottom: 1.5px solid var(--text-secondary);
        transform: rotate(-45deg);
        transition: transform 120ms ease;
    }
    .section[open] .chevron {
        transform: rotate(45deg);
    }
    .body {
        display: flex;
        flex-direction: column;
        gap: var(--space-3);
        padding: 0 var(--space-1) var(--space-3);
    }
    .muted .title,
    .muted .step {
        color: var(--text-secondary);
    }
    @media (prefers-reduced-motion: reduce) {
        .chevron {
            transition: none;
        }
    }
</style>
