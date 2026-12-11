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
  Calculation Settings Panel
  Allows users to configure performance profiles and granular calculation settings
-->

<script lang="ts">
    import { settingsState } from "../../stores/settings.svelte";
    import { ANALYSIS_TIMEFRAMES } from "../../lib/constants";
    import { _ } from "../../locales/i18n";
    import type { TranslationKey } from "../../locales/schema";

    type PresetType = "light" | "balanced" | "pro";

    let selectedPreset = $state<PresetType | null>(null);

    const presets: Record<
        PresetType,
        {
            description: string;
            marketAnalysisInterval: number;
            pauseAnalysisOnBlur: boolean;
            analyzeAllFavorites: boolean;
            marketCacheSize: number;
            enableNewsAnalysis: boolean;
            analysisTimeframes: string[];
        }
    > = {
        light: {
            description: "calculationDashboard.profileLightDesc",
            marketAnalysisInterval: 300, // 5 minutes
            pauseAnalysisOnBlur: true,
            analyzeAllFavorites: false,
            marketCacheSize: 10,
            enableNewsAnalysis: false,
            analysisTimeframes: ["1h", "4h"],
        },
        balanced: {
            description: "calculationDashboard.profileBalancedDesc",
            marketAnalysisInterval: 60, // 1 minute
            pauseAnalysisOnBlur: true,
            analyzeAllFavorites: false,
            marketCacheSize: 20,
            enableNewsAnalysis: true,
            analysisTimeframes: ["15m", "1h", "4h"],
        },
        pro: {
            description: "calculationDashboard.profileProDesc",
            marketAnalysisInterval: 10, // 10 seconds
            pauseAnalysisOnBlur: false,
            analyzeAllFavorites: true,
            marketCacheSize: 50,
            enableNewsAnalysis: true,
            analysisTimeframes: ["5m", "15m", "1h", "4h"],
        },
    };

    const presetEntries = Object.entries(presets);
    // Static timeframe options, hoisted out of the template loop. The same list
    // the lesson chart's own selector reads (FEAT-0681): one source, so a
    // timeframe this setting can hold is never one a lesson refuses.
    const availableTimeframes = ANALYSIS_TIMEFRAMES;

    /**
     * BUG-0718 — the one-left rule is about what the grid shows. A stored
     * timeframe outside `availableTimeframes` (a legacy or hand-edited value
     * the store accepts unvalidated) leaves no selected control, and a hint
     * then explains nothing. Reading the rendered selection keeps the hint
     * attached to a button, and keeps the one visible selection removable when
     * a hidden value makes the array longer than what is on screen.
     */
    const visibleSelectedTimeframes = $derived(
        availableTimeframes.filter((tf) =>
            settingsState.analysisTimeframes.includes(tf),
        ),
    );
    const showsMinimumHint = $derived(
        settingsState.analysisTimeframes.length === 1 &&
            visibleSelectedTimeframes.length === 1,
    );
    const minimumHintId = $props.id();

    function applyPreset(preset: PresetType) {
        selectedPreset = preset;
        const config = presets[preset];

        settingsState.marketAnalysisInterval = config.marketAnalysisInterval;
        settingsState.pauseAnalysisOnBlur = config.pauseAnalysisOnBlur;
        settingsState.analyzeAllFavorites = config.analyzeAllFavorites;
        settingsState.marketCacheSize = config.marketCacheSize;
        settingsState.enableNewsAnalysis = config.enableNewsAnalysis;
        settingsState.analysisTimeframes = config.analysisTimeframes;
    }

    function formatIntervalLabel(seconds: number): string {
        if (seconds < 60) return `${seconds}s`;
        if (seconds < 3600) return `${Math.round(seconds / 60)}m`;
        return `${Math.round(seconds / 3600)}h`;
    }

    // Detect current preset based on settings
    $effect(() => {
        const current = settingsState.marketAnalysisInterval;
        const analyzeAll = settingsState.analyzeAllFavorites;
        const cacheSize = settingsState.marketCacheSize;

        if (current === 300 && !analyzeAll && cacheSize === 10) {
            selectedPreset = "light";
        } else if (current === 60 && !analyzeAll && cacheSize === 20) {
            selectedPreset = "balanced";
        } else if (current === 10 && analyzeAll && cacheSize === 50) {
            selectedPreset = "pro";
        } else {
            selectedPreset = null;
        }
    });
</script>

<div class="calculation-settings">
    <!-- Presets Section -->
    <section class="presets-section">
        <h3>{$_("settings.calculation.profiles")}</h3>
        <p class="description">
            {$_("settings.calculation.profilesDesc")}
        </p>

        <div class="preset-buttons">
            {#each presetEntries as [key, preset] (key)}
                <!-- FEAT-0611 escape: preset card with title + multi-line spec, not a button shape; the primitive has no card variant -->
                <button
                    class="preset-btn {selectedPreset === key ? 'active' : ''}"
                    onclick={() => applyPreset(key as PresetType)}
                    title={$_(preset.description as TranslationKey)}
                >
                    <div class="preset-label">{$_(`calculationDashboard.profile${key.charAt(0).toUpperCase() + key.slice(1)}` as TranslationKey)}</div>
                    <div class="preset-desc">{$_(preset.description as TranslationKey)}</div>
                    <div class="preset-specs">
                        {$_("settings.calculation.intervalLabel")} {formatIntervalLabel(
                            preset.marketAnalysisInterval,
                        )} • {$_("settings.calculation.cacheShort")} {preset.marketCacheSize} •
                        {preset.analysisTimeframes.join(", ")}
                    </div>
                </button>
            {/each}
        </div>
    </section>

    <!-- Divider -->
    <hr class="divider" />

    <!-- Advanced Settings -->
    <section class="advanced-settings">
        <h3>{$_("settings.calculation.advanced")}</h3>

        <!-- Market Analysis Interval -->
        <div class="setting-group">
            <label for="marketAnalysisInterval">
                <span class="label-text">{$_("settings.calculation.analysisInterval")}</span>
                <span class="current-value"
                    >{formatIntervalLabel(
                        settingsState.marketAnalysisInterval,
                    )}</span
                >
            </label>
            <div class="slider-container">
                <input
                    id="marketAnalysisInterval"
                    type="range"
                    min="10"
                    max="600"
                    step="10"
                    bind:value={settingsState.marketAnalysisInterval}
                    class="slider"
                />
                <div class="slider-labels">
                    <span>{$_("settings.calculation.intervalAggressive")}</span>
                    <span>{$_("settings.calculation.intervalBalanced")}</span>
                    <span>{$_("settings.calculation.intervalConservative")}</span>
                </div>
            </div>
            <p class="help-text">
                {$_("settings.calculation.intervalHelp")}
            </p>
        </div>

        <!-- Analyze All Favorites -->
        <div class="setting-group">
            <label class="checkbox-label">
                <input
                    type="checkbox"
                    bind:checked={settingsState.analyzeAllFavorites}
                    class="checkbox"
                />
                <span class="label-text">{$_("settings.calculation.analyzeFavorites")}</span>
                <span
                    class="badge {settingsState.analyzeAllFavorites
                        ? 'active'
                        : ''}"
                >
                    {settingsState.analyzeAllFavorites
                        ? $_("settings.calculation.analyzeFavoritesBadgeAll")
                        : $_("settings.calculation.analyzeFavoritesBadgeTop")}
                </span>
            </label>
            <p class="help-text">
                {$_("settings.calculation.favoritesHelp")}
                {#if settingsState.analyzeAllFavorites}
                    <span class="warning">{$_("settings.calculation.cpuImpact")}</span>
                {/if}
            </p>
        </div>

        <!-- Pause on Blur -->
        <div class="setting-group">
            <label class="checkbox-label">
                <input
                    type="checkbox"
                    bind:checked={settingsState.pauseAnalysisOnBlur}
                    class="checkbox"
                />
                <span class="label-text">{$_("settings.calculation.pauseOnBlur")}</span>
                <span class="badge active">{$_("settings.calculation.smartThrottle")}</span>
            </label>
            <p class="help-text">
                {$_("settings.calculation.pauseHelp")}
            </p>
        </div>

        <!-- Market Cache Size -->
        <div class="setting-group">
            <label for="marketCacheSize">
                <span class="label-text">{$_("settings.calculation.cacheSize")}</span>
                <span class="current-value"
                    >{$_("settings.calculation.symbolsCount", { values: { count: settingsState.marketCacheSize } })}</span
                >
            </label>
            <div class="slider-container">
                <input
                    id="marketCacheSize"
                    type="range"
                    min="5"
                    max="100"
                    step="5"
                    bind:value={settingsState.marketCacheSize}
                    class="slider"
                />
                <div class="slider-labels">
                    <span>5</span>
                    <span>20</span>
                    <span>100</span>
                </div>
            </div>
            <p class="help-text">
                {$_("settings.calculation.cacheHelp")}
            </p>
        </div>

        <!-- Timeframes Selection -->
        <div class="setting-group">
            <div class="label-row">
                <span class="label-text">{$_("settings.calculation.timeframes")}</span>
                <span class="current-value"
                    >{$_("settings.calculation.timeframesSelected", { values: { count: settingsState.analysisTimeframes.length } })}</span
                >
            </div>
            <div class="timeframe-grid">
                {#each availableTimeframes as tf (tf)}
                    {@const isSelected =
                        settingsState.analysisTimeframes.includes(tf)}
                    {@const isLastSelected = isSelected && showsMinimumHint}
                    <!-- FEAT-0611 escape: segmented timeframe toggle with a selected state and a last-one guard; FEAT-0607 owns the segmented pattern -->
                    <button
                        class="timeframe-btn {isSelected ? 'selected' : ''}"
                        aria-disabled={isLastSelected ? "true" : undefined}
                        aria-describedby={isLastSelected
                            ? minimumHintId
                            : undefined}
                        onclick={() => {
                            if (isSelected) {
                                // Don't allow removing last timeframe
                                if (
                                    settingsState.analysisTimeframes.length > 1
                                ) {
                                    settingsState.analysisTimeframes =
                                        settingsState.analysisTimeframes.filter(
                                            (t) => t !== tf,
                                        );
                                }
                            } else {
                                settingsState.analysisTimeframes = [
                                    ...settingsState.analysisTimeframes,
                                    tf,
                                ];
                            }
                        }}
                    >
                        {tf}
                    </button>
                {/each}
            </div>
            {#if showsMinimumHint}
                <!-- BUG-0718 — with one timeframe left, clicking it refuses in
                     the handler. The reason belongs on the surface, and the
                     button keeps its tab stop so it can be read together with
                     this paragraph. -->
                <p class="help-text" id={minimumHintId}>
                    {$_("settings.calculation.lastTimeframeHint")}
                </p>
            {/if}
            <p class="help-text">
                {$_("settings.calculation.timeframesHelpExtended")}
                <strong>{$_("settings.calculation.recommendation")}</strong>
                {$_("settings.calculation.timeframeReco")}
                {#if settingsState.analysisTimeframes.length >= 4}
                    <span class="warning"
                        >⚠️ {$_("settings.calculation.timeframesWarning", { values: { count: settingsState.analysisTimeframes.length } })}</span
                    >
                {/if}
            </p>
        </div>

        <!-- Enable News Analysis -->
        <div class="setting-group">
            <label class="checkbox-label">
                <input
                    type="checkbox"
                    bind:checked={settingsState.enableNewsAnalysis}
                    class="checkbox"
                />
                <span class="label-text">{$_("settings.calculation.enableNews")}</span>
                <span
                    class="badge {settingsState.enableNewsAnalysis
                        ? 'active'
                        : ''}"
                >
                    {settingsState.enableNewsAnalysis ? $_("settings.calculation.on") : $_("settings.calculation.off")}
                </span>
            </label>
            <p class="help-text">
                {$_("settings.calculation.newsHelp")}
            </p>
        </div>
    </section>

    <!-- Debug Info -->
    <section class="debug-info">
        <h3>{$_("settings.calculation.currentConfig")}</h3>
        <div class="info-grid">
            <div class="info-item">
                <span class="label">{$_("settings.calculation.profileLabel")}</span>
                <span class="value"
                    >{selectedPreset
                        ? $_(`calculationDashboard.profile${selectedPreset.charAt(0).toUpperCase() + selectedPreset.slice(1)}` as TranslationKey)
                        : $_("calculationDashboard.profileCustom")}</span
                >
            </div>
            <div class="info-item">
                <span class="label">{$_("settings.calculation.intervalLabel")}</span>
                <span class="value"
                    >{formatIntervalLabel(
                        settingsState.marketAnalysisInterval,
                    )}</span
                >
            </div>
            <div class="info-item">
                <span class="label">{$_("settings.calculation.symbolsLabel")}</span>
                <span class="value"
                    >{settingsState.analyzeAllFavorites ? $_("calculationDashboard.allFavorites") : $_("calculationDashboard.top4")}</span
                >
            </div>
            <div class="info-item">
                <span class="label">{$_("settings.calculation.cacheLabel")}</span>
                <span class="value"
                    >{$_("settings.calculation.symbolsCount", { values: { count: settingsState.marketCacheSize } })}</span
                >
            </div>
            <div class="info-item">
                <span class="label">{$_("settings.calculation.newsLabel")}</span>
                <span class="value"
                    >{settingsState.enableNewsAnalysis
                        ? $_("settings.calculation.enabled")
                        : $_("settings.calculation.disabled")}</span
                >
            </div>
            <div class="info-item">
                <span class="label">{$_("settings.calculation.smartPauseLabel")}</span>
                <span class="value"
                    >{settingsState.pauseAnalysisOnBlur ? $_("settings.calculation.on") : $_("settings.calculation.off")}</span
                >
            </div>
        </div>
    </section>
</div>

<style>
    .calculation-settings {
        display: flex;
        flex-direction: column;
        gap: 2rem;
        padding: var(--space-6);
    }

    section {
        display: flex;
        flex-direction: column;
        gap: 1rem;
    }

    h3 {
        font-size: 1.1rem;
        font-weight: var(--font-semibold);
        margin: 0;
        color: var(--text-primary);
    }

    .description {
        font-size: 0.9rem;
        color: var(--text-secondary);
        margin: 0;
    }

    /* Presets */
    .preset-buttons {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
        gap: 1rem;
    }

    .preset-btn {
        padding: var(--space-4);
        border: 2px solid var(--border-color);
        border-radius: var(--radius-xl);
        background: var(--bg-secondary);
        cursor: pointer;
        transition: all 0.2s;
        text-align: left;
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
    }

    .preset-btn:hover {
        border-color: var(--accent-color);
        background: var(--bg-tertiary);
    }

    /* The tertiary ink is too faint on the hover surface. */
    .preset-btn:hover .preset-specs {
        color: var(--text-secondary);
    }

    .preset-btn.active {
        border-color: var(--accent-color);
        background: color-mix(in srgb, var(--accent-color), transparent 90%);
        box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent-color), transparent 80%);
    }

    .preset-label {
        font-weight: var(--font-semibold);
        font-size: var(--text-base);
    }

    .preset-desc {
        font-size: 0.85rem;
        color: var(--text-secondary);
    }

    .preset-specs {
        font-size: var(--text-xs);
        color: var(--text-tertiary);
        margin-top: var(--space-1);
    }

    /* Divider */
    .divider {
        border: none;
        border-top: 1px solid var(--border-color);
        margin: 0;
    }

    /* Advanced Settings */
    .setting-group {
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
    }

    label {
        font-weight: var(--font-medium);
        color: var(--text-primary);
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 0.5rem;
    }

    .label-text {
        flex: 1;
    }

    .current-value {
        font-weight: var(--font-semibold);
        color: var(--text-primary);
        font-size: 0.9rem;
    }

    .checkbox-label {
        display: flex;
        align-items: center;
        gap: 0.75rem;
        cursor: pointer;
    }

    .checkbox {
        width: 18px;
        height: 18px;
        cursor: pointer;
        accent-color: var(--accent-color);
    }

    .badge {
        display: inline-flex;
        padding: var(--space-1) var(--space-3);
        border-radius: var(--radius-lg);
        font-size: var(--text-xs);
        font-weight: var(--font-semibold);
        background: var(--bg-tertiary);
        color: var(--text-secondary);
        white-space: nowrap;
    }

    .badge.active {
        background: var(--btn-accent-bg);
        color: var(--btn-accent-text);
    }

    .slider-container {
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
    }

    .slider {
        width: 100%;
        height: 6px;
        cursor: pointer;
    }

    .slider-labels {
        display: flex;
        justify-content: space-between;
        font-size: var(--text-xs);
        color: var(--text-tertiary);
    }

    .help-text {
        font-size: 0.85rem;
        color: var(--text-secondary);
        margin: 0;
    }

    .warning {
        display: block;
        color: var(--warning-color);
        font-weight: var(--font-medium);
        margin-top: var(--space-1);
    }

    /* Debug Info */
    .debug-info {
        padding: var(--space-4);
        background: var(--bg-tertiary);
        border-radius: var(--radius-xl);
        border: 1px solid var(--border-color);
    }

    .info-grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
        gap: 1rem;
    }

    .info-item {
        display: flex;
        flex-direction: column;
        gap: 0.25rem;
    }

    .info-item .label {
        font-size: 0.8rem;
        color: var(--text-secondary);
        font-weight: var(--font-medium);
        justify-content: flex-start;
    }

    .info-item .value {
        font-weight: var(--font-semibold);
        color: var(--text-primary);
        font-size: 0.95rem;
    }

    .label-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 0.5rem;
        font-weight: var(--font-medium);
        color: var(--text-primary);
    }

    /* Timeframe Grid */
    .timeframe-grid {
        display: flex;
        flex-wrap: wrap;
        gap: 0.5rem;
    }

    .timeframe-btn {
        padding: var(--space-2) var(--space-4);
        border: 2px solid var(--border-color);
        border-radius: var(--radius-lg);
        background: var(--bg-secondary);
        color: var(--text-primary);
        font-weight: var(--font-semibold);
        font-size: 0.9rem;
        cursor: pointer;
        transition: all 0.2s;
    }

    .timeframe-btn:hover:not([aria-disabled="true"], .selected) {
        border-color: var(--accent-color);
        background: var(--bg-tertiary);
    }

    .timeframe-btn[aria-disabled="true"] {
        cursor: not-allowed;
    }

    .timeframe-btn.selected {
        border-color: var(--btn-accent-bg);
        background: var(--btn-accent-bg);
        color: var(--btn-accent-text);
    }
</style>
