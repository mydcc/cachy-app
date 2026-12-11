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

import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { VENUE_DEFAULT_FEE_RATES } from "../../lib/constants";
import { defaultSettings, SETTINGS_KEYS } from "../settings.svelte";
import {
    applySchemaField,
    LOAD_BODY_KEYS,
    LOAD_SECRET_KEYS,
    loadCustomValue,
    loadSchemaEntries,
    MARKET_MODE_WIRE_KEY,
    WINDOW_RULE_DROP_WIRE_KEY,
    mergeBurnChannels,
    mergeFeeRates,
    mergeGalaxySettings,
    mergeTradeFlowSettings,
    normalizeStoredPriceScaleMode,
    PERSISTENCE_SCHEMA,
    saveCustomValue,
    type FieldSchema,
    type LoadTarget,
    type SaveSource,
} from "./persistenceSchema";
import { stripNonCode } from "./sourceScan";
import type { Settings } from "./settingsTypes";

/**
 * Storage/encryption keys `toJSON()` emits that are not user settings.
 * Mirrors `NOT_A_SETTING` in `settings.persistenceContract.test.ts` — the
 * save schema must cover exactly `SETTINGS_KEYS` plus these five.
 */
const NOT_A_SETTING = [
    "credentialSchemaVersion",
    "encryptedAccountKeys",
    "encryptedSecrets",
    "encryptedProviderConfigs",
    "isEncrypted",
];

function saveSource(overrides: Partial<Record<string, unknown>> = {}): SaveSource {
    return {
        read: ((key: string) => overrides[key]) as SaveSource["read"],
        snapshot: <T>(value: T): T => value,
        entitlement: { isPro: false, isProLicenseActive: false },
    };
}

function loadTarget(): LoadTarget & { values: Record<string, unknown> } {
    const values: Record<string, unknown> = {};
    return {
        values,
        set: (key: string, value: unknown) => {
            values[key] = value;
        },
        entitlement: { isPro: false, isProLicenseActive: false },
    };
}

describe("persistence schema exactness", () => {
    it("cannot be mutated at runtime, so one key table really is the source", () => {
        // `readonly` is compile-time only. Both directions of the round trip
        // iterate this array, so a push at runtime would silently split it in
        // two — the exact failure the schema table exists to prevent.
        expect(() => {
            (PERSISTENCE_SCHEMA as unknown as unknown[]).push({
                key: "smuggled",
                save: "direct",
                load: "coalesce",
                section: "core",
            });
        }).toThrow(TypeError);
        expect(Object.isFrozen(PERSISTENCE_SCHEMA)).toBe(true);
        expect(Object.isFrozen(PERSISTENCE_SCHEMA[0])).toBe(true);
        // Every row, not just the first: a partial freeze (all but one row)
        // would pass the assertions above while leaving a writable hole.
        expect(PERSISTENCE_SCHEMA.every(Object.isFrozen)).toBe(true);
        // The sibling key tables live under the same threat model (a runtime
        // push silently splitting a contract), so they carry the same lock.
        expect(Object.isFrozen(LOAD_BODY_KEYS)).toBe(true);
        expect(Object.isFrozen(LOAD_SECRET_KEYS)).toBe(true);
        expect(PERSISTENCE_SCHEMA.map((f) => f.key)).not.toContain("smuggled");
    });

    it("covers every declared setting on save, plus the five storage keys", () => {
        // Arrange
        const saveKeys = PERSISTENCE_SCHEMA.map((field) => field.key).sort();
        const expected = [...SETTINGS_KEYS, ...NOT_A_SETTING].sort();

        // Assert — a row missing here is silent data loss on the next save.
        expect(saveKeys).toEqual(expected);
    });

    it("covers every declared setting on load except the three load() owns", () => {
        // Arrange
        const loadKeys = PERSISTENCE_SCHEMA.filter((field) => field.load !== null)
            .map((field) => field.key)
            .sort();
        const expected = SETTINGS_KEYS.filter(
            (key) => !(LOAD_BODY_KEYS as readonly string[]).includes(key),
        ).sort();

        // Assert — a row missing here reverts the user's change on reload.
        expect(loadKeys).toEqual(expected);
    });

    it("lists each key once, with a section for every load entry", () => {
        // Arrange
        const keys = PERSISTENCE_SCHEMA.map((field) => field.key);

        // Assert
        expect(new Set(keys).size).toBe(keys.length);
        for (const field of PERSISTENCE_SCHEMA) {
            if (field.load !== null) {
                expect(field.section).toMatch(/^(core|display)$/);
            }
        }
    });

    it("clones every object-valued default at init instead of aliasing it", () => {
        // Arrange — scalars cannot alias, so only object (and array) keys
        // can hand live state a reference into `defaultSettings`.
        const objectKeys = (Object.keys(defaultSettings) as (keyof Settings)[]).filter(
            (key) => {
                const value: unknown = defaultSettings[key];
                return typeof value === "object" && value !== null;
            },
        );
        const managerSource = readFileSync(
            fileURLToPath(new URL("../settings.svelte.ts", import.meta.url)),
            "utf8",
        );
        // Display- and core-section fields live in their sub-stores (ADR-0024
        // decision 2): scan all three homes, since an init in any place
        // must clone.
        const displaySource = readFileSync(
            fileURLToPath(new URL("./display.svelte.ts", import.meta.url)),
            "utf8",
        );
        const coreSource = readFileSync(
            fileURLToPath(new URL("./core.svelte.ts", import.meta.url)),
            "utf8",
        );
        // Comments are blanked before the scan. The first version of this test
        // matched the raw source, and `[^;]*` happily spanned a comment — so
        // both of these passed while stating the opposite of the guard:
        //
        //   favoriteSymbols = $state(
        //     // structuredClone here once Svelte proxies tolerate it
        //     defaultSettings.favoriteSymbols,
        //   );
        //
        //   logSettings = $state<Record<string, unknown>>({
        //     // structuredClone is not needed for scalars
        //     ...defaultSettings.logSettings,
        //   });
        //
        // The second is the nested-aliasing defect `mergeGalaxySettings` was
        // written to fix. A scanner that trusts a lexical token across a
        // comment is the shape of bug this repo has already paid for once (an
        // apostrophe in a comment silently dropped nine write sites).
        const code = stripNonCode(managerSource + "\n" + displaySource + "\n" + coreSource);

        // Assert — every object-valued init wraps the default in
        // structuredClone, *as the argument* rather than as a word that
        // happens to appear somewhere in the statement. A new object setting
        // without the clone fails here before its first in-place edit can
        // rewrite the default.
        expect(objectKeys.length).toBeGreaterThan(0);
        for (const key of objectKeys) {
            const init =
                code.match(new RegExp(`\\b${key} = \\$state[^;]*;`))?.[0] ?? "";
            expect(
                init,
                `${key} init hands live state the live default object — wrap it in structuredClone`,
            ).toMatch(/=\s*\$state[^(]*\(\s*structuredClone\(/);
        }
    });

    it("routes core and display entries to their apply driver", () => {
        // Assert — the drivers iterate these lists; a row on no list runs nowhere.
        expect(loadSchemaEntries("core").length).toBeGreaterThan(0);
        expect(loadSchemaEntries("display").length).toBeGreaterThan(0);
        const routed = new Set([
            ...loadSchemaEntries("core"),
            ...loadSchemaEntries("display"),
        ]);
        const expected = new Set(
            PERSISTENCE_SCHEMA.filter((field) => field.load !== null),
        );
        expect(routed).toEqual(expected);
    });

    it("inventories every or-mode key, so a new one cannot silently alias the default", () => {
        // Arrange — `stored || defaults[key]` hands an object-valued key the
        // live default on a storage miss. Scalars cannot alias, so only the
        // object keys need an owner; but every or-key at all is an explicit
        // decision recorded here, or the next "fix" diverges save from load.
        const orKeys = PERSISTENCE_SCHEMA.filter((field) => field.load === "or").map(
            (field) => field.key,
        );
        const objectOrKeys = orKeys
            .filter((key) => {
                const value: unknown = defaultSettings[key];
                return typeof value === "object" && value !== null;
            })
            .sort();

        // Assert
        expect(objectOrKeys).toEqual([
            "customRssFeeds",
            "discordChannels",
            "logSettings",
            "rssPresets",
        ]);
        expect([...orKeys].sort()).toEqual([
            "ambientToplineIntensity",
            "ambientToplineMode",
            "cryptoPanicFilter",
            "cryptoPanicPlan",
            "customRssFeeds",
            "discordChannels",
            "fontFamily",
            "heatmapMode",
            "logSettings",
            "newsOpenBehavior",
            "ollamaBaseUrl",
            "repairTimeframe",
            "rssPresets",
        ]);
    });

    it("has a working custom saver and loader for every custom row", () => {
        // Arrange
        const target = loadTarget();
        const merged = { burnChannels: true } as Settings;
        const defaults = {
            burnChannels: false,
            galaxySettings: {},
            tradeFlowSettings: { galaxyFlow: {} },
            fireConfig: {},
        } as unknown as Settings;
        const store: Record<string, unknown> = { accounts: [], userProviders: [] };

        // Act + Assert — every custom row dispatches without throwing.
        //
        // This proves a `case` label exists and nothing more: the custom arms
        // only ever throw from their `default:`, so a row mutated to compute
        // something else entirely still passes here. The load side is pinned by
        // value in the tests below; the save side by the redaction test.
        for (const field of PERSISTENCE_SCHEMA) {
            if (field.save === "custom") {
                expect(() =>
                    saveCustomValue(field.key, saveSource(store)),
                ).not.toThrow();
            }
            if (field.load === "custom") {
                expect(() =>
                    loadCustomValue(field.key, target, merged, defaults, undefined),
                ).not.toThrow();
            }
        }
    });

    it("emits the marketMode wire key the manager routes into core, never through the setter", () => {
        // Arrange
        const target = loadTarget();
        const merged = { marketMode: "advanced" } as unknown as Settings;
        const defaults = { marketMode: "simple" } as unknown as Settings;

        // Act
        loadCustomValue("marketMode", target, merged, defaults, undefined);

        // Assert — `MARKET_MODE_WIRE_KEY` on purpose. `load()` must not fire
        // the `marketMode` setter, because that setter calls
        // `applyMarketMode`, which overwrites `marketAnalysisInterval`,
        // `pauseAnalysisOnBlur`, `marketCacheSize`, `enableNewsAnalysis`,
        // `analyzeAllFavorites` and `analysisTimeframes` with profile-level
        // values on every load. The manager's
        // `LoadTarget.set` routes the wire key into the core sub-store;
        // writing the public name instead keeps this file green while those
        // four fields are silently reset each boot.
        expect(target.values[MARKET_MODE_WIRE_KEY]).toBe("advanced");
        expect(target.values).not.toHaveProperty("marketMode");
    });

    it("loads entitlement onto the entitlement store, not as a Settings field", () => {
        // Arrange
        const merged = {
            isPro: true,
            isProLicenseActive: true,
        } as unknown as Settings;
        const defaults = {
            isPro: false,
            isProLicenseActive: false,
        } as unknown as Settings;

        // Act — one shared target, as production does (`applySchemaLoad`
        // reuses a single `LoadTarget` across all fields).
        const shared = loadTarget();
        loadCustomValue("isPro", shared, merged, defaults, undefined);
        loadCustomValue("isProLicenseActive", shared, merged, defaults, undefined);

        // Assert — `SettingsManager` has no `isPro` field; it lives on
        // `this.entitlement`. A `target.set("isPro", …)` here would create an
        // inert own property that nothing reads, resetting the entitlement on
        // every reload while both this file and the contract test stay green.
        // Separate targets would hide one key clobbering the other.
        expect(shared.entitlement).toEqual({ isPro: true, isProLicenseActive: true });
        expect(shared.values).toEqual({});
    });

    it("redacts credentials on the accounts save row whatever the source holds", () => {
        // Arrange — a live profile with real keys on both venues, as BUG-0280
        // describes. The bitget account carries a passphrase: `redactAccounts`
        // keys its blanking off `account.exchange` (`blankKeysFor`), and a
        // fixture without `exchange` always takes the non-bitget branch —
        // which cannot tell "passphrase blanked" from "passphrase leaked".
        const live = [
            {
                id: "bitunix-main",
                name: "Main",
                exchange: "bitunix",
                keys: { key: "sk-test-bitunix-key", secret: "sk-test-bitunix-secret" },
            },
            {
                id: "bitget-main",
                name: "Secondary",
                exchange: "bitget",
                keys: {
                    key: "sk-test-bitget-key",
                    secret: "sk-test-bitget-secret",
                    passphrase: "sk-test-bitget-passphrase",
                },
            },
        ];
        const before = structuredClone(live);

        // Act
        const saved = saveCustomValue("accounts", saveSource({ accounts: live })) as {
            id: string;
            name: string;
            exchange: string;
            keys: Record<string, string>;
        }[];

        // Assert — the placeholders are what reaches localStorage; the real
        // material must not appear anywhere in the serialized payload.
        const serialized = JSON.stringify(saved);
        for (const secret of [
            "sk-test-bitunix-key",
            "sk-test-bitunix-secret",
            "sk-test-bitget-key",
            "sk-test-bitget-secret",
            "sk-test-bitget-passphrase",
        ]) {
            expect(serialized).not.toContain(secret);
        }
        // Identity survives, credentials do not — and the bitget shape keeps
        // its `passphrase: ""` slot (dropping the key would change the
        // persisted shape, which a restore notices long after the change).
        expect(saved[0]).toEqual({
            id: "bitunix-main",
            name: "Main",
            exchange: "bitunix",
            keys: { key: "", secret: "" },
        });
        expect(saved[1]).toEqual({
            id: "bitget-main",
            name: "Secondary",
            exchange: "bitget",
            keys: { key: "", secret: "", passphrase: "" },
        });
        // The live profile is untouched: the redactor returns new objects,
        // and the only thing protecting live keys in production is the
        // snapshot copy one layer up — this pins the purity half of that.
        expect(live).toEqual(before);
    });

    it("redacts provider keys on the userProviders save row", () => {
        // Arrange
        const live = [
            {
                id: "p1",
                label: "Custom",
                flavor: "openai-chat",
                baseUrl: "https://example.invalid",
                model: "m",
                apiKey: "sk-test-provider-secret",
                allowServerRelay: false,
                // A field the redactor does not know: under a spread it would
                // ride into the persisted payload untouched. `redactAccounts`
                // rebuilds field-by-field and is immune to this class; the
                // provider redactor must be held to the same shape.
                clientSecret: "sk-test-probe-secret",
            },
        ];
        const before = structuredClone(live);

        // Act
        const saved = saveCustomValue(
            "userProviders",
            saveSource({ userProviders: live }),
        );

        // Assert — neither the known credential nor the unknown extra field
        // survives serialization, and the live profile is untouched.
        const serialized = JSON.stringify(saved);
        expect(serialized).not.toContain("sk-test-provider-secret");
        expect(serialized).not.toContain("sk-test-probe-secret");
        expect(saved).toEqual([
            {
                id: "p1",
                label: "Custom",
                flavor: "openai-chat",
                baseUrl: "https://example.invalid",
                model: "m",
                apiKey: "",
                allowServerRelay: false,
            },
        ]);
        expect(live).toEqual(before);
    });
});

describe("persistence schema mergers", () => {
    it("merges fee rates per venue without sharing the module defaults", () => {
        // Arrange — storage predating FEAT-0253 has no feeRates at all.

        // Act
        const merged = mergeFeeRates({ bitunix: { maker: "0.01", taker: "0.02" } } as Settings["feeRates"]);

        // Assert
        expect(merged.bitunix).toEqual({ maker: "0.01", taker: "0.02" });
        expect(merged.bitget).toEqual(VENUE_DEFAULT_FEE_RATES.bitget);
        expect(merged.bitunix).not.toBe(VENUE_DEFAULT_FEE_RATES.bitunix);
        expect(mergeFeeRates(undefined).bitunix).toEqual(VENUE_DEFAULT_FEE_RATES.bitunix);
    });

    it("deep-merges trade-flow settings so sliders cannot reach the defaults", () => {
        // Arrange
        const defaults = {
            speed: 1,
            galaxyFlow: { spin: 2 },
        } as unknown as Settings["tradeFlowSettings"];

        // Act
        const merged = mergeTradeFlowSettings({ speed: 9 } as Partial<Settings["tradeFlowSettings"]>, defaults);

        // Assert
        expect(merged.speed).toBe(9);
        expect(merged.galaxyFlow).toEqual({ spin: 2 });
        merged.galaxyFlow.spin = 99;
        expect(defaults.galaxyFlow.spin).toBe(2);
    });

    it("merges galaxy settings over the defaults", () => {
        // Arrange
        const defaults = { branches: 3, spin: 1 } as unknown as Settings["galaxySettings"];

        // Act + Assert
        expect(mergeGalaxySettings({ branches: 9 } as Partial<Settings["galaxySettings"]>, defaults)).toEqual({
            branches: 9,
            spin: 1,
        });
    });

    it("deep-copies galaxy settings so camera moves cannot reach the defaults", () => {
        // Arrange — a storage miss leaves the nested default objects in place.
        const defaults = {
            branches: 3,
            camPos: { x: 0, y: 2, z: 5 },
            galaxyRot: { x: 0, y: 0, z: 0 },
        } as unknown as Settings["galaxySettings"];

        // Act
        const merged = mergeGalaxySettings(undefined, defaults);
        merged.camPos.x = 999;
        merged.galaxyRot.y = 999;

        // Assert
        expect(merged.camPos).not.toBe(defaults.camPos);
        expect(defaults.camPos.x).toBe(0);
        expect(defaults.galaxyRot.y).toBe(0);
    });

    it("deep-copies galaxy settings on the stored path too, not just the miss", () => {
        // Arrange — the clone wraps the merged result, so a stored blob with
        // its own nested objects is detached the same way. A regression that
        // cloned only the miss path (`stored ? {...} : structuredClone(...)`)
        // would keep this green while reintroducing the alias on every load.
        const defaults = {
            branches: 3,
            camPos: { x: 0, y: 2, z: 5 },
            galaxyRot: { x: 0, y: 0, z: 0 },
        } as unknown as Settings["galaxySettings"];
        const stored = {
            branches: 9,
            camPos: { x: 1, y: 1, z: 1 },
        } as unknown as Partial<Settings["galaxySettings"]>;

        // Act
        const merged = mergeGalaxySettings(stored, defaults);
        merged.camPos.x = 999;

        // Assert
        expect(merged.branches).toBe(9);
        expect(merged.camPos).not.toBe(stored.camPos);
        expect(merged.camPos).not.toBe(defaults.camPos);
        expect(stored.camPos.x).toBe(1);
        expect(defaults.camPos.x).toBe(0);
    });

    it("folds legacy price-scale modes back to the default", () => {
        // Assert
        expect(normalizeStoredPriceScaleMode("linear", "log")).toBe("linear");
        expect(normalizeStoredPriceScaleMode("log", "linear")).toBe("log");
        expect(normalizeStoredPriceScaleMode("percentage", "log")).toBe("log");
        expect(normalizeStoredPriceScaleMode(undefined, "log")).toBe("log");
    });

    it("prefers legacy burn-channel keys over the merged value", () => {
        // Arrange
        const merged = { burnChannels: false } as Partial<Settings>;

        // Act + Assert
        expect(mergeBurnChannels(merged, { burnChannels: true }, false)).toBe(true);
        expect(mergeBurnChannels(merged, { burnChannelWindows: true }, false)).toBe(true);
        expect(mergeBurnChannels(merged, { burnNewsWindows: true }, false)).toBe(true);
        // A stored value wins over the fallback; absence falls back.
        expect(mergeBurnChannels(merged, undefined, true)).toBe(false);
        expect(mergeBurnChannels({ burnChannels: true }, undefined, false)).toBe(true);
        expect(mergeBurnChannels({ burnChannels: undefined }, undefined, true)).toBe(true);
    });

    it("caps favorites through the custom loader", () => {
        // Arrange
        const target = loadTarget();
        const merged = {
            favoriteSymbols: Array.from({ length: 20 }, (_, i) => `SYM${i}`),
        } as unknown as Settings;
        const defaults = { favoriteSymbols: [] } as unknown as Settings;

        // Act
        loadCustomValue("favoriteSymbols", target, merged, defaults, undefined);

        // Assert
        expect((target.values["favoriteSymbols"] as string[]).length).toBeLessThanOrEqual(12);
    });

    it("isolates a bad schema row: it costs that field, not the section", () => {
        // Arrange — a row with an unknown load mode, the only realistic
        // trigger (a typo in the table, not in user data), between two valid
        // rows. The load loop assigns incrementally, so if this threw, every
        // later row would keep its constructor default — and the armed
        // autosave would persist that half-applied mix ~500ms later.
        const consoleError = vi
            .spyOn(console, "error")
            .mockImplementation(() => {});
        try {
            const target = loadTarget();
            const merged = {
                backgroundBlur: 7,
                backgroundOpacity: 0.4,
            } as unknown as Settings;
            const defaults = {
                backgroundBlur: 5,
                backgroundOpacity: 1,
            } as unknown as Settings;
            const badRow = {
                key: "backgroundBlur",
                save: "direct",
                load: "bogus",
                section: "display",
            } as unknown as FieldSchema;
            const goodRow = PERSISTENCE_SCHEMA.find(
                (field) => field.key === "backgroundOpacity",
            )!;

            // Act — apply in schema order: good, bad, good.
            const first = applySchemaField(
                target,
                PERSISTENCE_SCHEMA.find(
                    (field) => field.key === "backgroundBlur",
                )!,
                merged,
                defaults,
            );
            const bad = applySchemaField(target, badRow, merged, defaults);
            const last = applySchemaField(target, goodRow, merged, defaults);

            // Assert — the bad row reports failure without throwing, the rows
            // around it applied, and the bad field kept its prior (default)
            // value rather than a partial write.
            expect(first).toBe(true);
            expect(bad).toBe(false);
            expect(last).toBe(true);
            expect(target.values.backgroundBlur).toBe(7);
            expect(target.values.backgroundOpacity).toBe(0.4);
            expect(consoleError).toHaveBeenCalledWith(
                expect.stringContaining("backgroundBlur"),
                expect.anything(),
            );
        } finally {
            consoleError.mockRestore();
        }
    });
});

describe("FEAT-0771 — the window-rule drop wire key", () => {
    it("emits the dropped types when the load discarded a stored rule", () => {
        const target = loadTarget();
        const merged = {
            windowRules: [{ windowType: "guide", enabled: true }],
        } as unknown as Settings;
        const defaults = { windowRules: [] } as unknown as Settings;

        loadCustomValue("windowRules", target, merged, defaults, undefined);

        expect(target.values[WINDOW_RULE_DROP_WIRE_KEY]).toEqual({
            types: ["guide"],
            count: 1,
        });
        // The surviving list is still the normal Settings field.
        expect(target.values.windowRules).toEqual([]);
    });

    it("stays silent when every stored rule still applies", () => {
        const target = loadTarget();
        const merged = {
            windowRules: [{ windowType: "journal", enabled: true }],
        } as unknown as Settings;
        const defaults = { windowRules: [] } as unknown as Settings;

        loadCustomValue("windowRules", target, merged, defaults, undefined);

        expect(target.values).not.toHaveProperty(WINDOW_RULE_DROP_WIRE_KEY);
    });
});
