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
  BUG-0975 — the one behaviour of every question asked beside a row: the
  question takes focus, never its first button, so an Enter meant for the row
  cannot answer it unread; Escape answers "no" and goes no further, so it does
  not close the window underneath. The caller returns focus on cancel, because
  only it knows what still exists by then.
-->

<script lang="ts">
    import type { Snippet } from "svelte";

    let {
        oncancel,
        testid,
        role = "alert",
        tone = "warning",
        children,
    }: {
        oncancel: () => void;
        testid?: string;
        role?: "alert" | "presentation";
        /** `bare` leaves the look to the content. */
        tone?: "warning" | "bare";
        children: Snippet;
    } = $props();

    let element: HTMLElement | null = $state(null);

    // No listener is registered, so there is nothing to clean up.
    $effect(() => {
        element?.scrollIntoView?.({ block: "nearest" });
        element?.focus({ preventScroll: true });
    });

    function onkeydown(event: KeyboardEvent): void {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        oncancel();
    }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div
    class="row-confirm"
    class:warning={tone === "warning"}
    {role}
    tabindex="-1"
    bind:this={element}
    {onkeydown}
    data-testid={testid}
>
    {@render children()}
</div>

<style>
    /* In a table wider than its panel the question stays in view. */
    .row-confirm {
        position: sticky;
        inset-inline-start: var(--space-2);
        max-inline-size: calc(100cqi - 2 * var(--space-3));
        white-space: normal;
    }

    .warning {
        display: flex;
        align-items: center;
        gap: var(--space-2);
        flex-wrap: wrap;
        padding: var(--space-2);
        border: 1px solid var(--warning-ink);
        border-radius: var(--radius-sm);
        color: var(--warning-ink);
        font-size: 0.75rem;
    }
</style>
