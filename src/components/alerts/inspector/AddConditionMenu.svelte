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
  FEAT-0843 — the one place a condition is added from.

  A searchable, sectioned popup: Price, the indicator groups, the pattern
  groups, market context. Picking an item adds a row already set to it, so
  "watch RSI" is one click and the row never shows a type the trader did not
  choose. The search field takes focus on open; typing narrows the list,
  Enter adds the first match, arrow keys walk the items, Escape closes.

  Rendered in place (an absolutely positioned panel under the button) rather
  than through the Popover API: the panel lives inside a window that already
  scrolls and stacks, and the menu has to stay next to the button that
  opened it when that window moves.
-->

<script lang="ts">
    import { _ } from "../../../locales/i18n";
    import {
        conditionMenuSections,
        filterConditionMenu,
        type ConditionMenuItem,
        type ConditionPick,
    } from "../../../lib/alerts/conditionMenu";
    import type { ComboLeafKind } from "../../../lib/alerts/comboConditionForm";
    import type { TranslationKey } from "../../../locales/schema";
    import { generateId } from "../../../utils/utils";

    let {
        kinds,
        label,
        onpick,
        disabled = false,
        disabledReason,
        testid = "add-condition",
        variant = "primary",
    }: {
        kinds: readonly ComboLeafKind[];
        /** The button's text, e.g. "Condition" or "Group". */
        label: string;
        onpick: (pick: ConditionPick) => void;
        disabled?: boolean;
        /** Why the button is off, as its title. */
        disabledReason?: string;
        testid?: string;
        variant?: "primary" | "quiet";
    } = $props();

    const menuId = `condition-menu-${generateId()}`;

    let open = $state(false);
    let query = $state("");
    let root: HTMLElement | null = $state(null);
    let search: HTMLInputElement | null = $state(null);

    const t = (key: string): string => $_(key as TranslationKey);

    let sections = $derived(conditionMenuSections(kinds));
    let visible = $derived(filterConditionMenu(sections, query, t));
    let firstItem = $derived<ConditionMenuItem | null>(visible[0]?.items[0] ?? null);

    function toggle(): void {
        if (disabled) return;
        open = !open;
        query = "";
    }

    function close(focusButton: boolean): void {
        open = false;
        query = "";
        if (focusButton) root?.querySelector<HTMLButtonElement>(".trigger")?.focus();
    }

    function choose(item: ConditionMenuItem): void {
        onpick(item.pick);
        close(true);
    }

    $effect(() => {
        if (open) search?.focus();
    });

    // A click anywhere outside closes the menu. Registered only while open,
    // and removed with it.
    $effect(() => {
        if (!open) return;
        const onPointer = (event: PointerEvent) => {
            if (root && !root.contains(event.target as Node)) close(false);
        };
        document.addEventListener("pointerdown", onPointer, true);
        return () => document.removeEventListener("pointerdown", onPointer, true);
    });

    function items(): HTMLButtonElement[] {
        return [...(root?.querySelectorAll<HTMLButtonElement>(".item") ?? [])];
    }

    function onkeydown(event: KeyboardEvent): void {
        if (event.key === "Escape") {
            // Closed, the key belongs to the window: Escape dismisses the composer.
            if (!open) return;
            event.preventDefault();
            event.stopPropagation();
            close(true);
            return;
        }
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        const list = items();
        if (list.length === 0) return;
        event.preventDefault();
        const at = list.indexOf(document.activeElement as HTMLButtonElement);
        const next =
            event.key === "ArrowDown"
                ? at < 0 ? 0 : Math.min(list.length - 1, at + 1)
                : at <= 0 ? -1 : at - 1;
        if (next < 0) search?.focus();
        else list[next].focus();
    }

    /** Tabbing out closes the menu; a pointer press outside is handled above. */
    function onfocusout(event: FocusEvent): void {
        const next = event.relatedTarget as Node | null;
        if (open && next && !root?.contains(next)) close(false);
    }

    function onSearchKeydown(event: KeyboardEvent): void {
        if (event.key === "Enter" && firstItem) {
            event.preventDefault();
            choose(firstItem);
        }
    }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="add-menu" bind:this={root} {onkeydown} {onfocusout}>
    <button
        type="button"
        class="trigger trigger--{variant}"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        {disabled}
        title={disabled ? disabledReason : undefined}
        data-testid={testid}
        onclick={toggle}
    >
        <span aria-hidden="true">+</span>
        {label}
    </button>

    {#if open}
        <div
            class="panel"
            id={menuId}
            role="dialog"
            aria-label={$_("dashboard.alerts.inspector.menu.title")}
            data-testid="{testid}-menu"
        >
            <input
                class="search"
                type="search"
                bind:this={search}
                bind:value={query}
                placeholder={$_("dashboard.alerts.inspector.menu.search")}
                aria-label={$_("dashboard.alerts.inspector.menu.search")}
                onkeydown={onSearchKeydown}
            />
            <div class="list">
                {#each visible as section (section.id)}
                    <div class="section" role="group" aria-label={t(section.titleKey)}>
                        <div class="section-title" aria-hidden="true">{t(section.titleKey)}</div>
                        {#each section.items as item (item.id)}
                            <button
                                type="button"
                                class="item"
                                data-item={item.id}
                                title={item.hintKey ? t(item.hintKey) : undefined}
                                onclick={() => choose(item)}
                            >
                                <span class="item-label">{t(item.labelKey)}</span>
                                {#if item.hintKey}
                                    <span class="item-hint">{t(item.hintKey)}</span>
                                {/if}
                            </button>
                        {/each}
                    </div>
                {:else}
                    <p class="none">{$_("dashboard.alerts.inspector.menu.noMatch")}</p>
                {/each}
            </div>
        </div>
    {/if}
</div>

<style>
    .add-menu {
        position: relative;
        display: inline-flex;
    }
    .trigger {
        display: inline-flex;
        align-items: center;
        gap: 0.3rem;
        padding: 0.2rem 0.6rem;
        border-radius: var(--radius-sm);
        font-size: var(--text-xs);
        font-weight: var(--font-semibold, 600);
        white-space: nowrap;
        cursor: pointer;
    }
    .trigger--primary {
        border: 1px solid var(--accent-ink);
        background: transparent;
        color: var(--accent-ink);
    }
    .trigger--quiet {
        border: 1px dashed var(--border-color);
        background: transparent;
        color: var(--text-secondary);
    }
    .trigger:hover:not(:disabled) {
        background: var(--bg-tertiary);
        color: var(--text-primary);
    }
    .trigger:focus-visible,
    .item:focus-visible,
    .search:focus-visible {
        outline: 2px solid var(--focus-ring-color);
        outline-offset: 1px;
    }
    .trigger:disabled {
        opacity: 0.75;
        cursor: not-allowed;
    }
    .panel {
        position: absolute;
        top: calc(100% + 4px);
        right: 0;
        z-index: 20;
        display: flex;
        flex-direction: column;
        width: min(20rem, 85vw);
        max-height: min(24rem, 60vh);
        border: 1px solid var(--border-color);
        border-radius: var(--radius-md);
        background: var(--bg-secondary);
        box-shadow: var(--shadow-popover);
    }
    .search {
        margin: var(--space-2);
        padding: 0.3rem var(--space-2);
        border: 1px solid var(--border-color);
        border-radius: var(--radius-sm);
        background: var(--bg-primary);
        color: var(--text-primary);
        font-size: var(--text-sm);
    }
    .list {
        overflow-y: auto;
        padding: 0 0 var(--space-2);
    }
    .section-title {
        position: sticky;
        top: 0;
        padding: 0.3rem var(--space-3) 0.15rem;
        background: var(--bg-secondary);
        color: var(--text-secondary);
        font-size: var(--text-2xs);
        font-weight: var(--font-bold);
        letter-spacing: 0.06em;
        text-transform: uppercase;
    }
    .item {
        display: grid;
        width: 100%;
        padding: var(--space-1) var(--space-3);
        border: none;
        background: transparent;
        color: var(--text-primary);
        text-align: left;
        cursor: pointer;
    }
    .item:hover,
    .item:focus-visible {
        background: var(--bg-tertiary);
    }
    .item-label {
        font-size: var(--text-sm);
    }
    .item-hint {
        overflow: hidden;
        color: var(--text-secondary);
        font-size: var(--text-xs);
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .none {
        margin: 0;
        padding: var(--space-2) var(--space-3);
        color: var(--text-secondary);
        font-size: var(--text-xs);
    }
</style>
