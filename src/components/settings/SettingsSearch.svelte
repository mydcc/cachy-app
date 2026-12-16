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

<!--
  Search field for the settings window (FEAT-0022).

  It searches the static settings index by translated label and the keyword
  lists maintained next to them — never the entered values — and hands the
  chosen id to the host, which navigates. The query lives in this component
  and is not persisted.
-->
<script lang="ts">
    import { tick } from "svelte";
    import { _ } from "../../locales/i18n";
    import type { TranslationKey } from "../../locales/schema";
    import {
        SETTINGS_INDEX,
        searchSettings,
        type SettingsIndexEntry,
    } from "../../lib/settings/settingsIndex";

    const MAX_RESULTS = 8;
    const LISTBOX_ID = "settings-search-results";

    interface Props {
        entries?: readonly SettingsIndexEntry[];
        onReveal: (id: string) => void;
    }

    let { entries = SETTINGS_INDEX, onReveal }: Props = $props();

    let query = $state("");
    let active = $state(0);

    // The English dictionary is always loaded (`fallbackLocale: "en"`). A key
    // that comes back untranslated is dropped: otherwise typing "settings"
    // would match the raw key text of every entry.
    // Index keys are plain strings; `TradingTab.settingsIndex.component.test.ts`
    // asserts that every one of them resolves in both languages.
    function translate(key: string, locale?: string): string {
        const text = $_(key as TranslationKey, locale ? { locale } : undefined);
        return text === key ? "" : text;
    }

    const hits = $derived(
        searchSettings(
            query,
            entries,
            (key) => translate(key),
            (key) => translate(key, "en"),
        ).slice(0, MAX_RESULTS),
    );
    const open = $derived(query.trim().length > 0);
    const activeHit = $derived(hits[Math.min(active, hits.length - 1)]);

    function optionId(index: number): string {
        return `settings-search-option-${index}`;
    }

    function reset(): void {
        query = "";
        active = 0;
    }

    function choose(id: string): void {
        reset();
        onReveal(id);
    }

    // `aria-activedescendant` does not scroll: with more results than the list
    // shows, the active option would move out of sight.
    async function revealActive(): Promise<void> {
        await tick();
        document
            .getElementById(optionId(Math.min(active, hits.length - 1)))
            ?.scrollIntoView({ block: "nearest" });
    }

    // Leaving the field (Tab, click elsewhere) closes the list; otherwise it
    // would keep covering the rail entries that receive focus next.
    function onFocusOut(event: FocusEvent): void {
        const next = event.relatedTarget as Node | null;
        if (next && (event.currentTarget as HTMLElement).contains(next)) return;
        // Switching to another window (Alt-Tab) also fires focusout, with no
        // new target in this document: keep the query then.
        if (!next && !document.hasFocus()) return;
        reset();
    }

    function onKeydown(event: KeyboardEvent): void {
        if (event.key === "Escape") {
            if (query) event.preventDefault();
            reset();
            return;
        }
        if (!hits.length) return;
        if (event.key === "ArrowDown") {
            event.preventDefault();
            active = (active + 1) % hits.length;
            void revealActive();
        } else if (event.key === "ArrowUp") {
            event.preventDefault();
            active = (active - 1 + hits.length) % hits.length;
            void revealActive();
        } else if (event.key === "Enter" && activeHit) {
            event.preventDefault();
            choose(activeHit.entry.id);
        }
    }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="relative p-2 md:pb-1" onfocusout={onFocusOut}>
    <input
        type="search"
        role="combobox"
        class="w-full rounded-lg border border-[var(--input-border-color)] bg-[var(--bg-primary)] px-3 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--focus-ring-color)] focus:outline-none"
        placeholder={$_("settings.search.placeholder")}
        aria-label={$_("settings.search.label")}
        aria-autocomplete="list"
        aria-expanded={open && hits.length > 0}
        aria-controls={open && hits.length > 0 ? LISTBOX_ID : undefined}
        aria-activedescendant={open && hits.length > 0
            ? optionId(Math.min(active, hits.length - 1))
            : undefined}
        autocomplete="off"
        spellcheck="false"
        bind:value={query}
        oninput={() => (active = 0)}
        onkeydown={onKeydown}
    />

    {#if open}
        <!-- Pressing the list must not move focus off the field, or the blur
             handler would close the list before the click lands. -->
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <div
            onmousedown={(event) => event.preventDefault()}
            class="absolute left-2 top-full z-20 mt-1 w-72 max-w-[calc(100vw-2rem)] overflow-hidden rounded-lg border border-[var(--border-color)] bg-[var(--bg-secondary)] shadow-lg"
        >
            {#if hits.length}
                <ul
                    id={LISTBOX_ID}
                    role="listbox"
                    aria-label={$_("settings.search.results")}
                    class="max-h-72 overflow-y-auto py-1"
                >
                    {#each hits as hit, index (hit.entry.id)}
                        <!-- svelte-ignore a11y_click_events_have_key_events -->
                        <li
                            id={optionId(index)}
                            role="option"
                            aria-selected={index === Math.min(active, hits.length - 1)}
                            data-result-id={hit.entry.id}
                            class="flex cursor-pointer flex-col px-3 py-2 text-sm {index ===
                            Math.min(active, hits.length - 1)
                                ? 'bg-[var(--bg-tertiary)] text-[var(--accent-ink)]'
                                : 'text-[var(--text-primary)] hover:bg-[var(--bg-tertiary)]'}"
                            onmousemove={() => (active = index)}
                            onclick={() => choose(hit.entry.id)}
                        >
                            <span class="font-medium">{hit.label}</span>
                            <span class="text-xs text-[var(--text-secondary)]"
                                >{$_(`settings.tabs.${hit.entry.tab}` as TranslationKey)}</span
                            >
                        </li>
                    {/each}
                </ul>
            {:else}
                <p
                    role="status"
                    class="px-3 py-3 text-sm text-[var(--text-secondary)]"
                >
                    {$_("settings.search.noResults", { values: { query: query.trim() } })}
                </p>
            {/if}
        </div>
    {/if}
</div>
