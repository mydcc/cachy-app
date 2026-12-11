/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

/**
 * Extracted settings presets (FEAT-0342): the technicals presets and the
 * favorites cap must survive the move out of settings.svelte.ts unchanged.
 */
import { describe, it, expect } from "vitest";
import {
  TECHNICALS_UPDATE_PRESETS,
  MAX_FAVORITE_SYMBOLS,
  defaultSettings,
  technicalsUpdateIntervalFor,
} from "./settingsTypes";
import { MARKET_ANALYSIS_PRESETS } from "../../lib/marketAnalysisPresets";

describe("settingsTypes presets", () => {
  it("keeps all four technicals presets with sane fields", () => {
    for (const name of ["realtime", "fast", "balanced", "conservative"] as const) {
      const preset = TECHNICALS_UPDATE_PRESETS[name];
      expect(preset.interval).toBeGreaterThan(0);
      expect(preset.cacheSize).toBeGreaterThan(0);
      expect(preset.cacheTTL).toBeGreaterThan(0);
      expect(preset.historyLimit).toBeGreaterThan(0);
      expect(typeof preset.description).toBe("string");
    }
  });

  it("keeps presets ordered fastest-first", () => {
    const intervals = (Object.keys(TECHNICALS_UPDATE_PRESETS) as Array<
      keyof typeof TECHNICALS_UPDATE_PRESETS
    >).map((k) => TECHNICALS_UPDATE_PRESETS[k].interval);
    expect([...intervals].sort((a, b) => a - b)).toEqual(intervals);
  });

  it("keeps the favorites cap", () => {
    expect(MAX_FAVORITE_SYMBOLS).toBe(12);
  });

  // FEAT-0706: the shipped defaults are the named `balanced` profile, not a
  // second set of literals. `marketMode` ships as "balanced", so a fresh
  // profile must hold exactly that profile's values.
  it("ships the balanced market-analysis profile as the defaults", () => {
    const balanced = MARKET_ANALYSIS_PRESETS.balanced;
    expect(defaultSettings.marketMode).toBe("balanced");
    expect(defaultSettings.marketAnalysisInterval).toBe(
      balanced.marketAnalysisInterval,
    );
    expect(defaultSettings.pauseAnalysisOnBlur).toBe(
      balanced.pauseAnalysisOnBlur,
    );
    expect(defaultSettings.analyzeAllFavorites).toBe(
      balanced.analyzeAllFavorites,
    );
    expect(defaultSettings.marketCacheSize).toBe(balanced.marketCacheSize);
    expect(defaultSettings.enableNewsAnalysis).toBe(
      balanced.enableNewsAnalysis,
    );
    expect(defaultSettings.analysisTimeframes).toEqual([
      ...balanced.analysisTimeframes,
    ]);
  });

  // FEAT-0706: the technicals block advertised "balanced" while shipping
  // the `fast` cache size (20). Every stored field now equals the preset
  // the shipped mode names; the interval is not stored at all, it is
  // derived from the preset table by `activeTechnicalsManager`.
  it("ships the technicals preset its mode names", () => {
    const preset =
      TECHNICALS_UPDATE_PRESETS[defaultSettings.technicalsUpdateMode];
    expect(defaultSettings.technicalsCacheSize).toBe(preset.cacheSize);
    expect(defaultSettings.technicalsCacheTTL).toBe(preset.cacheTTL);
    expect(defaultSettings.maxTechnicalsHistory).toBe(preset.historyLimit);
    // Not "equal to the preset interval": the field must stay unset, so the
    // scheduler derives the value from the mode (FEAT-0706).
    expect(defaultSettings.technicalsUpdateInterval).toBeUndefined();
  });

  it("derives the technicals interval from the preset table", () => {
    for (const mode of [
      "realtime",
      "fast",
      "balanced",
      "conservative",
    ] as const) {
      expect(technicalsUpdateIntervalFor(mode)).toBe(
        TECHNICALS_UPDATE_PRESETS[mode].interval,
      );
    }
    // An explicit user override still wins.
    expect(technicalsUpdateIntervalFor("balanced", 250)).toBe(250);
    // A stale or unknown mode falls back to balanced, as before.
    expect(technicalsUpdateIntervalFor("gone" as never)).toBe(
      TECHNICALS_UPDATE_PRESETS.balanced.interval,
    );
  });
});
