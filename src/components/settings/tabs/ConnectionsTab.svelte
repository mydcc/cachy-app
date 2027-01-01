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
    import Button from "../../shared/Button.svelte";
    import { _ } from "../../../locales/i18n";
    import { settingsState } from "../../../stores/settings.svelte";
    import Toggle from "../../shared/Toggle.svelte";
    import { uiState } from "../../../stores/ui.svelte";
    import { RSS_PRESETS } from "../../../config/rssPresets";
    import ApiQuotaStatus from "../ApiQuotaStatus.svelte";
    import AccountList from "../AccountList.svelte";
    import SettingsGrid from "../shared/SettingsGrid.svelte";
    import TabBar from "../TabBar.svelte";

    // Helper for masking inputs
    let showKeys: Record<string, boolean> = $state({});

    /**
     * BUG-0713 — one cap, read by the add handler, the counter and the
     * reached-limit hint. It used to be a literal `5` in the template, so the
     * button stopped responding with nothing on the surface naming the limit.
     */
    const MAX_CUSTOM_RSS_FEEDS = 5;

    function toggleKeyVisibility(id: string) {
        showKeys[id] = !showKeys[id];
    }

    // BUG-0052: self-service access token. POST /api/auth/token is
    // deliberately unguarded — this is how a client gets its first token —
    // so this is a plain fetch, not appFetch.
    let tokenStatus: "idle" | "loading" | "error" = $state("idle");

    async function createAccessToken() {
        tokenStatus = "loading";
        try {
            const res = await fetch("/api/auth/token", { method: "POST" });
            if (!res.ok) throw new Error("token request failed");
            const data = await res.json();
            settingsState.appAccessToken = data.token;
            tokenStatus = "idle";
        } catch {
            tokenStatus = "error";
        }
    }

    // RSS Feed Management
    function togglePreset(id: string) {
        if (!settingsState.rssPresets) settingsState.rssPresets = [];
        const current = settingsState.rssPresets;
        if (current.includes(id)) {
            settingsState.rssPresets = current.filter((p) => p !== id);
        } else {
            settingsState.rssPresets = [...current, id];
        }
        localStorage.removeItem("cachy_news_cache");
    }

    function addCustomFeed() {
        if (!settingsState.customRssFeeds) settingsState.customRssFeeds = [];
        if (settingsState.customRssFeeds.length < MAX_CUSTOM_RSS_FEEDS) {
            settingsState.customRssFeeds = [
                ...settingsState.customRssFeeds,
                "",
            ];
            localStorage.removeItem("cachy_news_cache");
        }
    }

    function removeCustomFeed(index: number) {
        if (!settingsState.customRssFeeds) return;
        const newFeeds = [...settingsState.customRssFeeds];
        newFeeds.splice(index, 1);
        settingsState.customRssFeeds = newFeeds;
        localStorage.removeItem("cachy_news_cache");
    }

    const activeSubTab = $derived(uiState.settingsConnectionsSubTab);

    // BUG-0713 — the counter and the hint read the same count as the guard.
    const customFeedCount = $derived(settingsState.customRssFeeds?.length ?? 0);
    const atCustomFeedLimit = $derived(
        customFeedCount >= MAX_CUSTOM_RSS_FEEDS,
    );
    const customFeedLimitHint = $derived(
        $_("settings.connections.feedLimitReached", {
            values: { max: MAX_CUSTOM_RSS_FEEDS },
        }),
    );

    const subTabs = [
        {
            id: "exchanges",
            label: $_("settings.tabs.connections"),
        },
        {
            id: "data",
            label: $_("settings.tabs.integrations"),
        },
        { id: "rss", label: $_("settings.connections.rss") },
    ];
</script>

<div
    class="connections-tab flex flex-col gap-3 sm:gap-4 md:gap-6"
    role="tabpanel"
    id="tab-connections"
>
    <TabBar
        tabs={subTabs}
        active={activeSubTab}
        onSelect={(id) => (uiState.settingsConnectionsSubTab = id)}
        variant="pills"
        ariaLabel={$_("settings.connections.subTabLabel")}
    />

    <div class="min-w-0">
        {#if settingsState.decryptionFailures > 0 || settingsState.deviceKeyLost}
            <div class="mb-6 flex items-start gap-3 text-sm text-[var(--text-primary)] bg-[var(--bg-secondary)] border border-[var(--warning-ink)] p-4 rounded-lg">
                <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="var(--warning-ink)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="shrink-0 mt-0.5"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>
                <div class="flex flex-col">
                    <strong class="text-[var(--text-primary)] mb-1">
                        {#if settingsState.deviceKeyLost}
                            {$_("settings.deviceKeyLostTitle")}
                        {:else}
                            {$_("settings.decryptionWarningTitle")} ({settingsState.decryptionFailures})
                        {/if}
                    </strong>
                    <span class="text-[var(--text-secondary)] text-xs">
                        {#if settingsState.deviceKeyLost}
                            {$_("settings.deviceKeyLostDesc")}
                        {:else}
                            {$_("settings.decryptionWarningMessage")}
                        {/if}
                    </span>
                </div>
            </div>
        {/if}
        {#if settingsState.encryptionFailures > 0}
            <div class="mb-6 flex items-start gap-3 text-sm text-[var(--text-primary)] bg-[var(--bg-secondary)] border border-[var(--warning-ink)] p-4 rounded-lg">
                <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="var(--warning-ink)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="shrink-0 mt-0.5"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>
                <div class="flex flex-col min-w-0 flex-1">
                    <strong class="text-[var(--text-primary)] mb-1">
                        {$_("settings.encryptionWarningTitle")} ({settingsState.encryptionFailures})
                    </strong>
                    <span class="text-[var(--text-secondary)] text-xs">
                        {$_("settings.encryptionWarningMessage", { values: { count: settingsState.encryptionFailures } })}
                    </span>
                </div>
            </div>
        {/if}

        <!-- Exchanges -->
        {#if activeSubTab === "exchanges"}
            <section class="settings-section animate-fade-in" data-setting-id="connections.exchanges.section">
                <h3 class="section-title mb-4">
                    {$_("settings.connections.exchanges")}
                </h3>

                <div class="api-card mb-6">
                    <div class="header">
                        <span class="font-bold text-sm">{$_("settings.connections.serverSecurity")}</span>
                        <span class="status-dot {settingsState.appAccessToken ? "connected" : ""}"></span>
                    </div>
                    <div class="body">
                        <div class="field-group" data-setting-id="connections.exchanges.appAccessToken">
                            <label for="app-access-token">{$_("settings.connections.appAccessToken")}</label>
                            <div class="input-wrapper relative">
                                <input
                                    id="app-access-token"
                                    type={showKeys["app_token"] ? "text" : "password"}
                                    bind:value={settingsState.appAccessToken}
                                    class="api-input pr-8"
                                    placeholder={$_("settings.connections.placeholders.appAccessToken")}
                                />
                                <!-- FEAT-0611 escape: inline field toggle inside an input. -->
                                <button
                                    class="toggle-btn absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-secondary)]"
                                    onclick={() => toggleKeyVisibility("app_token")}
                                    aria-label={$_("settings.connections.aria.toggleToken")}
                                >
                                    <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>
                                </button>
                            </div>
                            <Button
                                variant="outline"
                                size="sm"
                                extraClasses="mt-2"
                                onClick={createAccessToken}
                                disabled={tokenStatus === "loading"}
                            >
                                {$_("settings.connections.createToken")}
                            </Button>
                            {#if tokenStatus === "error"}
                                <p class="text-xs text-[var(--danger-ink)] mt-1">{$_("settings.connections.createTokenError")}</p>
                            {/if}
                        </div>
                    </div>
                </div>
                <AccountList />
            </section>
        {/if}

        <!-- Data Services -->
        {#if activeSubTab === "data"}
            <section class="settings-section animate-fade-in">
                <h3 class="section-title mb-4">
                    {$_("settings.connections.dataServices")}
                </h3>

                <div class="api-card mb-6">
                    <div class="header">
                        <span class="font-bold text-sm">{$_("settings.connections.serverSecurity")}</span>
                        <span class="status-dot {settingsState.appAccessToken ? "connected" : ""}"></span>
                    </div>
                    <div class="body">
                        <div class="field-group">
                            <label for="app-access-token-data">{$_("settings.connections.appAccessToken")}</label>
                            <div class="input-wrapper relative">
                                <input
                                    id="app-access-token-data"
                                    type={showKeys["app_token"] ? "text" : "password"}
                                    bind:value={settingsState.appAccessToken}
                                    class="api-input pr-8"
                                    placeholder={$_("settings.connections.placeholders.appAccessToken")}
                                />
                                <!-- FEAT-0611 escape: inline field toggle inside an input. -->
                                <button
                                    id="connections-token-visibility-data"
                                    class="toggle-btn absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-secondary)]"
                                    onclick={() => toggleKeyVisibility("app_token")}
                                    aria-label={$_("settings.connections.aria.toggleToken")}
                                >
                                    <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>
                                </button>
                            </div>
                            <Button
                                id="connections-token-create-data"
                                variant="outline"
                                size="sm"
                                extraClasses="mt-2"
                                onClick={createAccessToken}
                                disabled={tokenStatus === "loading"}
                            >
                                {$_("settings.connections.createToken")}
                            </Button>
                            {#if tokenStatus === "error"}
                                <p class="text-xs text-[var(--danger-ink)] mt-1">{$_("settings.connections.createTokenError")}</p>
                            {/if}
                        </div>
                    </div>
                </div>
                <SettingsGrid gap="gap-6">
                    <!-- CryptoPanic -->
                    <div class="api-card" data-setting-id="connections.data.cryptopanic">
                        <div class="header">
                            <span class="font-bold text-sm">{$_("settings.connections.providers.cryptopanic")}</span>
                        </div>
                        <div class="body">
                            <div class="field-group">
                                <label for="cp-key">{$_("settings.connections.apiKey")}</label>
                                <input
                                    id="cp-key"
                                    type="password"
                                    bind:value={settingsState.cryptoPanicApiKey}
                                    class="api-input"
                                />
                            </div>
                            <SettingsGrid gap="gap-2" extraClass="mt-3">
                                <div class="field-group">
                                    <label for="cp-filter"
                                        >{$_("settings.connections.filter")}</label
                                    >
                                    <select
                                        id="cp-filter"
                                        bind:value={
                                            settingsState.cryptoPanicFilter
                                        }
                                        class="api-input py-1 text-xs"
                                    >
                                        <option value="all"
                                            >{$_(
                                                "settings.connections.filterAll",
                                            )}</option
                                        >
                                        <option value="hot"
                                            >{$_(
                                                "settings.connections.filterHot",
                                            )}</option
                                        >
                                        <option value="bullish"
                                            >{$_(
                                                "settings.connections.filterBullish",
                                            )}</option
                                        >
                                        <option value="bearish"
                                            >{$_(
                                                "settings.connections.filterBearish",
                                            )}</option
                                        >
                                        <option value="important"
                                            >{$_(
                                                "settings.connections.filterImportant",
                                            )}</option
                                        >
                                    </select>
                                </div>
                                <div class="field-group">
                                    <label for="cp-plan"
                                        >{$_(
                                            "settings.connections.plan",
                                        )}</label
                                    >
                                    <select
                                        id="cp-plan"
                                        bind:value={
                                            settingsState.cryptoPanicPlan
                                        }
                                        class="api-input py-1 text-xs"
                                    >
                                        <option value="developer"
                                            >{$_(
                                                "settings.connections.planFree",
                                            )}</option
                                        >
                                        <option value="growth"
                                            >{$_(
                                                "settings.connections.planPro",
                                            )}</option
                                        >
                                    </select>
                                </div>
                            </SettingsGrid>
                        </div>
                    </div>

                    <!-- Other APIs -->
                    <div class="flex flex-col gap-4">
                        <div class="api-card compact" data-setting-id="connections.data.cmc">
                            <label for="cmc-key">{$_("settings.connections.labels.cmc")}</label>
                            <input
                                id="cmc-key"
                                type="password"
                                bind:value={settingsState.cmcApiKey}
                                class="api-input"
                            />
                        </div>
                        <div class="api-card compact" data-setting-id="connections.data.newsapi">
                            <label for="news-key">{$_("settings.connections.labels.newsapi")}</label>
                            <input
                                id="news-key"
                                type="password"
                                bind:value={settingsState.newsApiKey}
                                class="api-input"
                            />
                        </div>
                        <div class="api-card" data-setting-id="connections.data.imgbb">
                            <div class="header">
                                <span class="font-bold text-sm">{$_("settings.connections.labels.imgbb")}</span>
                                <span class="status-dot {settingsState.imgbbApiKey ? "connected" : ""}"></span>
                            </div>
                            <div class="body">
                                <p class="text-xs text-[var(--text-secondary)] mb-3">
                                    {$_("settings.connections.imgbbRequired")}
                                    <a
                                        href="https://api.imgbb.com/"
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        class="text-[var(--accent-ink)] hover:underline"
                                    >
                                        {$_("settings.connections.imgbbGetKey")}
                                    </a>
                                </p>
                                <div class="field-group">
                                    <label for="imgbb-key">{$_("settings.connections.apiKey")} <span class="text-[var(--danger-ink)]">*</span></label>
                                    <div class="input-wrapper relative">
                                        <input
                                            id="imgbb-key"
                                            type={showKeys["imgbb_k"] ? "text" : "password"}
                                            bind:value={settingsState.imgbbApiKey}
                                            class="api-input pr-8"
                                            required
                                            placeholder={$_("settings.connections.placeholders.imgbb")}
                                        />
                                        <!-- FEAT-0611 escape: inline field toggle inside an input. -->
                                        <button
                                            class="toggle-btn absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-secondary)]"
                                            onclick={() => toggleKeyVisibility("imgbb_k")}
                                            aria-label={$_("settings.connections.aria.toggleKey")}
                                        >
                                            <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>
                                        </button>
                                    </div>
                                </div>
                                <div class="field-group mt-3" data-setting-id="connections.data.imgbbExpiration">
                                    <label for="imgbb-expiration">{$_("settings.imgbbExpiration")}</label>
                                    <select
                                        id="imgbb-expiration"
                                        bind:value={settingsState.imgbbExpiration}
                                        class="api-input"
                                    >
                                        <option value={0}>{$_("settings.imgbbPermanent")}</option>
                                        <option value={600}>{$_("settings.imgbb10m")}</option>
                                        <option value={3600}>{$_("settings.imgbb1h")}</option>
                                        <option value={86400}>{$_("settings.imgbb1d")}</option>
                                        <option value={604800}>{$_("settings.imgbb1w")}</option>
                                        <option value={2592000}>{$_("settings.imgbb1m")}</option>
                                    </select>
                                    <p class="text-xs text-[var(--text-secondary)] mt-1">
                                        {$_("settings.connections.imgbbExpirationDesc")}
                                    </p>
                                </div>
                            </div>
                        </div>
                    </div>
                </SettingsGrid>

                <!-- API Quota Status -->
                <div class="mt-6" data-setting-id="connections.data.apiQuota">
                    <ApiQuotaStatus />
                </div>
            </section>
        {/if}

        <!-- RSS Feeds -->
        {#if activeSubTab === "rss"}
            <section class="settings-section animate-fade-in">
                <div data-setting-id="connections.rss.feeds">
                <h3 class="section-title mb-4">
                    {$_("settings.connections.rss")}
                </h3>

                <SettingsGrid gap="gap-4" extraClass="mb-6">
                    {#each RSS_PRESETS as preset}
                        <!-- svelte-ignore a11y_click_events_have_key_events -->
                        <div
                            role="button"
                            tabindex="0"
                            class="api-card compact flex-row items-center justify-between cursor-pointer transition-colors"
                            onclick={() => togglePreset(preset.id)}
                            class:border-[var(--accent-ink)]={settingsState.rssPresets?.includes(
                                preset.id,
                            )}
                            class:bg-[var(--bg-secondary)]={settingsState.rssPresets?.includes(
                                preset.id,
                            )}
                        >
                            <div class="flex flex-col">
                                <span
                                    class="font-bold text-sm"
                                    class:text-[var(--accent-ink)]={settingsState.rssPresets?.includes(
                                        preset.id,
                                    )}>{preset.name}</span
                                >
                                <span
                                    class="text-10px text-[var(--text-secondary)]"
                                    >{preset.url}</span
                                >
                            </div>
                            <div class="pointer-events-none">
                                <Toggle
                                    checked={settingsState.rssPresets?.includes(
                                        preset.id,
                                    ) ?? false}
                                />
                            </div>
                        </div>
                    {/each}
                </SettingsGrid>
                </div>

                <!-- Custom Feeds -->
                <div data-setting-id="connections.rss.customFeeds">
                <h4
                    class="text-xs font-bold text-[var(--text-secondary)] uppercase mb-2"
                >
                    {$_("settings.connections.customFeeds")}
                </h4>
                <div class="flex flex-col gap-2">
                    {#if settingsState.customRssFeeds}
                        {#each settingsState.customRssFeeds as _feed, i}
                            <div class="flex items-center gap-2">
                                <input
                                    type="url"
                                    bind:value={settingsState.customRssFeeds[i]}
                                    class="api-input min-w-0 flex-1"
                                    placeholder={$_("settings.connections.placeholders.url")}
                                />
                                <Button
                                    variant="ghost-danger"
                                    size="sm"
                                    extraClasses="shrink-0"
                                    ariaLabel={$_("settings.connections.aria.removeFeed")}
                                    onClick={() => removeCustomFeed(i)}
                                >
                                    <svg
                                        xmlns="http://www.w3.org/2000/svg"
                                        width="16"
                                        height="16"
                                        viewBox="0 0 24 24"
                                        fill="none"
                                        stroke="currentColor"
                                        stroke-width="2"
                                        stroke-linecap="round"
                                        stroke-linejoin="round"
                                        ><path d="M18 6 6 18" /><path
                                            d="m6 6 12 12"
                                        /></svg
                                    >
                                </Button>
                            </div>
                        {/each}
                    {/if}
                    <div class="flex flex-wrap items-center gap-2">
                        <Button
                            variant="outline"
                            size="sm"
                            extraClasses="w-max"
                            onClick={addCustomFeed}
                            ariaDisabled={atCustomFeedLimit}
                            ariaLabel={atCustomFeedLimit
                                ? `${$_("settings.connections.addFeed")} — ${customFeedLimitHint}`
                                : undefined}
                            title={atCustomFeedLimit
                                ? customFeedLimitHint
                                : undefined}
                        >
                            + {$_("settings.connections.addFeed")}
                        </Button>
                        <span class="text-xs text-[var(--text-secondary)]"
                            >{customFeedCount} / {MAX_CUSTOM_RSS_FEEDS}</span
                        >
                    </div>
                    {#if atCustomFeedLimit}
                        <p class="text-xs text-[var(--text-secondary)]">
                            {customFeedLimitHint}
                        </p>
                    {/if}
                </div>
                </div>
            </section>
        {/if}
    </div>
</div>

<style>
    .section-title {
        font-size: var(--text-sm);
        font-weight: var(--font-bold);
        text-transform: uppercase;
        letter-spacing: 0.05em;
        color: var(--text-secondary);
    }
    .api-card {
        background: var(--bg-tertiary);
        border: 1px solid var(--border-color);
        border-radius: var(--radius-lg);
        overflow: hidden;
    }
    .api-card.compact {
        padding: var(--space-3);
    }
    .header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        padding: var(--space-3);
        background: var(--bg-secondary);
        border-bottom: 1px solid var(--border-color);
    }
    .body {
        padding: var(--space-4);
    }
    .status-dot {
        width: var(--dot-size);
        height: var(--dot-size);
        border-radius: 50%;
        background: var(--text-secondary);
        opacity: 0.3;
    }
    .status-dot.connected {
        background: var(--success-color);
        opacity: 1;
        box-shadow: 0 0 8px var(--success-color);
    }
    .api-input {
        width: 100%;
        background: var(--bg-primary);
        border: 1px solid var(--border-color);
        padding: var(--space-2);
        border-radius: var(--radius-sm);
        font-size: var(--text-sm);
        color: var(--text-primary);
    }
    .api-input:focus {
        border-color: var(--focus-ring-color);
        outline: none;
    }
    label {
        font-size: var(--text-xs);
        font-weight: var(--font-semibold);
        color: var(--text-secondary);
        margin-bottom: var(--space-1);
        display: block;
    }
</style>
