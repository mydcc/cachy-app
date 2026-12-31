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
    import { uiState } from "../../stores/ui.svelte";
    import type { Component } from "svelte";
    import SettingsTabBar from "./SettingsTabBar.svelte";
    import SettingsSearch from "./SettingsSearch.svelte";
    import { logger } from "../../services/logger";
    import { revealSetting } from "../../lib/settings/revealSetting";
    import { selectSettingsEntry } from "../../lib/settings/settingsNavigation";
    import {
        getSettingsTabEntries,
        getSettingsTabId,
        resolveSettingsTabId,
    } from "../../lib/navigation/settings-tabs";

    // New Tab Components
    import TradingTab from "./tabs/TradingTab.svelte";
    import ChartTab from "./tabs/ChartTab.svelte";
    import VisualsTab from "./tabs/VisualsTab.svelte";
    import AiTab from "./tabs/AiTab.svelte";
    import ConnectionsTab from "./tabs/ConnectionsTab.svelte";
    import SystemTab from "./tabs/SystemTab.svelte";
    import CloudTab from "./tabs/CloudTab.svelte";

    /**
     * The rail's destinations (ids, labels, icons) come from the registry
     * through `SettingsTabBar`. This map owns only the tab bodies: the
     * registry models destinations, not what a destination renders.
     *
     * `tabs` is built from the registry ids, so a tab without a body fails at
     * init instead of rendering an empty panel, and the ids/order cannot drift
     * from the rail.
     */
    const SETTINGS_TAB_CONTENT: Record<string, Component> = {
        trading: TradingTab,
        chart: ChartTab,
        visuals: VisualsTab,
        ai: AiTab,
        connections: ConnectionsTab,
        system: SystemTab,
        cloud: CloudTab,
    };

    const tabs = getSettingsTabEntries().map((entry) => {
        const id = getSettingsTabId(entry);
        const component = SETTINGS_TAB_CONTENT[id];
        if (!component) throw new Error(`No settings content for ${id}`);
        return { id, component };
    });

    // Tab State: a remembered id can name a tab that no longer exists, so the
    // resolution falls back to the first one instead of rendering nothing.
    const tabIds = $derived(tabs.map((tab) => tab.id));
    const activeTab = $derived(resolveSettingsTabId(uiState.settingsTab, tabIds));

    // An id no tab answers to is a wiring mistake, not a normal state: say so
    // instead of showing Trading as if it had been asked for. Forced, because
    // the `ui` log category is off by default and a warning nobody can turn on
    // is the same silence this exists to remove.
    $effect(() => {
        if (!tabIds.includes(uiState.settingsTab)) {
            logger.warn(
                "ui",
                "no such settings tab; showing the first one",
                { requested: uiState.settingsTab, activeTab, registered: tabIds },
                true,
            );
        }
    });

    // A search result that cannot be shown is reported (forced: the `ui`
    // category is off by default) instead of silently going nowhere.
    function onReveal(id: string): void {
        void revealSetting(id, {
            select: (entry) => selectSettingsEntry(uiState, entry),
            warn: (message, detail) => logger.warn("ui", message, detail, true),
        });
    }
</script>

<div
    class="flex flex-col md:flex-row flex-1 w-full h-full overflow-hidden bg-[var(--bg-primary)]"
    data-testid="settings-content"
>
    <!-- Sidebar: search above the tab rail. The result list is an overlay, so
         typing never moves the rail. -->
    <div class="relative flex shrink-0 flex-col bg-[var(--bg-secondary)] md:min-h-0 md:w-52">
        <SettingsSearch {onReveal} />
        <SettingsTabBar
            active={activeTab}
            onSelect={(id) => (uiState.settingsTab = id)}
        />
    </div>

    <!-- Tab Content Area -->
    <!-- Container queries below measure THIS width (the settings window),
         not the viewport: @container makes the content a query container. -->
    <div class="@container flex-1 overflow-y-auto p-[var(--density-section-padding)] md:p-[var(--density-section-padding-md)] custom-scrollbar">
        {#each tabs as tab (tab.id)}
            {#if tab.id === activeTab}
                {@const ActiveTab = tab.component}
                <ActiveTab />
            {/if}
        {/each}
    </div>
</div>

<style>
    .custom-scrollbar::-webkit-scrollbar {
        width: var(--scrollbar-size-thin);
    }
    .custom-scrollbar::-webkit-scrollbar-thumb {
        background: var(--border-color);
        border-radius: 10px;
    }

    /* The setting a search result just opened (see `revealSetting`). The
       marker sits on the setting's own block; focus is there too, so the ring
       is not suppressed. */
    :global([data-setting-highlight]) {
        outline: 2px solid var(--accent-ink);
        outline-offset: 4px;
        border-radius: var(--radius-lg);
        animation: setting-highlight-pulse 0.9s ease-out 2;
    }
    @keyframes setting-highlight-pulse {
        50% {
            outline-color: transparent;
        }
    }
    @media (prefers-reduced-motion: reduce) {
        :global([data-setting-highlight]) {
            animation: none;
        }
    }
</style>
