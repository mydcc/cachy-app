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
  FEAT-0843 — a segmented control for a choice of a few values.

  Every option is on screen, so the current value and its alternatives read
  at a glance and a change is one click — a dropdown hides both behind a
  click to open and a click to close. Meant for short lists (a timeframe, an
  ALL/ANY, close vs intrabar); a long catalogue stays a select or a menu.

  A radio group by ARIA, with a roving tabindex: Tab enters the group on the
  checked option and arrow keys move the choice, which is what the role
  promises a keyboard user.
-->

<script lang="ts" generics="T extends string">
    import type { SegmentedOption } from "./inspectorTypes";

    let {
        options,
        value,
        onchange,
        label,
        disabled = false,
        invalid = false,
        describedby,
        testid,
    }: {
        options: readonly SegmentedOption<T>[];
        value: T;
        onchange: (next: T) => void;
        /** The group's accessible name. */
        label: string;
        disabled?: boolean;
        invalid?: boolean;
        describedby?: string;
        testid?: string;
    } = $props();

    let group: HTMLElement | null = $state(null);

    /** The checked option, or the first when the value is not offered. */
    let focusIndex = $derived(Math.max(0, options.findIndex((option) => option.value === value)));

    function pick(index: number, focus: boolean): void {
        const option = options[index];
        if (!option || disabled) return;
        if (option.value !== value) onchange(option.value);
        if (focus) {
            group?.querySelectorAll<HTMLButtonElement>("button")[index]?.focus();
        }
    }

    function onkeydown(event: KeyboardEvent, index: number): void {
        const keys: Record<string, number> = {
            ArrowRight: 1,
            ArrowDown: 1,
            ArrowLeft: -1,
            ArrowUp: -1,
        };
        if (event.key === "Home" || event.key === "End") {
            event.preventDefault();
            pick(event.key === "Home" ? 0 : options.length - 1, true);
            return;
        }
        const delta = keys[event.key];
        if (delta === undefined) return;
        event.preventDefault();
        pick((index + delta + options.length) % options.length, true);
    }
</script>

<div
    class="segmented"
    role="radiogroup"
    aria-label={label}
    aria-disabled={disabled || undefined}
    aria-invalid={invalid || undefined}
    aria-describedby={describedby}
    data-testid={testid}
    bind:this={group}
>
    {#each options as option, index (option.value)}
        <button
            type="button"
            role="radio"
            class="segment"
            aria-checked={option.value === value}
            tabindex={index === focusIndex ? 0 : -1}
            title={option.title}
            data-value={option.value}
            {disabled}
            onclick={() => pick(index, false)}
            onkeydown={(event) => onkeydown(event, index)}
        >
            {option.label}
        </button>
    {/each}
</div>

<style>
    .segmented {
        display: inline-flex;
        flex-wrap: nowrap;
        max-width: 100%;
        overflow-x: auto;
        scrollbar-width: none;
        padding: 2px;
        gap: 2px;
        border: 1px solid var(--border-color);
        border-radius: var(--radius-md);
        background: var(--bg-primary);
    }
    .segmented[aria-invalid="true"] {
        border-color: var(--danger-ink);
    }
    .segment {
        flex: 1 0 auto;
        min-width: 2rem;
        padding: 0.2rem 0.55rem;
        border: none;
        border-radius: var(--radius-sm);
        background: transparent;
        color: var(--text-secondary);
        font-size: var(--text-xs);
        font-weight: var(--font-semibold, 600);
        font-variant-numeric: tabular-nums;
        line-height: 1.4;
        white-space: nowrap;
        cursor: pointer;
    }
    .segment:hover:not(:disabled) {
        color: var(--text-primary);
        background: var(--bg-tertiary);
    }
    .segment[aria-checked="true"] {
        color: var(--text-primary);
        background: var(--bg-tertiary);
        box-shadow: inset 0 -2px 0 var(--accent-color);
    }
    .segment:focus-visible {
        outline: 2px solid var(--focus-ring-color);
        outline-offset: 1px;
    }
    .segment:disabled {
        cursor: not-allowed;
        opacity: 0.55;
    }
</style>
