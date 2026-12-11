/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

/**
 * FEAT-0706: the shared market-analysis profile table. The pinned values
 * are the ones the Calculation panel's three preset buttons have always
 * shown — the item moves where the numbers live, it does not re-tune them.
 */
import { describe, it, expect } from "vitest";
import {
  MARKET_ANALYSIS_PRESETS,
  MARKET_MODE_PROFILE,
  detectMarketAnalysisPreset,
} from "./marketAnalysisPresets";

describe("MARKET_ANALYSIS_PRESETS", () => {
  it.each([
    [
      "light",
      {
        marketAnalysisInterval: 300,
        pauseAnalysisOnBlur: true,
        analyzeAllFavorites: false,
        marketCacheSize: 10,
        enableNewsAnalysis: false,
        analysisTimeframes: ["1h", "4h"],
      },
    ],
    [
      "balanced",
      {
        marketAnalysisInterval: 60,
        pauseAnalysisOnBlur: true,
        analyzeAllFavorites: false,
        marketCacheSize: 20,
        enableNewsAnalysis: true,
        analysisTimeframes: ["15m", "1h", "4h"],
      },
    ],
    [
      "pro",
      {
        marketAnalysisInterval: 10,
        pauseAnalysisOnBlur: false,
        analyzeAllFavorites: true,
        marketCacheSize: 50,
        enableNewsAnalysis: true,
        analysisTimeframes: ["5m", "15m", "1h", "4h"],
      },
    ],
  ] as const)("keeps the %s profile's visible values unchanged", (name, expected) => {
    expect(MARKET_ANALYSIS_PRESETS[name]).toEqual(expected);
  });
});

describe("MARKET_MODE_PROFILE", () => {
  it("maps each market mode onto its shared profile, custom onto none", () => {
    expect(MARKET_MODE_PROFILE).toEqual({
      performance: "light",
      balanced: "balanced",
      pro: "pro",
      custom: null,
    });
  });
});

describe("detectMarketAnalysisPreset", () => {
  it("recognises each named profile by interval, analyse-all and cache", () => {
    for (const name of ["light", "balanced", "pro"] as const) {
      const p = MARKET_ANALYSIS_PRESETS[name];
      expect(
        detectMarketAnalysisPreset({
          marketAnalysisInterval: p.marketAnalysisInterval,
          analyzeAllFavorites: p.analyzeAllFavorites,
          marketCacheSize: p.marketCacheSize,
        }),
      ).toBe(name);
    }
  });

  it("reports no profile for a mixed state (the old first-boot shape)", () => {
    // Interval of `light`, cache of `balanced`: what the diverged
    // definitions produced before FEAT-0706.
    expect(
      detectMarketAnalysisPreset({
        marketAnalysisInterval: 300,
        analyzeAllFavorites: false,
        marketCacheSize: 20,
      }),
    ).toBeNull();
  });
});
