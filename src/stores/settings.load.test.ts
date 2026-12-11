// @vitest-environment happy-dom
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
 * Characterisation tests for SettingsManager.load() (FEAT-0197 PR 1). No
 * production code changes here -- these pin current behaviour of the
 * 382-line load() before it gets split, covering the four things the
 * backlog item calls out: legacy-shape tolerance, the one-shot broker
 * migration, secretsReady resolving exactly once on every path, and that a
 * failed decrypt never touches the stored ciphertext.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { SettingsManager } from "./settings.svelte";
import { MARKET_MODE_WIRE_KEY, WINDOW_RULE_DROP_WIRE_KEY } from "./settings/persistenceSchema";
import {
    dismissDroppedWindowRules,
    windowRuleDrops,
} from "../lib/windows/windowRuleDrops.svelte";
import { cryptoService } from "../services/cryptoService";
import { VENUE_DEFAULT_FEE_RATES } from "../lib/constants";
import { MARKET_ANALYSIS_PRESETS } from "../lib/marketAnalysisPresets";
import { defaultSettings } from "./settings/settingsTypes";

vi.mock("$app/env", () => ({
  browser: true,
}));

vi.mock("../services/cryptoService", () => ({
  cryptoService: {
    unlockSession: vi.fn().mockResolvedValue(true),
    lockSession: vi.fn(),
    isUnlocked: vi.fn().mockReturnValue(true),
    encrypt: vi.fn().mockResolvedValue({
      ciphertext: "encrypted",
      iv: "iv",
      salt: "salt",
      method: "AES-GCM",
    }),
    decrypt: vi.fn().mockResolvedValue("decrypted-value"),
    getOrGenerateDeviceKey: vi
      .fn()
      .mockResolvedValue({ algorithm: { name: "PBKDF2" } } as unknown as CryptoKey),
  },
}));

const STORAGE_KEY = "cryptoCalculatorSettings";
const MIGRATION_KEY = "cachy_v0.94_broker_migrated_v2";

const localStorageMock = (() => {
  let store: Record<string, string> = {};
  return {
    getItem: vi.fn((key: string) => store[key] ?? null),
    setItem: vi.fn((key: string, value: string) => {
      store[key] = value;
    }),
    removeItem: vi.fn((key: string) => {
      delete store[key];
    }),
    clear: vi.fn(() => {
      store = {};
    }),
  };
})();

Object.defineProperty(global, "localStorage", { value: localStorageMock });

describe("SettingsManager.load() -- legacy-shape tolerance", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorageMock.clear();
  });

  it("keeps fields present in an older, smaller stored shape instead of falling back to defaults", () => {
    // Ports the trade.svelte.ts regression (BUG-0182): a strict all-or-
    // nothing validator would reject a shape missing fields added since and
    // discard the whole thing. load() merges via spread instead, so this
    // should never happen here -- this test pins that it doesn't.
    localStorageMock.setItem(
      STORAGE_KEY,
      JSON.stringify({
        apiProvider: "bitget",
        openaiApiKey: "sk-legacy-user-key",
        favoriteSymbols: ["BTCUSDT"],
      }),
    );
    localStorageMock.setItem(MIGRATION_KEY, "true");

    const settings = new SettingsManager();

    expect(settings.openaiApiKey).toBe("sk-legacy-user-key");
    expect(settings.apiProvider).toBe("bitget");
    expect(settings.favoriteSymbols).toEqual(["BTCUSDT"]);
    // Fields absent from the legacy blob fall back to current defaults
    // rather than the whole load being discarded.
    expect(settings.showTechnicals).toBe(false);
    expect(settings.showTooltips).toBe(true);
    expect(settings.technicalsCacheTTL).toBe(60);
  });

  it("ignores deprecated showTechnicals* keys on load and omits them from toJSON (BUG-0854)", () => {
    localStorageMock.setItem(
      STORAGE_KEY,
      JSON.stringify({
        apiProvider: "bitget",
        showTechnicals: true,
        showTechnicalsSummary: true,
        showTechnicalsIndicators: false,
        showTechnicalsPivots: true,
      }),
    );
    localStorageMock.setItem(MIGRATION_KEY, "true");

    const settings = new SettingsManager();

    expect(settings.apiProvider).toBe("bitget");
    expect(settings.showTechnicals).toBe(true);
    const serialized = settings.toJSON() as Record<string, unknown>;
    expect("showTechnicalsSummary" in serialized).toBe(false);
    expect("showTechnicalsIndicators" in serialized).toBe(false);
    expect("showTechnicalsPivots" in serialized).toBe(false);
  });

  it("defaults the duck switches to on for an older blob and keeps an explicit off", () => {
    localStorageMock.setItem(
      STORAGE_KEY,
      JSON.stringify({ apiProvider: "bitget" }),
    );
    localStorageMock.setItem(MIGRATION_KEY, "true");

    const legacy = new SettingsManager();
    expect(legacy.showDuck).toBe(true);
    expect(legacy.duckNotifications).toBe(true);
    expect(legacy.duckReactToTrades).toBe(true);

    localStorageMock.setItem(
      STORAGE_KEY,
      JSON.stringify({
        showDuck: false,
        duckNotifications: false,
        duckReactToTrades: false,
      }),
    );
    const explicit = new SettingsManager();
    expect(explicit.showDuck).toBe(false);
    expect(explicit.duckNotifications).toBe(false);
    expect(explicit.duckReactToTrades).toBe(false);
  });

  it("deep-merges nested objects instead of replacing them wholesale", () => {
    // galaxySettings blob predating camPos/galaxyRot -- exactly the case the
    // load() comment above the merge calls out.
    localStorageMock.setItem(
      STORAGE_KEY,
      JSON.stringify({ galaxySettings: { particleCount: 5000 } }),
    );
    localStorageMock.setItem(MIGRATION_KEY, "true");

    const settings = new SettingsManager();

    expect(settings.galaxySettings.particleCount).toBe(5000);
    expect(settings.galaxySettings.camPos).toEqual({ x: 0, y: 2, z: 5 });
  });

  it("falls back to defaults without throwing when the stored blob is not valid JSON", () => {
    localStorageMock.setItem(STORAGE_KEY, "{not json");
    localStorageMock.setItem(MIGRATION_KEY, "true");

    let settings: SettingsManager | undefined;
    expect(() => {
      settings = new SettingsManager();
    }).not.toThrow();
    expect(settings!.apiProvider).toBe("bitunix");
  });
});

describe("SettingsManager.load() -- shipped visual defaults", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorageMock.clear();
  });

  it("ships the trade-flow atmosphere off", () => {
    expect(new SettingsManager().tradeFlowSettings.enableAtmosphere).toBe(false);
  });
});

describe("SettingsManager.load() -- broker migration (cachy_v0.94_broker_migrated_v2)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorageMock.clear();
  });

  it("forces bitunix as the provider on the first load when the migration hasn't run yet", () => {
    localStorageMock.setItem(
      STORAGE_KEY,
      JSON.stringify({ apiProvider: "bitget" }),
    );

    const settings = new SettingsManager();

    expect(settings.apiProvider).toBe("bitunix");
    expect(localStorageMock.getItem(MIGRATION_KEY)).toBe("true");
  });

  it("is idempotent: once the migration flag is set, a stored bitget provider survives subsequent loads", () => {
    localStorageMock.setItem(
      STORAGE_KEY,
      JSON.stringify({ apiProvider: "bitget" }),
    );
    localStorageMock.setItem(MIGRATION_KEY, "true");

    const settings = new SettingsManager();

    expect(settings.apiProvider).toBe("bitget");
  });

  it("resets a legacy 'binance' provider to bitunix regardless of migration state", () => {
    localStorageMock.setItem(
      STORAGE_KEY,
      JSON.stringify({ apiProvider: "binance" }),
    );
    localStorageMock.setItem(MIGRATION_KEY, "true");

    const settings = new SettingsManager();

    expect(settings.apiProvider).toBe("bitunix");
  });
});

describe("SettingsManager.load() -- secretsReady resolves exactly once", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorageMock.clear();
    localStorageMock.setItem(MIGRATION_KEY, "true");
  });

  it("resolves immediately when nothing is stored at all", async () => {
    const settings = new SettingsManager();
    await expect(settings.secretsReady).resolves.toBeUndefined();
  });

  it("resolves immediately when the stored shape has no encrypted secrets", async () => {
    localStorageMock.setItem(
      STORAGE_KEY,
      JSON.stringify({ apiProvider: "bitunix" }),
    );

    const settings = new SettingsManager();
    await expect(settings.secretsReady).resolves.toBeUndefined();
  });

  it("resolves after background decryption completes in obfuscation mode (no master password)", async () => {
    localStorageMock.setItem(
      STORAGE_KEY,
      JSON.stringify({
        encryptedSecrets: {
          openaiApiKey: { ciphertext: "c", iv: "i", salt: "s", method: "AES-GCM" },
        },
      }),
    );
    vi.mocked(cryptoService.decrypt).mockResolvedValue("sk-decrypted");

    const settings = new SettingsManager();
    await settings.secretsReady;

    expect(settings.openaiApiKey).toBe("sk-decrypted");
    expect(settings.decryptionFailures).toBe(0);
  });

  it("resolves even when every secret fails to decrypt", async () => {
    localStorageMock.setItem(
      STORAGE_KEY,
      JSON.stringify({
        encryptedSecrets: {
          openaiApiKey: { ciphertext: "c", iv: "i", salt: "s", method: "AES-GCM" },
        },
      }),
    );
    vi.mocked(cryptoService.decrypt).mockRejectedValue(new Error("bad key"));

    const settings = new SettingsManager();
    await settings.secretsReady;

    expect(settings.decryptionFailures).toBe(1);
  });

  it("resolves even when getting the device key itself throws, not just an individual decrypt", async () => {
    localStorageMock.setItem(
      STORAGE_KEY,
      JSON.stringify({
        encryptedSecrets: {
          openaiApiKey: { ciphertext: "c", iv: "i", salt: "s", method: "AES-GCM" },
        },
      }),
    );
    vi.mocked(cryptoService.getOrGenerateDeviceKey).mockRejectedValue(
      new Error("IndexedDB unavailable"),
    );

    const settings = new SettingsManager();
    await settings.secretsReady;

    expect(settings.decryptionFailures).toBeGreaterThan(0);
  });

  it("does not create a second promise when a same-tab reload calls load() again", async () => {
    // secretsReady is created once in the constructor and never recreated,
    // so the 'storage' listener's re-invocation of load() on cross-tab
    // updates cannot make it resolve "a second time" -- there is
    // structurally only one Promise identity to observe. This pins that
    // identity and that a second load() still leaves it resolved.
    const settings = new SettingsManager();
    await settings.secretsReady;
    const before = settings.secretsReady;

    localStorageMock.setItem(
      STORAGE_KEY,
      JSON.stringify({ apiProvider: "bitget" }),
    );
    (settings as unknown as { load(): void }).load();

    expect(settings.secretsReady).toBe(before);
    await expect(settings.secretsReady).resolves.toBeUndefined();
  });
});

describe("SettingsManager.load() -- device key loss detection", () => {
  const canaryBlob = { ciphertext: "canary-c", iv: "i", salt: "s", method: "AES-GCM" as const };

  beforeEach(() => {
    vi.clearAllMocks();
    localStorageMock.clear();
    localStorageMock.setItem(MIGRATION_KEY, "true");
    // Earlier describes leave rejected implementations behind
    // (clearAllMocks keeps them), so restore the happy path here.
    vi.mocked(cryptoService.getOrGenerateDeviceKey).mockReset().mockResolvedValue(
      { algorithm: { name: "PBKDF2" } } as unknown as CryptoKey,
    );
    vi.mocked(cryptoService.decrypt).mockReset();
  });

  it("flags deviceKeyLost when the canary fails to decrypt alongside the secrets", async () => {
    localStorageMock.setItem(
      STORAGE_KEY,
      JSON.stringify({
        encryptedSecrets: {
          openaiApiKey: { ciphertext: "c", iv: "i", salt: "s", method: "AES-GCM" },
          _deviceKeyCanary: canaryBlob,
        },
      }),
    );
    vi.mocked(cryptoService.decrypt).mockRejectedValue(new Error("OperationError"));

    const settings = new SettingsManager();
    await settings.secretsReady;

    expect(settings.deviceKeyLost).toBe(true);
    expect(settings.decryptionFailures).toBeGreaterThan(0);
  });

  it("keeps deviceKeyLost false when the canary still decrypts", async () => {
    localStorageMock.setItem(
      STORAGE_KEY,
      JSON.stringify({
        encryptedSecrets: {
          openaiApiKey: { ciphertext: "c", iv: "i", salt: "s", method: "AES-GCM" },
          _deviceKeyCanary: canaryBlob,
        },
      }),
    );
    vi.mocked(cryptoService.decrypt).mockResolvedValue("decrypted-value");

    const settings = new SettingsManager();
    await settings.secretsReady;

    expect(settings.deviceKeyLost).toBe(false);
    expect(settings.decryptionFailures).toBe(0);
  });

  it("does not flag deviceKeyLost for legacy data without a canary, even on failures", async () => {
    localStorageMock.setItem(
      STORAGE_KEY,
      JSON.stringify({
        encryptedSecrets: {
          openaiApiKey: { ciphertext: "c", iv: "i", salt: "s", method: "AES-GCM" },
        },
      }),
    );
    vi.mocked(cryptoService.decrypt).mockRejectedValue(new Error("bad key"));

    const settings = new SettingsManager();
    await settings.secretsReady;

    expect(settings.decryptionFailures).toBeGreaterThan(0);
    expect(settings.deviceKeyLost).toBe(false);
  });
});

describe("SettingsManager.load() -- a failed decrypt never touches the stored ciphertext", () => {
  const originalBlob = {
    ciphertext: "original-ciphertext",
    iv: "i",
    salt: "s",
    method: "AES-GCM" as const,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    localStorageMock.clear();
    localStorageMock.setItem(MIGRATION_KEY, "true");
    localStorageMock.setItem(
      STORAGE_KEY,
      JSON.stringify({ encryptedSecrets: { openaiApiKey: originalBlob } }),
    );
    vi.mocked(cryptoService.decrypt).mockRejectedValue(new Error("bad key"));
  });

  it("keeps the original encrypted blob in memory, and leaves the plain field empty", async () => {
    const settings = new SettingsManager();
    await settings.secretsReady;

    expect(settings.encryptedSecrets?.openaiApiKey).toEqual(originalBlob);
    expect(settings.openaiApiKey).toBe("");
  });

  it("re-serializes the untouched ciphertext rather than dropping or overwriting it", async () => {
    const settings = new SettingsManager();
    await settings.secretsReady;

    const json = settings.toJSON();
    expect(json.encryptedSecrets?.openaiApiKey).toEqual(originalBlob);
  });
});

describe("SettingsManager -- showTooltips setting", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorageMock.clear();
    localStorageMock.setItem(MIGRATION_KEY, "true");
  });

  it("defaults showTooltips to true", () => {
    const settings = new SettingsManager();
    expect(settings.showTooltips).toBe(true);
    expect(settings.toJSON().showTooltips).toBe(true);
  });

  it("loads showTooltips = false from storage and roundtrips toJSON", () => {
    localStorageMock.setItem(
      STORAGE_KEY,
      JSON.stringify({ showTooltips: false }),
    );

    const settings = new SettingsManager();
    expect(settings.showTooltips).toBe(false);
    expect(settings.toJSON().showTooltips).toBe(false);
  });
});

describe("SettingsManager -- technicalsFullHeight setting", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorageMock.clear();
    localStorageMock.setItem(MIGRATION_KEY, "true");
  });

  it("defaults technicalsFullHeight to false", () => {
    const settings = new SettingsManager();
    expect(settings.technicalsFullHeight).toBe(false);
    expect(settings.toJSON().technicalsFullHeight).toBe(false);
  });

  it("loads technicalsFullHeight = true from storage and roundtrips toJSON", () => {
    localStorageMock.setItem(
      STORAGE_KEY,
      JSON.stringify({ technicalsFullHeight: true }),
    );

    const settings = new SettingsManager();
    expect(settings.technicalsFullHeight).toBe(true);
    expect(settings.toJSON().technicalsFullHeight).toBe(true);
  });
});

describe("SettingsManager feeRates (FEAT-0253) -- defaults, merge, serialize", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorageMock.clear();
    localStorageMock.setItem(MIGRATION_KEY, "true");
  });

  it("defaults feeRates to the venue defaults, cloned out of the constant", () => {
    const settings = new SettingsManager();

    expect(settings.feeRates).toEqual(VENUE_DEFAULT_FEE_RATES);
    // The $state proxy must not alias the module constant: editing a rate in
    // the Settings UI must not rewrite the default.
    expect(settings.feeRates.bitunix).not.toBe(VENUE_DEFAULT_FEE_RATES.bitunix);
  });

  it("does not mutate VENUE_DEFAULT_FEE_RATES when a rate is edited", () => {
    // B1 regression: the B1 review finding claimed the shallow clone shares
    // the constant's inner objects. The $state initializer already spreads
    // per-venue copies, and defaultSettings.feeRates does too — so editing a
    // rate must leave the documented defaults untouched.
    const settings = new SettingsManager();
    settings.feeRates.bitunix.maker = "0.0050";

    expect(VENUE_DEFAULT_FEE_RATES.bitunix).toEqual({
      maker: "0.0140",
      taker: "0.0420",
    });
    expect(VENUE_DEFAULT_FEE_RATES.bitget).toEqual({
      maker: "0.0140",
      taker: "0.0420",
    });
  });

  it("merges a partial stored blob, filling the missing venue from defaults", () => {
    localStorageMock.setItem(
      STORAGE_KEY,
      JSON.stringify({
        feeRates: { bitunix: { maker: "0.0100", taker: "0.0200" } },
      }),
    );

    const settings = new SettingsManager();

    expect(settings.feeRates.bitunix).toEqual({
      maker: "0.0100",
      taker: "0.0200",
    });
    expect(settings.feeRates.bitget).toEqual(VENUE_DEFAULT_FEE_RATES.bitget);
  });

  it("roundtrips edited feeRates through toJSON", () => {
    const settings = new SettingsManager();
    settings.feeRates.bitunix.maker = "0.0050";

    expect(settings.toJSON().feeRates.bitunix).toEqual({
      maker: "0.0050",
      taker: "0.0420",
    });
  });
});

describe("SettingsManager.load() -- AI action permissions (BUG-0472)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorageMock.clear();
  });

  it("roundtrips aiAllowedActions through storage and toJSON", () => {
    localStorageMock.setItem(
      STORAGE_KEY,
      JSON.stringify({ aiAllowedActions: ["setNotes", "setLeverage"] }),
    );
    localStorageMock.setItem(MIGRATION_KEY, "true");

    const settings = new SettingsManager();

    // Catalog order, not storage order.
    expect(settings.aiAllowedActions).toEqual(["setLeverage", "setNotes"]);
    expect(settings.toJSON().aiAllowedActions).toEqual([
      "setLeverage",
      "setNotes",
    ]);
  });

  it("drops unknown action ids from storage", () => {
    localStorageMock.setItem(
      STORAGE_KEY,
      JSON.stringify({ aiAllowedActions: ["setSymbol", "setLeverage"] }),
    );
    localStorageMock.setItem(MIGRATION_KEY, "true");

    const settings = new SettingsManager();

    expect(settings.aiAllowedActions).toEqual(["setLeverage"]);
  });

  it("falls back to the default permission set when storage predates the field", () => {
    localStorageMock.setItem(
      STORAGE_KEY,
      JSON.stringify({ aiConfirmActions: false }),
    );
    localStorageMock.setItem(MIGRATION_KEY, "true");

    const settings = new SettingsManager();

    expect(settings.aiAllowedActions).toContain("setEntryPrice");
    expect(settings.aiAllowedActions).toContain("setNotes");
    expect(settings.aiAllowedActions).not.toContain("setLeverage");
  });
});

// BUG-0652. The persistence contract test compares key *names* in toJSON();
// these two cover the other half, the load-time merge, which is a hand-
// maintained parallel copy of that key set and had no guard of its own.
describe("SettingsManager -- BUG-0652 roundtrips", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorageMock.clear();
    localStorageMock.setItem(MIGRATION_KEY, "true");
  });

  it("defaults rssFilterBySymbol to false", () => {
    const settings = new SettingsManager();
    expect(settings.rssFilterBySymbol).toBe(false);
  });

  it("loads rssFilterBySymbol = true and roundtrips toJSON", () => {
    // A bare `= merged.rssFilterBySymbol` would leave this false.
    localStorageMock.setItem(
      STORAGE_KEY,
      JSON.stringify({ rssFilterBySymbol: true }),
    );

    const settings = new SettingsManager();
    expect(settings.rssFilterBySymbol).toBe(true);
    expect(settings.toJSON().rssFilterBySymbol).toBe(true);
  });

  it("defaults pnlViewMode to value", () => {
    const settings = new SettingsManager();
    expect(settings.pnlViewMode).toBe("value");
  });

  it("falls back to value when storage predates pnlViewMode", () => {
    // The bare assignment this replaces left the field undefined here, which
    // two components then wrote to.
    localStorageMock.setItem(STORAGE_KEY, JSON.stringify({ showTooltips: true }));

    const settings = new SettingsManager();
    expect(settings.pnlViewMode).toBe("value");
  });

  it("loads a stored pnlViewMode and roundtrips toJSON", () => {
    localStorageMock.setItem(
      STORAGE_KEY,
      JSON.stringify({ pnlViewMode: "percent" }),
    );

    const settings = new SettingsManager();
    expect(settings.pnlViewMode).toBe("percent");
    expect(settings.toJSON().pnlViewMode).toBe("percent");
  });

  // BUG-0653, the load side. All three are declared in `defaultSettings`, read
  // by `toJSON()` and written by `CalculationSettings.svelte` -- and none of
  // them was assigned by the load path, so a user's change was written on
  // every save and reverted to the default on the next reload.
  //
  // The stored values are chosen so that they cannot coincide with the
  // defaults. Restoring a field to the value it already had proves nothing.
  it.each([
    ["marketAnalysisInterval", 12345],
    ["pauseAnalysisOnBlur", false],
    ["analysisTimeframes", ["SENTINEL"]],
  ])("loads a stored %s and roundtrips toJSON", (key, stored) => {
    localStorageMock.setItem(STORAGE_KEY, JSON.stringify({ [key]: stored }));

    const settings = new SettingsManager() as unknown as Record<string, unknown>;
    expect(settings[key]).toEqual(stored);
    expect(
      (settings.toJSON() as unknown as Record<string, unknown>)[key],
    ).toEqual(stored);
  });

  it("restores marketMode without firing the setter (ADR-0024 core move)", () => {
    // Regression: `marketMode` load bypasses the setter on purpose
    // (`loadCustomValue` writes `_marketMode` directly so `applyMarketMode`
    // does not overwrite the six profile fields on boot). After the core
    // move that key must land in the sub-store — an inert own property on
    // the manager would silently reset the mode on every reload.
    localStorageMock.setItem(
      STORAGE_KEY,
      JSON.stringify({
        marketMode: "performance",
        // Outside every profile (FEAT-0706): the `light` interval is 300,
        // so only a value no profile holds proves the setter never ran.
        marketAnalysisInterval: 12345,
      }),
    );

    const settings = new SettingsManager();
    expect(settings.marketMode).toBe("performance");
    // The setter would have forced the `light` profile — the stored
    // values must survive instead.
    expect(settings.marketAnalysisInterval).toBe(12345);
    expect(settings.toJSON().marketMode).toBe("performance");
    // The wire key must not materialize as an own property: the getter
    // would never read it, and the mode would reset on every reload.
    expect(MARKET_MODE_WIRE_KEY in settings).toBe(false);
    settings.destroy();
  });

  // FEAT-0706: the marketMode setter writes exactly the shared profile its
  // mode maps to — all six fields, from the one table the Calculation
  // panel reads. `showMarketActivity` stays a mode-only display toggle.
  it("writes the shared profile for each market mode", () => {
    const settings = new SettingsManager();
    const expectProfile = (name: "light" | "balanced" | "pro") => {
      const p = MARKET_ANALYSIS_PRESETS[name];
      expect(settings.marketAnalysisInterval).toBe(p.marketAnalysisInterval);
      expect(settings.pauseAnalysisOnBlur).toBe(p.pauseAnalysisOnBlur);
      expect(settings.analyzeAllFavorites).toBe(p.analyzeAllFavorites);
      expect(settings.marketCacheSize).toBe(p.marketCacheSize);
      expect(settings.enableNewsAnalysis).toBe(p.enableNewsAnalysis);
      expect(settings.analysisTimeframes).toEqual([...p.analysisTimeframes]);
    };

    // A fresh manager already holds the shipped (balanced) defaults.
    expectProfile("balanced");

    settings.marketMode = "performance";
    expectProfile("light");
    expect(settings.showMarketActivity).toBe(false);

    settings.marketMode = "pro";
    expectProfile("pro");
    expect(settings.showMarketActivity).toBe(true);

    settings.marketMode = "balanced";
    expectProfile("balanced");
    expect(settings.showMarketActivity).toBe(true);

    // `custom` maps to no profile: the fields stay exactly as they were.
    settings.marketMode = "custom";
    expectProfile("balanced");
    settings.destroy();
  });

  // FEAT-0706 consequence for existing users: stored values load with
  // `coalesce`, so a stored profile keeps winning over the aligned defaults.
  // The sentinels are deliberately unreachable by any profile, or the test
  // would be green even if the load path dropped the stored value and fell
  // back to the default (the pre-change defaults are 20 / ["1h", "4h"]).
  it("keeps stored values over the aligned defaults", () => {
    localStorageMock.setItem(
      STORAGE_KEY,
      JSON.stringify({
        technicalsCacheSize: 23,
        analysisTimeframes: ["1d"],
      }),
    );

    const settings = new SettingsManager();
    expect(settings.technicalsCacheSize).toBe(23);
    expect(settings.analysisTimeframes).toEqual(["1d"]);
    expect(settings.technicalsCacheSize).not.toBe(
      defaultSettings.technicalsCacheSize,
    );
    expect(settings.analysisTimeframes).not.toEqual(
      defaultSettings.analysisTimeframes,
    );
    settings.destroy();
  });

  it("routes a discarded window rule into the drop notice, not onto the manager", () => {
    // FEAT-0771 — the notice is fed through the load path's wire key. Writing
    // `_windowRuleDrops` onto the manager instead would pass a value check
    // here while the editor showed nothing.
    dismissDroppedWindowRules();
    localStorageMock.setItem(
      STORAGE_KEY,
      JSON.stringify({
        windowRules: [
          { windowType: "guide", enabled: true },
          { windowType: "journal", enabled: true, x: 40 },
        ],
      }),
    );

    const settings = new SettingsManager();

    expect(settings.windowRules).toEqual([
      { windowType: "journal", enabled: true, x: 40 },
    ]);
    expect(windowRuleDrops.types).toEqual(["guide"]);
    expect(windowRuleDrops.count).toBe(1);
    expect(WINDOW_RULE_DROP_WIRE_KEY in settings).toBe(false);
    settings.destroy();
    dismissDroppedWindowRules();
  });

  it("leaves the drop notice empty when every stored rule still applies", () => {
    dismissDroppedWindowRules();
    localStorageMock.setItem(
      STORAGE_KEY,
      JSON.stringify({ windowRules: [{ windowType: "journal", enabled: true }] }),
    );

    const settings = new SettingsManager();

    expect(windowRuleDrops.types).toEqual([]);
    expect(windowRuleDrops.count).toBe(0);
    settings.destroy();
  });
});
