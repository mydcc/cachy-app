/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

/**
 * The single definition of the market-analysis profiles (FEAT-0706).
 *
 * Both consumers read this table instead of keeping their own numbers: the
 * Calculation settings panel (`CalculationSettings.svelte`) and the
 * `marketMode` setter (`SettingsManager.applyMarketMode`). The shipped
 * defaults also come from the `balanced` entry, so a fresh profile starts
 * in exactly the profile its label names.
 *
 * `showMarketActivity` is deliberately not part of a profile: it is a
 * market-mode display toggle, set alongside the profile by the mode setter.
 */

import type { MarketMode } from "../stores/settings/settingsTypes";

export type MarketAnalysisPresetName = "light" | "balanced" | "pro";

export interface MarketAnalysisProfile {
  marketAnalysisInterval: number;
  pauseAnalysisOnBlur: boolean;
  analyzeAllFavorites: boolean;
  marketCacheSize: number;
  enableNewsAnalysis: boolean;
  analysisTimeframes: readonly string[];
}

export const MARKET_ANALYSIS_PRESETS = {
  light: {
    marketAnalysisInterval: 300,
    pauseAnalysisOnBlur: true,
    analyzeAllFavorites: false,
    marketCacheSize: 10,
    enableNewsAnalysis: false,
    analysisTimeframes: ["1h", "4h"],
  },
  balanced: {
    marketAnalysisInterval: 60,
    pauseAnalysisOnBlur: true,
    analyzeAllFavorites: false,
    marketCacheSize: 20,
    enableNewsAnalysis: true,
    analysisTimeframes: ["15m", "1h", "4h"],
  },
  pro: {
    marketAnalysisInterval: 10,
    pauseAnalysisOnBlur: false,
    analyzeAllFavorites: true,
    marketCacheSize: 50,
    enableNewsAnalysis: true,
    analysisTimeframes: ["5m", "15m", "1h", "4h"],
  },
} as const satisfies Record<MarketAnalysisPresetName, MarketAnalysisProfile>;

/** `custom` has no profile: switching to it must not overwrite any field. */
export const MARKET_MODE_PROFILE: Record<
  MarketMode,
  MarketAnalysisPresetName | null
> = {
  performance: "light",
  balanced: "balanced",
  pro: "pro",
  custom: null,
};

/**
 * Which named profile the current values amount to, by the same three
 * fields the panel has always compared (interval, analyse-all, cache).
 * `null` means the values match no profile and the panel shows "Custom".
 */
export function detectMarketAnalysisPreset(current: {
  marketAnalysisInterval: number;
  analyzeAllFavorites: boolean;
  marketCacheSize: number;
}): MarketAnalysisPresetName | null {
  for (const [name, profile] of Object.entries(MARKET_ANALYSIS_PRESETS)) {
    if (
      profile.marketAnalysisInterval === current.marketAnalysisInterval &&
      profile.analyzeAllFavorites === current.analyzeAllFavorites &&
      profile.marketCacheSize === current.marketCacheSize
    ) {
      return name as MarketAnalysisPresetName;
    }
  }
  return null;
}
