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
    import { onDestroy, onMount } from "svelte";
    import { CONSTANTS, icons } from "../../../lib/constants";
    const majorsSet = new Set(CONSTANTS.MAJORS);
    import { _ } from "../../../locales/i18n";
    import { formatDecimalFixed, groupThousands } from "../../../lib/i18n/formatDecimal";
    import { Decimal } from "decimal.js";
    // FEAT-0998 - figures are written in the app's language.
    import { tradeState } from "../../../stores/trade.svelte";
    import { activeExchange } from "../../../services/exchange";
    import { marketWatcher } from "../../../services/marketWatcher";
    import { uiState } from "../../../stores/ui.svelte";
    import { marketState } from "../../../stores/market.svelte";
    import { settingsState } from "../../../stores/settings.svelte";
    import type { Ticker24h } from "../../../services/exchange";
    import { windowManager } from "../../../lib/windows/WindowManager.svelte";
    import type { SymbolPickerWindow } from "../../../lib/windows/implementations/SymbolPickerWindow.svelte";

    interface Props {
        window: SymbolPickerWindow;
    }

    let { window: win }: Props = $props();

    // Ref for A11y focus management
    let searchInputRef: HTMLInputElement | undefined = $state();

    let searchQuery = $state("");
    let viewMode = $state<"favorites" | "gainers" | "volatile" | "all">(
        "favorites",
    );
    let sortMode = $state<"alpha" | "gainers" | "losers" | "volume">("alpha");

    // Filter States
    let snapshot = $state<Record<string, Ticker24h>>({});
    let minVolumeStr = $state("0");
    let hideAlts = $state(false);
    let favSet = $derived(new Set(settingsState.favoriteSymbols || []));

    const symbols = CONSTANTS.SUGGESTED_SYMBOLS;

    // Load Snapshot
    onMount(() => {
        activeExchange()
            .marketData.fetchSnapshot()
            .then((data) => {
                const map: Record<string, Ticker24h> = {};
                data.forEach((t) => (map[t.symbol] = t));
                snapshot = map;
            })
            .catch((e) => {
                console.error("Snapshot failed", e);
            });

        // Autofocus search
        setTimeout(() => searchInputRef?.focus(), 100);
    });

    let sortedAndFilteredSymbols = $derived.by(() => {
        let result: string[];

        // 1. Initial Set: Filter by Search OR Constants (USDT)
        if (searchQuery) {
            const q = searchQuery.toLowerCase();
            result = symbols.filter((s) => s.toLowerCase().includes(q));
        } else {
            result = [...symbols];
        }

        // 2. Filter: Hide Alts (Only Majors)
        if (hideAlts) {
            result = result.filter((s) => majorsSet.has(s));
        }

        // 3. Filter: Min Volume
        const minVol = parseFloat(minVolumeStr);  // audit: safe — market-picker filtering and sorting, not an order value
        if (minVol > 0) {
            result = result.filter((s) => {
                const data = snapshot[s];
                if (!data) return false;
                return Number(data.quoteVolume || 0) >= minVol;  // audit: safe — market-picker filtering and sorting, not an order value
            });
        }

        // 4. View Mode
        if (!searchQuery) {
            if (viewMode === "favorites") {
                // optimized: using derived favSet
                result = result.filter((s) => favSet.has(s));
            } else if (viewMode === "volatile") {
                result = result.filter((s) => {
                    const change = Number(snapshot[s]?.priceChangePercent || 0);  // audit: safe — market-picker filtering and sorting, not an order value
                    return Math.abs(change) >= 5;
                });
            }
        }

        // 5. Sorting
        const effectiveSort =
            viewMode === "gainers" && !searchQuery ? "gainers" : sortMode;

        if (effectiveSort === "gainers") {
            result.sort((a, b) => {
                const changeA = Number(snapshot[a]?.priceChangePercent || 0);  // audit: safe — market-picker filtering and sorting, not an order value
                const changeB = Number(snapshot[b]?.priceChangePercent || 0);  // audit: safe — market-picker filtering and sorting, not an order value
                return changeB - changeA;
            });
        } else if (effectiveSort === "losers") {
            result.sort((a, b) => {
                const changeA = Number(snapshot[a]?.priceChangePercent || 0);  // audit: safe — market-picker filtering and sorting, not an order value
                const changeB = Number(snapshot[b]?.priceChangePercent || 0);  // audit: safe — market-picker filtering and sorting, not an order value
                return changeA - changeB;
            });
        } else if (effectiveSort === "volume") {
            result.sort((a, b) => {
                const volA = Number(snapshot[a]?.quoteVolume || 0);  // audit: safe — market-picker filtering and sorting, not an order value
                const volB = Number(snapshot[b]?.quoteVolume || 0);  // audit: safe — market-picker filtering and sorting, not an order value
                return volB - volA;
            });
        } else {
            result.sort();
        }

        return result;
    });

    // Lazy Subscription Management. Every channel goes through MarketWatcher:
    // the ledger owns the wire subscription and replays it after a reconnect
    // (FEAT-0227). A direct `marketData.subscribe` bypassed that and was
    // silently dropped by `ConnectionManager.killAll()` — the picker then sat
    // on stale snapshot prices until the filter changed.
    //
    // The diff is incremental and the teardown lives in `onDestroy`, not in the
    // `$effect` return: an effect cleanup runs on *every* re-run, so on
    // `[A, B] -> [B, C]` it would unregister B, and the body would then skip
    // re-registering it (B is still in `previousSubs`) — quietly dropping an
    // overlapping ticker until it left and re-entered the visible set.
    let previousSubs = new Set<string>();

    $effect(() => {
        // Subscribe to top 50 visible symbols
        const newSubs = new Set(sortedAndFilteredSymbols.slice(0, 50));

        for (const s of previousSubs) {
            if (!newSubs.has(s)) marketWatcher.unregister(s, "ticker");
        }
        for (const s of newSubs) {
            if (!previousSubs.has(s)) marketWatcher.register(s, "ticker");
        }

        previousSubs = newSubs;
    });

    onDestroy(() => {
        for (const s of previousSubs) marketWatcher.unregister(s, "ticker");
        previousSubs = new Set();
    });

    function getChangePercent(s: string) {
        const live = marketState.data[s]?.priceChangePercent;
        if (live !== undefined && live !== null)
            return Number(live);  // audit: safe — market-picker filtering and sorting, not an order value
        const snap = snapshot[s]?.priceChangePercent;
        return snap ? Number(snap) : null;  // audit: safe — market-picker filtering and sorting, not an order value
    }

    function selectSymbol(s: string) {
        tradeState.update((state) => ({ ...state, symbol: s }));
        win.selectSymbol(s);
        windowManager.close(win.id);
    }

    function toggleFavorite(e: MouseEvent, symbol: string) {
        e.stopPropagation();
        const favs = settingsState.favoriteSymbols || [];
        if (favs.includes(symbol)) {
            settingsState.favoriteSymbols = favs.filter((f) => f !== symbol);
        } else {
            if (favs.length >= 12) {
                uiState.showError($_("symbolPicker.maxFavorites"));
                return;
            }
            settingsState.favoriteSymbols = [...favs, symbol];
        }
    }

    function isFavorite(symbol: string) {
        return favSet.has(symbol);
    }

    function handleGlobalKeydown(e: KeyboardEvent) {
        if (e.key === "Escape") {
            windowManager.close(win.id);
        } else if (document.activeElement !== searchInputRef) {
            if (
                e.key.length === 1 ||
                e.key === "Backspace" ||
                e.key === "Delete"
            ) {
                if (!e.ctrlKey && !e.metaKey && !e.altKey) {
                    searchInputRef?.focus();
                }
            }
        }
    }

    onMount(() => {
        window.addEventListener("keydown", handleGlobalKeydown);
        return () => window.removeEventListener("keydown", handleGlobalKeydown);
    });
</script>

<div class="symbol-picker-content p-4">
    <div class="search-header flex flex-col gap-3 mb-4">
        <div class="flex items-center justify-between">
            <div class="flex gap-2">
                <button
                    class="header-btn"
                    class:active={viewMode === "favorites"}
                    onclick={() => (viewMode = "favorites")}
                    title={$_("symbolPicker.favorites")}
                >
                    <span class="icon">★</span>
                </button>
                <button
                    class="header-btn"
                    class:active={viewMode === "gainers"}
                    onclick={() => (viewMode = "gainers")}
                    title={$_("symbolPicker.gainers")}
                >
                    <span class="icon">📈</span>
                </button>
                <button
                    class="header-btn"
                    class:active={viewMode === "volatile"}
                    onclick={() => (viewMode = "volatile")}
                    title={$_("symbolPicker.volatile")}
                >
                    <span class="icon">🔥</span>
                </button>
                <button
                    class="header-btn"
                    class:active={viewMode === "all"}
                    onclick={() => (viewMode = "all")}
                    title={$_("symbolPicker.all")}
                >
                    <span class="label uppercase text-xs">{$_("symbolPicker.all")}</span>
                </button>
            </div>

            <div class="text-xs text-[var(--text-secondary)] font-mono">
                {$_("symbolPicker.pairsCount", { values: { count: groupThousands(String(sortedAndFilteredSymbols.length)) } })}
            </div>
        </div>

        <div class="relative">
            <input
                bind:this={searchInputRef}
                type="text"
                bind:value={searchQuery}
                placeholder={$_("symbolPicker.searchPlaceholder")}
                class="input-field w-full px-4 py-2 rounded-lg bg-[var(--bg-tertiary)] border border-[var(--input-border-color)]"
                autocomplete="off"
            />
        </div>

        <div
            class="flex items-center gap-4 text-xs text-[var(--text-secondary)]"
        >
            <div class="flex items-center gap-2">
                <span class="uppercase tracking-wider">{$_("symbolPicker.volumeLabel")}:</span>
                <select
                    bind:value={minVolumeStr}
                    class="bg-transparent border border-[var(--input-border-color)] rounded px-2 py-0.5 outline-none"
                >
                    <option value="0">{$_("symbolPicker.volFilter.all")}</option>
                    <option value="1000000">1M+</option>
                    <option value="10000000">10M+</option>
                    <option value="50000000">50M+</option>
                </select>
            </div>

            <label class="flex items-center gap-2 cursor-pointer">
                <input type="checkbox" bind:checked={hideAlts} />
                <span class="uppercase tracking-wider"
                    >{$_("symbolPicker.hideAlts")}</span
                >
            </label>

            <div class="flex items-center gap-1.5 ml-auto">
                <button
                    class="sort-pill"
                    class:active={sortMode === "alpha"}
                    onclick={() => (sortMode = "alpha")}>AZ</button
                >
                <button
                    class="sort-pill"
                    class:active={sortMode === "gainers"}
                    onclick={() => (sortMode = "gainers")}>%↑</button
                >
                <button
                    class="sort-pill"
                    class:active={sortMode === "volume"}
                    onclick={() => (sortMode = "volume")}>{$_("symbolPicker.sort.vol")}</button
                >
            </div>
        </div>
    </div>

    <div class="symbol-grid overflow-y-auto max-h-[var(--list-max-height)] scrollbar-thin pr-1">
        {#if sortedAndFilteredSymbols.length === 0}
            <div class="text-center py-12 text-[var(--text-secondary)]">
                {$_("symbolPicker.noSymbolsFound")}
            </div>
        {:else}
            <div class="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-2">
                {#each sortedAndFilteredSymbols as s}
                    {@const change = getChangePercent(s)}
                    <div
                        role="button"
                        tabindex="0"
                        class="symbol-item flex flex-col items-center justify-center p-3 rounded-xl bg-[var(--bg-tertiary)] border border-[var(--border-color)] hover:border-[var(--accent-ink)] transition-all cursor-pointer relative"
                        onclick={() => selectSymbol(s)}
                        onkeydown={(e) => e.key === "Enter" && selectSymbol(s)}
                    >
                        <button
                            class="absolute top-1 right-1 p-1 text-[var(--text-secondary)] hover:text-[var(--accent-ink)] transition-colors"
                            onclick={(e) => toggleFavorite(e, s)}
                        >
                            {@html isFavorite(s)
                                ? icons.starFilled
                                : icons.starEmpty}
                        </button>

                        <span class="font-bold text-sm tracking-tight">{s}</span
                        >

                        {#if change !== null}
                            <span
                                class="text-10px mt-1 px-1.5 py-0.5 rounded {change >=
                                0
                                    ? 'text-[var(--success-ink)] bg-success/10'
                                    : 'text-[var(--danger-ink)] bg-danger/10'}"
                            >
                                {change >= 0 ? "+" : ""}{formatDecimalFixed(new Decimal(change), 2)}%
                            </span>
                        {:else}
                            <span class="text-10px mt-1 text-[var(--text-secondary)]">--%</span>
                        {/if}
                    </div>
                {/each}
            </div>
        {/if}
    </div>
</div>

<style>
    .symbol-picker-content {
        color: var(--text-primary);
    }

    .header-btn {
        background: color-mix(in srgb, var(--on-shade) 3%, transparent);
        border: 1px solid color-mix(in srgb, var(--on-shade) 5%, transparent);
        border-radius: var(--radius-md);
        padding: var(--space-1) 10px;
        cursor: pointer;
        transition: all 0.2s;
        color: var(--text-secondary);
    }

    .header-btn:hover,
    .header-btn.active {
        background: var(--btn-accent-bg);
        color: var(--btn-accent-text);
        border-color: var(--btn-accent-bg);
    }

    .sort-pill {
        background: none;
        border: none;
        font-size: var(--text-10px);
        font-weight: 700;
        cursor: pointer;
        padding: 2px 6px;
        border-radius: var(--radius-sm);
        color: var(--text-secondary);
        text-transform: uppercase;
        letter-spacing: 0.5px;
    }

    .sort-pill.active {
        background: var(--btn-accent-bg);
        color: var(--btn-accent-text);
    }

    .symbol-item:hover {
        background: color-mix(in srgb, var(--accent-color) 10%, transparent);
        transform: translateY(-2px);
    }

    .scrollbar-thin::-webkit-scrollbar {
        width: var(--scrollbar-size-thin);
    }
    .scrollbar-thin::-webkit-scrollbar-thumb {
        background: color-mix(in srgb, var(--on-shade) 10%, transparent);
        border-radius: 2px;
    }
</style>
