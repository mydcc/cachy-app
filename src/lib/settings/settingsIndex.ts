/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

/**
 * The settings search index (FEAT-0022).
 *
 * A static list instead of a DOM scan: a scan would have to mount every tab at
 * once (Connections loads data on mount) and would walk over fields that hold
 * API keys. Search runs over the translated labels and the keyword lists
 * maintained next to them, never over entered values.
 */

import type { TranslationKey } from "../../locales/schema";

export interface SettingsIndexEntry {
    /** Stable id; the UI element carries the same value in `data-setting-id`. */
    id: string;
    /** Rail tab id (see `src/lib/navigation/entry-points.ts`). */
    tab: string;
    /** Sub-tab inside the rail tab, when the tab has them. */
    subTab?: string;
    /** i18n key of the visible label. */
    labelKey: TranslationKey;
    /**
     * Extra search terms for a label that does not name the setting: a full
     * sentence ("Number of recent trades sent to AI for context"), a provider
     * name standing over its key field, or a euphemism ("Usage Statistics" for
     * the telemetry opt-out). Comma-separated; both language versions are
     * searched. Never contains values the trader entered.
     */
    keywordsKey?: TranslationKey;
}

export interface SettingsSearchHit {
    entry: SettingsIndexEntry;
    /** The label in the active language, for display. */
    label: string;
}

const trading = (
    id: string,
    subTab: string,
    labelKey: TranslationKey,
    keywordsKey?: TranslationKey,
): SettingsIndexEntry => ({
    id: `trading.${id}`,
    tab: "trading",
    subTab,
    labelKey,
    ...(keywordsKey ? { keywordsKey } : {}),
});

const chart = (id: string, labelKey: TranslationKey): SettingsIndexEntry => ({
    id: `chart.${id}`,
    tab: "chart",
    labelKey,
});

/** The indicator panel inside the Chart tab; `subTab` is its category pill. */
const indicator = (
    id: string,
    subTab: string,
    labelKey: TranslationKey,
): SettingsIndexEntry => ({ id: `indicator.${id}`, tab: "chart", subTab, labelKey });

/** The Visuals tab; `subTab` is one of its pill tabs. */
const visuals = (
    id: string,
    subTab: string,
    labelKey: TranslationKey,
): SettingsIndexEntry => ({ id: `visuals.${subTab}.${id}`, tab: "visuals", subTab, labelKey });

/** The AI, Connections and System tabs; `subTab` is one of their pill tabs. */
const piped =
    (tab: "ai" | "connections" | "system") =>
    (
        id: string,
        subTab: string,
        labelKey: TranslationKey,
        keywordsKey?: TranslationKey,
    ): SettingsIndexEntry => ({
        id: `${tab}.${subTab}.${id}`,
        tab,
        subTab,
        labelKey,
        ...(keywordsKey ? { keywordsKey } : {}),
    });
const ai = piped("ai");
const connections = piped("connections");
const system = piped("system");

/**
 * Filled tab by tab; each tab adds its entries together with `data-setting-id`.
 * Trading → Risk, Paper and Audit are money-path tabs: their entries were
 * added in one change and reviewed as such.
 */
export const SETTINGS_INDEX: readonly SettingsIndexEntry[] = [
    // Trading → Execution (sub-tab "market")
    trading("feePreference", "market", "settings.feePreference"),
    trading("feeRates", "market", "settings.feeRatesLabel"),
    trading("spinButtons", "market", "settings.showSpinButtons"),
    trading("brokenAlertReport", "market", "settings.brokenAlertReport"),
    trading("autoUpdatePrice", "market", "settings.autoUpdatePriceInput"),
    trading("confirmDelete", "market", "settings.trading.confirmDelete"),
    trading("confirmBulkDelete", "market", "settings.trading.confirmBulkDelete"),
    trading("stalePriceBadge", "market", "settings.stalePriceBadge"),
    trading("hideUnfilledOrders", "market", "settings.hideUnfilledOrders"),
    trading("pnlMode", "market", "settings.technicals.pnlMode"),
    trading("autoTrading", "market", "settings.trading.autoTrading"),
    trading("multiAccount", "market", "settings.trading.multiAccount"),
    trading("journalPaperTrades", "market", "settings.trading.journalPaperTrades"),
    // Trading → Chart (sub-tab "chart")
    trading("historyLength", "chart", "settings.trading.historyLength"),
    trading("chartUpdateInterval", "chart", "settings.trading.chartUpdateInterval"),
    trading("marketTiles", "chart", "settings.trading.marketTiles"),
    // The market-tile footer: the master switch and each link are settings of
    // their own; the selector only chooses where the heatmap opens.
    trading("marketOverviewLinks", "chart", "settings.trading.showLinks"),
    trading("showTvLink", "chart", "settings.trading.tradingView"),
    trading("showCgHeatLink", "chart", "marketOverview.heatmap"),
    trading("showBrokerLink", "chart", "marketOverview.broker"),
    trading("heatmapMode", "chart", "settings.trading.heatmapAction"),
    trading("marketSentiment", "chart", "settings.trading.marketSentiment"),
    trading("sidebarActivity", "chart", "dashboard.marketActivity"),
    trading("technicals", "chart", "settings.showTechnicals"),
    // Trading → Risk. Kill switch, limits and live-grid budgets are separate
    // settings; each row or field is its own anchor. "Today" only displays
    // measurements and is not indexed, the same rule as the System dashboard.
    trading("risk.killSwitch", "risk", "settings.risk.killSwitch.title", "settings.keywords.risk"),
    trading("risk.killSwitch.blockAdds", "risk", "settings.risk.killSwitch.blockAdds.label"),
    trading(
        "risk.killSwitch.blockModifies",
        "risk",
        "settings.risk.killSwitch.blockModifies.label",
    ),
    trading(
        "risk.killSwitch.confirmEngage",
        "risk",
        "settings.risk.killSwitch.confirmEngage.label",
    ),
    trading("risk.killSwitch.autoEngage", "risk", "settings.risk.killSwitch.autoEngage.label"),
    trading("risk.closeAll", "risk", "settings.risk.closeAll.title"),
    trading("risk.limits", "risk", "settings.risk.limitsTitle", "settings.keywords.risk"),
    trading("risk.maxPositionSizeUsdt", "risk", "settings.risk.maxPositionSize"),
    trading("risk.maxPositionSizePercent", "risk", "settings.risk.maxPositionSizePercent"),
    trading("risk.maxLeverage", "risk", "settings.risk.maxLeverage"),
    trading("risk.maxLossPerTradeUsdt", "risk", "settings.risk.maxLossPerTrade"),
    trading("risk.maxDailyLossUsdt", "risk", "settings.risk.maxDailyLoss"),
    trading("risk.maxOpenPositions", "risk", "settings.risk.maxOpenPositions"),
    trading("risk.liveGrids", "risk", "settings.risk.liveGrids.title", "settings.keywords.risk"),
    trading("risk.liveGridsEnabled", "risk", "settings.risk.liveGrids.enabled"),
    trading("risk.maxLiveGridBudgetUsdt", "risk", "settings.risk.liveGrids.maxLiveGridBudget"),
    trading(
        "risk.maxLiveGridsTotalBudgetUsdt",
        "risk",
        "settings.risk.liveGrids.maxLiveGridsTotalBudget",
    ),
    // Confirmations: one entry per action, because each toggle is a setting.
    trading("risk.confirmations", "risk", "settings.confirmations.title", "settings.keywords.risk"),
    trading(
        "risk.confirmations.place-order",
        "risk",
        "settings.confirmations.actions.place-order.label",
    ),
    trading(
        "risk.confirmations.close-position",
        "risk",
        "settings.confirmations.actions.close-position.label",
    ),
    trading(
        "risk.confirmations.flash-close-position",
        "risk",
        "settings.confirmations.actions.flash-close-position.label",
    ),
    trading(
        "risk.confirmations.cancel-order",
        "risk",
        "settings.confirmations.actions.cancel-order.label",
    ),
    trading(
        "risk.confirmations.cancel-all",
        "risk",
        "settings.confirmations.actions.cancel-all.label",
    ),
    trading(
        "risk.confirmations.modify-order",
        "risk",
        "settings.confirmations.actions.modify-order.label",
    ),
    trading(
        "risk.confirmations.leverage-change",
        "risk",
        "settings.confirmations.actions.leverage-change.label",
    ),
    trading(
        "risk.confirmations.margin-mode-change",
        "risk",
        "settings.confirmations.actions.margin-mode-change.label",
    ),
    trading(
        "risk.confirmations.account-switch",
        "risk",
        "settings.confirmations.actions.account-switch.label",
    ),
    // Notifications: one entry per event row; the channels are columns inside
    // the row, not separate settings. The sound block has its own controls.
    trading("risk.notifications", "risk", "settings.notifications.title", "settings.keywords.risk"),
    trading(
        "risk.notifications.order-filled",
        "risk",
        "settings.notifications.categories.order-filled",
    ),
    trading(
        "risk.notifications.order-rejected",
        "risk",
        "settings.notifications.categories.order-rejected",
    ),
    trading(
        "risk.notifications.order-cancelled",
        "risk",
        "settings.notifications.categories.order-cancelled",
    ),
    trading(
        "risk.notifications.alert-fired",
        "risk",
        "settings.notifications.categories.alert-fired",
    ),
    trading("risk.notifications.sound", "risk", "settings.notifications.soundTitle"),
    // External channels: one entry per card; the credential fields belong to
    // the card, the way an indicator's parameters belong to its card.
    trading("risk.externalChannels", "risk", "settings.externalChannels.title", "settings.keywords.risk"),
    trading("risk.externalChannels.email", "risk", "settings.externalChannels.email.title"),
    trading("risk.externalChannels.discord", "risk", "settings.externalChannels.discord.title"),
    trading("risk.externalChannels.telegram", "risk", "settings.externalChannels.telegram.title"),
    // Trading → Paper. Mode and the failure selector are settings; the five
    // simulation fields are each their own setting.
    trading("paper.mode", "paper", "settings.paper.modeTitle", "settings.keywords.paperMode"),
    trading("paper.simulation", "paper", "settings.paper.simulationTitle"),
    trading("paper.startingBalance", "paper", "settings.paper.startingBalance"),
    trading("paper.slippageBps", "paper", "settings.paper.slippage"),
    trading("paper.takerFeeBps", "paper", "settings.paper.takerFee"),
    trading("paper.makerFeeBps", "paper", "settings.paper.makerFee"),
    trading("paper.partialFillRatio", "paper", "settings.paper.partialRatio"),
    trading("paper.failureMode", "paper", "settings.paper.failureTitle"),
    // Trading → Audit. The panel with the retention note and the actions; the
    // log below it is user data, not a setting.
    trading("audit.panel", "audit", "settings.audit.title"),
    // Chart (rail tab "chart", no sub-tabs). The fixed-decimals slider only
    // exists while the decimals mode is "fixed", so the mode field is indexed.
    chart("scaleMode", "settings.chart.scaleMode"),
    chart("decimalsMode", "settings.chart.decimalsMode"),
    chart("autoScale", "settings.chart.autoScale"),
    chart("invertScale", "settings.chart.invertScale"),
    chart("showGrid", "settings.chart.showGrid"),
    chart("candleBorders", "settings.chart.candleBorders"),
    chart("lastValueVisible", "settings.chart.lastValueVisible"),
    chart("watermark", "settings.chart.watermark"),
    chart("crosshairMode", "settings.chart.crosshairMode"),
    chart("crosshairStyle", "settings.chart.crosshairStyle"),
    chart("fixEdges", "settings.chart.fixEdges"),
    chart("countdownEnabled", "settings.chart.countdownEnabled"),
    // Chart -> indicator panel: one entry per indicator (its card), not per
    // parameter.
    indicator("panelConfiguration", "general", "settings.technicals.panelConfiguration"),
    indicator("historyLimit", "general", "settings.technicals.historyLimit"),
    indicator("engine", "general", "settings.technicals.engine"),
    indicator("syncRsi", "general", "settings.technicals.syncRsi"),
    indicator("precision", "general", "settings.technicals.precision"),
    indicator("lineWidth", "general", "settings.technicals.lineWidth"),
    indicator("favorites", "general", "settings.technicals.favorites"),
    indicator("fullHeight", "general", "settings.technicals.fullHeight"),
    indicator("rsi", "oscillators", "settings.technicals.rsi.title"),
    indicator("stochRsi", "oscillators", "settings.technicals.stochRsi.title"),
    indicator("stochastic", "oscillators", "settings.technicals.stochasticTitle"),
    indicator("williamsR", "oscillators", "settings.technicals.williamsR"),
    indicator("cci", "oscillators", "settings.technicals.cci"),
    indicator("momentum", "oscillators", "settings.technicals.momentum"),
    indicator("ao", "oscillators", "settings.technicals.awesomeOsc"),
    indicator("mfi", "oscillators", "settings.technicals.mfi"),
    indicator("macd", "trend", "settings.technicals.macd.title"),
    indicator("adx", "trend", "settings.technicals.adx"),
    indicator("superTrend", "trend", "settings.technicals.superTrend.title"),
    indicator("ichimoku", "trend", "settings.technicals.ichimoku"),
    indicator("parabolicSar", "trend", "settings.technicals.parabolicSar"),
    indicator("pivots", "trend", "settings.technicals.pivotsTitle"),
    indicator("ema", "trend", "settings.technicals.emaTitle"),
    indicator("sma", "trend", "settings.technicals.smaTitle"),
    indicator("wma", "trend", "settings.technicals.wma"),
    indicator("vwma", "trend", "settings.technicals.vwma"),
    indicator("hma", "trend", "settings.technicals.hma"),
    indicator("bollingerBands", "volatility", "settings.technicals.bollingerBands.title"),
    indicator("atr", "volatility", "settings.technicals.atr"),
    indicator("choppiness", "volatility", "settings.technicals.choppiness"),
    indicator("atrTrailingStop", "volatility", "settings.technicals.atrStop.title"),
    indicator("volume", "volume", "settings.technicals.volume"),
    indicator("volumeMa", "volume", "settings.technicals.volumeMa.title"),
    indicator("obv", "volume", "settings.technicals.obv"),
    indicator("vwap", "volume", "settings.technicals.vwap"),
    indicator("volumeProfile", "volume", "settings.technicals.volumeProfile"),
    indicator("chartPanes", "chart", "settings.technicals.chartPanes.title"),
    // Visuals -> Appearance. One entry per top-level block; the controls inside
    // a card only exist while its toggle is on, so the card is the target.
    visuals("language", "appearance", "settings.language"),
    visuals("theme", "appearance", "settings.theme"),
    visuals("fontFamily", "appearance", "settings.fontFamily"),
    visuals("tooltips", "appearance", "settings.showTooltips"),
    visuals("glassmorphism", "appearance", "settings.enableGlassmorphism"),
    visuals("burningBorders", "appearance", "settings.visuals.burningBorders"),
    visuals("ambientTopline", "appearance", "settings.appearance.ambientTopline"),
    visuals("visualQuality", "appearance", "settings.visuals.visualQuality"),
    // Visuals -> Layout
    visuals("sidebars", "layout", "settings.showSidebars"),
    visuals("sidePanel", "layout", "settings.enableSidePanel"),
    visuals("newsOpenBehavior", "layout", "settings.newsOpenBehavior"),
    visuals("density", "layout", "settings.densityLabel"),
    visuals("dockingCentered", "layout", "settings.dockingCentered"),
    visuals("dockingPosition", "layout", "settings.dockingPosition"),
    visuals("focusFollowsMouse", "layout", "settings.focusFollowsMouse"),
    // Window rules are user-created and dynamic: the section heading is the
    // single anchor, individual rules are not indexed.
    visuals("windowRules", "layout", "settings.windowRulesTitle"),
    // Visuals -> Background. Every block below the selector is gated on the
    // current background type (the URL field serves image and video), so the
    // type selector is the single anchor — the same rule as the Chart tab's
    // decimals mode for its fixed-decimals slider.
    visuals("type", "background", "settings.visuals.backgroundType"),
    // Visuals -> Duck
    visuals("show", "duck", "settings.visuals.duck.show"),
    visuals("notifications", "duck", "settings.visuals.duck.notifications"),
    visuals("reactToTrades", "duck", "settings.visuals.duck.reactToTrades"),
    // AI. The fields below the provider switcher depend on the selected
    // provider, so the switcher is the single anchor of that sub-tab.
    ai("provider", "intelligence", "settings.apiProvider"),
    ai("systemPrompt", "behavior", "settings.ai.customSystemPrompt"),
    ai("shareTradeContext", "behavior", "settings.ai.shareTradeContext"),
    ai("ruleAuthoringEgress", "behavior", "settings.ai.ruleAuthoringEgress"),
    ai("newsAnalysis", "behavior", "settings.enableNewsAnalysis"),
    ai("cmcContext", "behavior", "settings.enableCmcContext"),
    ai("confirmActions", "behavior", "settings.ai.confirmActions"),
    ai("allowSettingsChanges", "behavior", "settings.ai.allowSettingsChanges"),
    ai("permissions", "behavior", "settings.ai.permissions.label"),
    ai("confirmClearHistory", "behavior", "settings.ai.confirmClearHistory"),
    // The label is the sentence above the field, not the field's name.
    ai("historyLimit", "behavior", "settings.ai.historyDesc", "settings.keywords.historyLimit"),
    ai("analysisDepth", "behavior", "settings.ai.depth.label"),
    ai("discord", "agents", "settings.ai.discord.title"),
    ai("discordToken", "agents", "settings.ai.discord.token"),
    // Connections. Only labels and the maintained keywords are indexed, never
    // the entered keys or URLs. The provider cards are named after the service
    // while the field they hold is labelled "API Key", so that word is a
    // keyword on each of them.
    // The access-token card renders on two sub-tabs; it is indexed once.
    connections("section", "exchanges", "settings.connections.exchanges"),
    connections("appAccessToken", "exchanges", "settings.connections.appAccessToken"),
    connections("addAccount", "exchanges", "settings.connections.accounts.addLabel"),
    connections("cryptopanic", "data", "settings.connections.providers.cryptopanic", "settings.keywords.apiKey"),
    connections("cmc", "data", "settings.connections.labels.cmc", "settings.keywords.apiKey"),
    connections("newsapi", "data", "settings.connections.labels.newsapi", "settings.keywords.apiKey"),
    connections("imgbb", "data", "settings.connections.labels.imgbb", "settings.keywords.apiKey"),
    connections("imgbbExpiration", "data", "settings.imgbbExpiration"),
    connections("apiQuota", "data", "settings.apiQuota.title"),
    connections("feeds", "rss", "settings.connections.rss"),
    connections("customFeeds", "rss", "settings.connections.customFeeds"),
    // System. The dashboard sub-tab only displays measurements; the hotkey
    // rows depend on the hotkey mode, so the mode field is indexed.
    system("profiles", "performance", "settings.calculation.profiles"),
    system("analysisInterval", "performance", "settings.calculation.analysisInterval"),
    system("analyzeFavorites", "performance", "settings.calculation.analyzeFavorites"),
    system("pauseOnBlur", "performance", "settings.calculation.pauseOnBlur"),
    system("cacheSize", "performance", "settings.calculation.cacheSize"),
    system("timeframes", "performance", "settings.calculation.timeframes"),
    system("enableNews", "performance", "settings.calculation.enableNews"),
    system("networkLogs", "performance", "settings.system.networkLogs"),
    system("debugMode", "performance", "settings.system.debugMode"),
    // "Usage Statistics" is the label; the words a trader uses for it are
    // keywords, because this is a consent switch.
    system("telemetry", "performance", "settings.system.telemetry", "settings.keywords.telemetry"),
    system("quickActions", "performance", "settings.system.quickActions"),
    system("englishTerms", "performance", "settings.system.englishTechnicalTerms"),
    system("autoBackup", "data", "settings.system.autoBackupTitle"),
    system("fileTarget", "data", "settings.system.fileTargetTitle"),
    system("backup", "data", "settings.system.backup"),
    system("restore", "data", "settings.system.restore"),
    system("maintenance", "data", "settings.data.title"),
    system("onboarding", "maintenance", "settings.system.startOnboardingTour"),
    system("factoryReset", "maintenance", "settings.system.factoryReset"),
    system("hotkeys", "controls", "settings.profile.hotkeysTitle"),
    // Cloud. Only the opt-in is indexed: the title, description, on/off line
    // and the ADR conditions always render, but every other control exists
    // only while the opt-in is on, so the opt-in is the single anchor.
    { id: "cloud.enable", tab: "cloud", labelKey: "cloud.enableLabel" },
];

/** Lower-case, strip diacritics, so "Oberflache" finds "Oberfläche". */
function normalize(text: string): string {
    return text
        .normalize("NFD")
        .replace(/[̀-ͯ]/g, "")
        .toLowerCase();
}

function tokenize(query: string): string[] {
    return normalize(query).split(/\s+/).filter(Boolean);
}

/** Lower is better; undefined means the label does not match. */
function rank(haystack: string, tokens: string[]): number | undefined {
    let score = 0;
    for (const token of tokens) {
        const at = haystack.indexOf(token);
        if (at === -1) return undefined;
        if (at === 0) score += 0;
        else if (haystack[at - 1] === " ") score += 1;
        else score += 2;
    }
    return score;
}

/** Keyword-only hits rank below every hit on the label itself. */
const KEYWORD_PENALTY = 10;

/**
 * Entries whose label or keywords match every word of the query, best first.
 *
 * Both the active-language and the fallback (English) text are searched, so a
 * trader on the German UI can still type the English term. The query is only
 * ever compared as plain text; it is never compiled into a pattern.
 */
export function searchSettings(
    query: string,
    entries: readonly SettingsIndexEntry[],
    t: (key: string) => string,
    tFallback: (key: string) => string,
): SettingsSearchHit[] {
    const tokens = tokenize(query);
    if (tokens.length === 0) return [];

    // This runs on every keystroke over the whole index, so each key is
    // translated and folded once per call: the label alone was read up to
    // three times (display text, current language, English fallback).
    const texts = new Map<string, { raw: string; folded: string }>();
    const read = (key: TranslationKey, fallback: boolean) => {
        const cacheKey = `${fallback ? "en" : ""}\u0000${key}`;
        let text = texts.get(cacheKey);
        if (!text) {
            const raw = (fallback ? tFallback : t)(key);
            text = { raw, folded: normalize(raw) };
            texts.set(cacheKey, text);
        }
        return text;
    };

    const score = (key: TranslationKey): number | undefined => {
        const scores = [read(key, false).folded, read(key, true).folded]
            .map((text) => rank(text, tokens))
            .filter((s): s is number => s !== undefined);
        return scores.length === 0 ? undefined : Math.min(...scores);
    };

    const hits: { hit: SettingsSearchHit; score: number; order: number }[] = [];
    entries.forEach((entry, order) => {
        const label = read(entry.labelKey, false).raw;
        const onLabel = score(entry.labelKey);
        const onKeywords =
            onLabel === undefined && entry.keywordsKey
                ? score(entry.keywordsKey)
                : undefined;
        const rankScore =
            onLabel ?? (onKeywords === undefined ? undefined : KEYWORD_PENALTY + onKeywords);
        if (rankScore === undefined) return;
        hits.push({ hit: { entry, label }, score: rankScore, order });
    });

    return hits
        .sort((a, b) => a.score - b.score || a.order - b.order)
        .map(({ hit }) => hit);
}
