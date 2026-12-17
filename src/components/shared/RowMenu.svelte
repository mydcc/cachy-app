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
  The "⋯" menu of a desk row. A native popover, so it is not clipped by the
  table's scroll container and Escape and an outside click close it (the desk
  leaves Escape to an open popover).
-->
<script lang="ts" module>
    export interface RowMenuItem {
        label: string;
        /** Gets the menu button: where focus returns once a question closes. */
        onselect: (trigger: HTMLButtonElement) => void;
        class?: string;
        testid?: string;
        id?: string;
        title?: string;
        disabled?: boolean;
        /** Working right now: refused, but still reachable and announced. */
        busy?: boolean;
        danger?: boolean;
    }
</script>

<script lang="ts">
    let { label, items }: { label: string; items: readonly RowMenuItem[] } = $props();

    const instanceId = $props.id();
    let trigger: HTMLButtonElement | undefined = $state();
    let menu: HTMLDivElement | undefined = $state();
    let open = $state(false);

    /* The top layer positions against the viewport, so place it by hand. */
    function place() {
        if (!menu || !trigger) return;
        const anchor = trigger.getBoundingClientRect();
        const below = anchor.bottom + menu.offsetHeight <= window.innerHeight;
        menu.style.top = `${Math.max(0, below ? anchor.bottom : anchor.top - menu.offsetHeight)}px`;
        menu.style.left = `${Math.max(
            0,
            Math.min(anchor.right - menu.offsetWidth, window.innerWidth - menu.offsetWidth),
        )}px`;
    }

    function onToggle(event: Event) {
        open = (event as ToggleEvent).newState === "open";
        if (open) place();
    }

    /* Rows move under a fixed menu: follow them, or it hovers over another row. */
    $effect(() => {
        if (!open) return;
        const follow = () => place();
        window.addEventListener("scroll", follow, true);
        window.addEventListener("resize", follow);
        return () => {
            window.removeEventListener("scroll", follow, true);
            window.removeEventListener("resize", follow);
        };
    });

    function choose(item: RowMenuItem) {
        if (item.busy) return;
        menu?.hidePopover?.();
        if (trigger) item.onselect(trigger);
    }
</script>

<button
    bind:this={trigger}
    type="button"
    class="row-menu-trigger"
    popovertarget="row-menu-{instanceId}"
    aria-label={label}
    aria-expanded={open}
    aria-controls="row-menu-{instanceId}"
    title={label}
>
    ⋯
</button>
<div bind:this={menu} id="row-menu-{instanceId}" class="row-menu" popover="auto" ontoggle={onToggle}>
    {#each items as item (item.label)}
        <button
            type="button"
            class={["row-menu-item", item.class, item.danger && "danger"]}
            data-testid={item.testid}
            id={item.id}
            title={item.title}
            disabled={item.disabled}
            aria-disabled={item.busy ? "true" : undefined}
            aria-busy={item.busy ? "true" : undefined}
            onclick={() => choose(item)}
        >
            {item.label}
        </button>
    {/each}
</div>

<style>
    .row-menu-trigger {
        min-inline-size: 2rem;
        min-block-size: 1.75rem;
        background: none;
        border: 1px solid var(--border-color);
        border-radius: var(--radius-sm);
        color: var(--text-secondary);
        cursor: pointer;
    }
    .row-menu {
        position: fixed;
        inset: auto;
        margin: 0;
        min-inline-size: 10rem;
        padding: var(--space-1);
        background: var(--bg-secondary);
        border: 1px solid var(--border-color);
        border-radius: var(--radius-sm);
    }
    .row-menu:popover-open {
        display: flex;
        flex-direction: column;
    }
    .row-menu-item {
        padding: var(--space-2) var(--space-3);
        background: none;
        border: none;
        color: var(--text-primary);
        font-size: 0.78rem;
        text-align: start;
        cursor: pointer;
    }
    .row-menu-item:hover:not(:disabled, [aria-disabled="true"]) {
        background: var(--bg-tertiary);
    }
    .row-menu-item:disabled,
    .row-menu-item[aria-disabled="true"] {
        color: var(--text-secondary);
        cursor: default;
    }
    .row-menu-item.danger {
        color: var(--danger-ink);
    }
</style>
