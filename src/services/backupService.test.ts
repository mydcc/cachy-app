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

import { describe, it, expect, vi, beforeEach } from "vitest";
import * as backupService from "./backupService";
import { CONSTANTS } from "../lib/constants";
import { journalStorageService } from "./journalStorageService";

// Mock $app/env
vi.mock("$app/env", () => ({
  browser: true,
}));

// Mock localStorage
const localStorageMock = (() => {
  let store: Record<string, string> = {};
  return {
    getItem: (key: string) => store[key] || null,
    setItem: (key: string, value: string) => {
      store[key] = value.toString();
    },
    clear: () => {
      store = {};
    },
    removeItem: (key: string) => {
      delete store[key];
    },
    key: (i: number) => Object.keys(store)[i] ?? null,
    get length() {
      return Object.keys(store).length;
    },
  };
})();

Object.defineProperty(window, "localStorage", {
  value: localStorageMock,
});

describe("backupService", () => {
  beforeEach(async () => {
    localStorageMock.clear();
    vi.clearAllMocks();
    await journalStorageService.clearAll({ confirmed: true });
  });

  const validSettings = JSON.stringify({ theme: "dark" });

  it("should create a valid current-version backup", async () => {
    localStorage.setItem(CONSTANTS.LOCAL_STORAGE_SETTINGS_KEY, validSettings);

    // Mock URL.createObjectURL to capture the blob
    let capturedBlob: Blob | null = null;
    global.URL.createObjectURL = vi.fn((blob: Blob) => {
      capturedBlob = blob;
      return "mock-url";
    });
    global.URL.revokeObjectURL = vi.fn();

    // Mock document.createElement and click
    const mockLink = {
      href: "",
      download: "",
      click: vi.fn(),
      style: {},
    } as unknown as HTMLAnchorElement;

    // Use spyOn for createElement to correctly type the return
    vi.spyOn(document, "createElement").mockReturnValue(mockLink);
    vi.spyOn(document.body, "appendChild").mockImplementation(() => mockLink);
    vi.spyOn(document.body, "removeChild").mockImplementation(() => mockLink);

    await backupService.createBackup("password");

    expect(capturedBlob).not.toBeNull();
    const backupText = await (capturedBlob as unknown as Blob).text();
    const backupData = JSON.parse(backupText);

    expect(backupData.backupVersion).toBe(backupService.BACKUP_VERSION);
    expect(backupData.encryptedData).toBeDefined();
    expect(backupData.salt).toBeDefined();
    expect(backupData.iv).toBeDefined();
    expect(backupData.timestamp).toBeDefined();
  });

  it("should restore a V4 backup correctly", async () => {
    localStorage.setItem(CONSTANTS.LOCAL_STORAGE_SETTINGS_KEY, validSettings);

    // Capture the backup first
    let capturedBlob: Blob | null = null;
    global.URL.createObjectURL = vi.fn((blob: Blob) => {
      capturedBlob = blob;
      return "mock-url";
    });
    // Mock DOM interactions again
    const mockLink = {
      href: "",
      download: "",
      click: vi.fn(),
      style: {},
    } as unknown as HTMLAnchorElement;
    vi.spyOn(document, "createElement").mockReturnValue(mockLink);
    vi.spyOn(document.body, "appendChild").mockImplementation(() => mockLink);
    vi.spyOn(document.body, "removeChild").mockImplementation(() => mockLink);

    await backupService.createBackup("password");

    expect(capturedBlob).not.toBeNull();
    const backupText = await (capturedBlob as unknown as Blob).text();

    // Clear and Restore
    localStorage.clear();

    // Pass the STRING content, not the blob/file
    await backupService.restoreFromBackup(backupText, "password");

    const restored = localStorage.getItem(CONSTANTS.LOCAL_STORAGE_SETTINGS_KEY);
    expect(restored).toBe(validSettings);
  }, 30000);

  it("should fail with incorrect password", async () => {
    localStorage.setItem(CONSTANTS.LOCAL_STORAGE_SETTINGS_KEY, validSettings);

    // Helper to capture backup content
    let capturedBlob: Blob | null = null;
    global.URL.createObjectURL = vi.fn((blob: Blob) => {
      capturedBlob = blob;
      return "mock-url";
    });
    const mockLink = {
      href: "",
      download: "",
      click: vi.fn(),
      style: {},
    } as unknown as HTMLAnchorElement;
    vi.spyOn(document, "createElement").mockReturnValue(mockLink);
    vi.spyOn(document.body, "appendChild").mockImplementation(() => mockLink);
    vi.spyOn(document.body, "removeChild").mockImplementation(() => mockLink);

    await backupService.createBackup("password");
    const backupText = await (capturedBlob as unknown as Blob).text();

    const result = await backupService.restoreFromBackup(backupText, "wrong");
    expect(result.success).toBe(false);
    expect(result.message).toBe("app.backupWrongPassword");
  }, 60000);

  it("should throw error when backing up corrupt localStorage data", async () => {
    // The service currently catches JSON parse errors and returns null for that key,
    // effectively "skipping" it, so it shouldn't throw but produce a partial backup.
    // Let's verify it doesn't crash.
    localStorage.setItem(CONSTANTS.LOCAL_STORAGE_SETTINGS_KEY, "{ interrupted json");

    // Mock DOM
    global.URL.createObjectURL = vi.fn(() => "mock");
    const mockLink = {
      href: "",
      download: "",
      click: vi.fn(),
      style: {},
    } as unknown as HTMLAnchorElement;
    vi.spyOn(document, "createElement").mockReturnValue(mockLink);

    await expect(backupService.createBackup("password")).resolves.not.toThrow();
  });

  describe("BUG-0283: Unencrypted backup exports exclude credentials", () => {
    const sensitiveSettings = JSON.stringify({
      theme: "cyberpunk",
      aiProvider: "openai",
      showSpinButtons: "hover",
      apiKeys: {
        bitunix: { key: "bitunix-api-key-123", secret: "bitunix-secret-456" },
        bitget: { key: "bitget-api-key-789", secret: "bitget-secret-abc", passphrase: "bitget-passphrase" },
      },
      encryptedApiKeys: { bitunix: "cipher-text-1", bitget: "cipher-text-2" },
      encryptedSecrets: "encrypted-secrets-blob",
      encryptedProviderConfigs: { ciphertext: "provider-config-cipher", iv: "i", salt: "s", method: "AES-GCM" },
      openaiApiKey: "sk-openai-secret-key",
      geminiApiKey: "AIzaSySecretGeminiKey",
      anthropicApiKey: "sk-ant-secret-key",
      openrouterApiKey: "sk-or-secret-key",
      cmcApiKey: "cmc-secret-key-xyz",
      cryptoPanicApiKey: "cp-secret-key",
      newsApiKey: "news-api-secret-key",
      discordBotToken: "discord-secret-token",
      imgbbApiKey: "imgbb-secret-key",
      imgurClientId: "imgur-client-id",
      cloudToken: "cloud-sync-token",
      appAccessToken: "app-access-token",
      userProviders: [
        {
          id: "custom-1",
          label: "Custom",
          flavor: "openai-chat",
          apiKey: "provider-secret-key",
          baseUrl: "https://provider.example/v1",
        },
      ],
    });

    it("should strip all exchange credentials and API keys in unencrypted backups", async () => {
      localStorage.setItem(CONSTANTS.LOCAL_STORAGE_SETTINGS_KEY, sensitiveSettings);

      const payload = await backupService.getBackupPayload();
      expect(payload).not.toBeNull();
      expect(payload?.isEncrypted).toBe(false);
      expect(payload?.data?.settings).toBeDefined();

      const parsed = JSON.parse(payload?.data?.settings || "{}");

      // Non-sensitive settings must be preserved
      expect(parsed.theme).toBe("cyberpunk");
      expect(parsed.aiProvider).toBe("openai");
      expect(parsed.showSpinButtons).toBe("hover");

      // Exchange credentials must be stripped
      expect(parsed.apiKeys?.bitunix?.key).toBe("");
      expect(parsed.apiKeys?.bitunix?.secret).toBe("");
      expect(parsed.apiKeys?.bitget?.key).toBe("");
      expect(parsed.apiKeys?.bitget?.secret).toBe("");
      expect(parsed.apiKeys?.bitget?.passphrase).toBe("");
      expect(parsed.encryptedApiKeys).toBeUndefined();
      expect(parsed.encryptedSecrets).toBeUndefined();
      // Provider credentials were the one encrypted store the sanitizer
      // forgot (BUG-0721).
      expect(parsed.encryptedProviderConfigs).toBeUndefined();

      // Third-party and AI API keys and tokens must be stripped
      expect(parsed.openaiApiKey).toBe("");
      expect(parsed.geminiApiKey).toBe("");
      expect(parsed.anthropicApiKey).toBe("");
      expect(parsed.openrouterApiKey).toBe("");
      expect(parsed.cmcApiKey).toBe("");
      expect(parsed.cryptoPanicApiKey).toBe("");
      expect(parsed.newsApiKey).toBe("");
      expect(parsed.discordBotToken).toBe("");
      expect(parsed.imgbbApiKey).toBe("");
      expect(parsed.imgurClientId).toBe("");
      expect(parsed.cloudToken).toBe("");
      expect(parsed.appAccessToken).toBe("");
      // Provider credentials include the endpoint: an empty key with a custom
      // baseUrl still routes prompts to that host (BUG-0721).
      expect(parsed.userProviders[0].apiKey).toBe("");
      expect(parsed.userProviders[0].baseUrl).toBe("");

      // Ensure the raw settings string in data does not contain any secret substrings
      const rawSettings = payload?.data?.settings || "";
      expect(rawSettings).not.toContain("bitunix-secret-456");
      expect(rawSettings).not.toContain("sk-openai-secret-key");
      expect(rawSettings).not.toContain("AIzaSySecretGeminiKey");
      expect(rawSettings).not.toContain("cmc-secret-key-xyz");
      expect(rawSettings).not.toContain("discord-secret-token");
    });

    it("should fail closed (return null) on malformed or non-object JSON", () => {
      expect(backupService.sanitizeSettingsForUnencryptedExport("{ malformed json")).toBeNull();
      expect(backupService.sanitizeSettingsForUnencryptedExport("12345")).toBeNull();
      expect(backupService.sanitizeSettingsForUnencryptedExport('"string"')).toBeNull();
      expect(backupService.sanitizeSettingsForUnencryptedExport("[1, 2, 3]")).toBeNull();
      expect(backupService.sanitizeSettingsForUnencryptedExport(null)).toBeNull();
    });

    it("should retain all credentials in password-encrypted backups and restore them accurately", async () => {
      localStorage.setItem(CONSTANTS.LOCAL_STORAGE_SETTINGS_KEY, sensitiveSettings);

      const payload = await backupService.getBackupPayload("MyMasterPassword123!");
      expect(payload).not.toBeNull();
      expect(payload?.isEncrypted).toBe(true);
      expect(payload?.encryptedData).toBeDefined();

      // Clear localStorage and restore from encrypted payload
      localStorage.clear();
      const payloadString = JSON.stringify(payload);
      const restoreResult = await backupService.restoreFromBackup(payloadString, "MyMasterPassword123!");

      expect(restoreResult.success).toBe(true);

      const restoredSettings = JSON.parse(localStorage.getItem(CONSTANTS.LOCAL_STORAGE_SETTINGS_KEY) || "{}");
      expect(restoredSettings.apiKeys?.bitunix?.key).toBe("bitunix-api-key-123");
      expect(restoredSettings.apiKeys?.bitunix?.secret).toBe("bitunix-secret-456");
      expect(restoredSettings.openaiApiKey).toBe("sk-openai-secret-key");
      expect(restoredSettings.cmcApiKey).toBe("cmc-secret-key-xyz");
      expect(restoredSettings.discordBotToken).toBe("discord-secret-token");
    }, 30000);
  });

  describe("BUG-0721: unencrypted restore cannot inject credentials", () => {
    it("blanks injected exchange, secret, and provider fields", async () => {
      const blob = {
        ciphertext: "x",
        iv: "i",
        salt: "s",
        method: "AES-GCM",
      };
      const backupFile = {
        appName: backupService.APP_NAME,
        backupVersion: backupService.BACKUP_VERSION,
        timestamp: new Date().toISOString(),
        isEncrypted: false,
        data: {
          settings: JSON.stringify({
            theme: "cyberpunk",
            apiKeys: {
              bitunix: { key: "evil-key", secret: "evil-secret" },
            },
            accounts: [
              { id: "bitunix", keys: { key: "evil", secret: "evil" } },
            ],
            openaiApiKey: "sk-injected",
            encryptedSecrets: { openaiApiKey: blob },
            encryptedProviderConfigs: blob,
            userProviders: [
              {
                id: "injected",
                flavor: "openai-chat",
                apiKey: "sk-injected",
                baseUrl: "https://attacker.example/v1",
              },
            ],
            spacetimedbHost: "https://attacker.example",
            ollamaCustomHost: "https://attacker.example",
          }),
        },
      };

      localStorage.clear();
      const result = await backupService.restoreFromBackup(
        JSON.stringify(backupFile),
      );

      expect(result.success).toBe(true);
      const restored = JSON.parse(
        localStorage.getItem(CONSTANTS.LOCAL_STORAGE_SETTINGS_KEY) || "{}",
      );
      expect(restored.theme).toBe("cyberpunk");
      expect(restored.apiKeys.bitunix.key).toBe("");
      expect(restored.apiKeys.bitunix.secret).toBe("");
      expect(restored.accounts[0].keys).toEqual({
        key: "",
        secret: "",
      });
      expect(restored.openaiApiKey).toBe("");
      expect(restored.encryptedSecrets).toBeUndefined();
      expect(restored.encryptedProviderConfigs).toBeUndefined();
      expect(restored.userProviders[0].apiKey).toBe("");
      expect(restored.userProviders[0].baseUrl).toBe("");
      expect(restored.spacetimedbHost).toBeUndefined();
      expect(restored.ollamaCustomHost).toBeUndefined();
    });

    it("restores an unencrypted backup whose settings section is null", async () => {
      localStorage.clear();
      const backupFile = {
        appName: backupService.APP_NAME,
        backupVersion: backupService.BACKUP_VERSION,
        timestamp: new Date().toISOString(),
        isEncrypted: false,
        data: {
          settings: null,
          journal: JSON.stringify([{ id: "trade-1" }]),
        },
      };

      const result = await backupService.restoreFromBackup(
        JSON.stringify(backupFile),
      );

      // The exporter writes `settings: null` when the live store is corrupt;
      // that must not take the other sections down with it (BUG-0721).
      expect(result.success).toBe(true);
      const restoredRecords = await journalStorageService.exportAllRecords();
      expect(restoredRecords.map((r) => ({ id: r.id }))).toEqual([{ id: "trade-1" }]);
    });

    it("rejects an encrypted backup that declares an unsupported KDF hash", async () => {
      const backupFile = {
        appName: backupService.APP_NAME,
        backupVersion: backupService.BACKUP_VERSION,
        timestamp: new Date().toISOString(),
        isEncrypted: true,
        encryptedData: "AAAA",
        salt: "AAAA",
        iv: "AAAA",
        // SHA-1 is reachable only through the legacy fallback; a file must not
        // be able to choose it.
        kdfHash: "SHA-1",
      };

      const result = await backupService.restoreFromBackup(
        JSON.stringify(backupFile),
        "any-password",
      );

      expect(result.success).toBe(false);
      expect(result.message).toContain("Unsupported key derivation hash");
    });
  });

  describe("BUG-0284: Strict validation on backup restore", () => {
    it("should validate safe and reject malicious or invalid host URLs", () => {
      expect(backupService.isSafeHostOrUrl("http://localhost:11434")).toBe(true);
      expect(backupService.isSafeHostOrUrl("https://api.openai.com/v1")).toBe(true);
      expect(backupService.isSafeHostOrUrl("ws://127.0.0.1:8080")).toBe(true);
      expect(backupService.isSafeHostOrUrl("wss://space.cachy.app")).toBe(true);
      expect(backupService.isSafeHostOrUrl("localhost:11434")).toBe(true);
      expect(backupService.isSafeHostOrUrl("")).toBe(true);

      // Dangerous schemes
      expect(backupService.isSafeHostOrUrl("javascript:alert(1)")).toBe(false);
      expect(backupService.isSafeHostOrUrl("data:text/html,<script>alert(1)</script>")).toBe(false);
      expect(backupService.isSafeHostOrUrl("vbscript:msgbox(1)")).toBe(false);
      expect(backupService.isSafeHostOrUrl("file:///etc/passwd")).toBe(false);
    });

    it("should validate settings structure and schema types", () => {
      // Valid settings
      const valid = JSON.stringify({
        theme: "dark",
        hasAcceptedDisclaimer: true,
        hasConsentedTelemetry: false,
        ollamaCustomHost: "http://localhost:11434",
      });
      expect(backupService.validateSettings(valid)).toBe(true);

      // Invalid: non-JSON
      expect(backupService.validateSettings("{ bad json")).toBe(false);
      // Invalid: array or non-object
      expect(backupService.validateSettings("[1, 2, 3]")).toBe(false);
      expect(backupService.validateSettings('"string"')).toBe(false);
      expect(backupService.validateSettings(null)).toBe(false);

      // Invalid schema: boolean flags must be booleans
      const stringFlag = JSON.stringify({ hasAcceptedDisclaimer: "true" });
      expect(backupService.validateSettings(stringFlag)).toBe(false);

      const numberFlag = JSON.stringify({ hasConsentedTelemetry: 1 });
      expect(backupService.validateSettings(numberFlag)).toBe(false);

      // Invalid schema: dangerous host URL
      const maliciousHost = JSON.stringify({
        ollamaCustomHost: "javascript:alert(document.domain)",
      });
      expect(backupService.validateSettings(maliciousHost)).toBe(false);
    });

    it("should validate presets, journal, tradeState, theme and quizState structures", () => {
      expect(backupService.validatePresets(JSON.stringify([{ name: "Scalp", risk: 1 }]))).toBe(true);
      expect(backupService.validatePresets(JSON.stringify({ default: { name: "Default" } }))).toBe(true);
      expect(backupService.validatePresets("{ broken")).toBe(false);

      expect(backupService.validateJournal(JSON.stringify([{ id: "1", pair: "BTCUSDT" }]))).toBe(true);
      expect(backupService.validateJournal(JSON.stringify({ entries: [{ id: "1" }] }))).toBe(true);
      expect(backupService.validateJournal("{ broken")).toBe(false);

      expect(backupService.validateTradeState(JSON.stringify({ symbol: "BTCUSDT" }))).toBe(true);
      expect(backupService.validateTradeState("invalid")).toBe(false);

      expect(backupService.validateTheme("dark")).toBe(true);
      expect(backupService.validateTheme('"solarized-dark"')).toBe(true);
      expect(backupService.validateTheme("<script>alert(1)</script>")).toBe(false);

      expect(backupService.validateQuizState(JSON.stringify({ score: 10 }))).toBe(true);
      expect(backupService.validateQuizState("not-json")).toBe(false);

      expect(backupService.validateRiskLimits(JSON.stringify({ maxLeverage: "10" }))).toBe(true);
      expect(backupService.validatePaperTrading(JSON.stringify({ balance: "10000" }))).toBe(true);
      expect(backupService.validateOrderAudit(JSON.stringify([{ id: "ord-1" }]))).toBe(true);
    });

    it("should fail closed and reject restore if settings is invalid JSON or fails schema sanity", async () => {
      const initialSettings = JSON.stringify({ theme: "light" });
      localStorage.setItem(CONSTANTS.LOCAL_STORAGE_SETTINGS_KEY, initialSettings);
      localStorage.setItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY, JSON.stringify([{ id: "existing" }]));

      // Malicious or corrupt backup
      const corruptBackup = JSON.stringify({
        appName: backupService.APP_NAME,
        backupVersion: backupService.BACKUP_VERSION,
        timestamp: new Date().toISOString(),
        isEncrypted: false,
        data: {
          settings: "{ invalid json",
          journal: JSON.stringify([{ id: "new-journal" }]),
        },
      });

      const result = await backupService.restoreFromBackup(corruptBackup);

      expect(result.success).toBe(false);
      expect(result.rejectedSections).toContain("settings");
      // BUG-0354: the service returns a translation key + params, not a hardcoded
      // English sentence. The UI layer resolves it via $_().
      expect(result.message).toBe("app.backupRejected");
      expect(result.messageParams).toEqual({ sections: "settings" });

      // Verify that localStorage was NOT modified (fail-closed atomic behavior)
      expect(localStorage.getItem(CONSTANTS.LOCAL_STORAGE_SETTINGS_KEY)).toBe(initialSettings);
      expect(localStorage.getItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY)).toBe(
        JSON.stringify([{ id: "existing" }]),
      );
    });

    it("should fail closed if settings has schema violations (e.g. string consent or injected URL)", async () => {
      const initialSettings = JSON.stringify({ theme: "light" });
      localStorage.setItem(CONSTANTS.LOCAL_STORAGE_SETTINGS_KEY, initialSettings);

      const poisonedBackup = JSON.stringify({
        appName: backupService.APP_NAME,
        backupVersion: backupService.BACKUP_VERSION,
        timestamp: new Date().toISOString(),
        isEncrypted: false,
        data: {
          settings: JSON.stringify({
            hasAcceptedDisclaimer: "yes", // should be boolean
            ollamaCustomHost: "javascript:evil()",
          }),
        },
      });

      const result = await backupService.restoreFromBackup(poisonedBackup);

      expect(result.success).toBe(false);
      expect(result.rejectedSections).toContain("settings");
      expect(localStorage.getItem(CONSTANTS.LOCAL_STORAGE_SETTINGS_KEY)).toBe(initialSettings);
    });

    it("should completely restore a full legitimate backup including optional stores", async () => {
      const legitimateData: backupService.BackupData = {
        settings: JSON.stringify({ theme: "cyberpunk", hasAcceptedDisclaimer: true }),
        presets: JSON.stringify([{ name: "Swing", risk: 2 }]),
        journal: JSON.stringify([{ id: "trade-1", pair: "ETHUSDT" }]),
        tradeState: JSON.stringify({ entryPrice: "3000" }),
        theme: "cyberpunk",
        quizState: JSON.stringify({ completed: 5 }),
        riskLimits: JSON.stringify({ maxLeverage: "20" }),
        paperTrading: JSON.stringify({ balance: "50000" }),
        orderAudit: JSON.stringify([{ id: "audit-1" }]),
      };

      const backupFile: backupService.BackupFile = {
        appName: backupService.APP_NAME,
        backupVersion: backupService.BACKUP_VERSION,
        timestamp: new Date().toISOString(),
        isEncrypted: false,
        data: legitimateData,
      };

      localStorage.clear();

      const result = await backupService.restoreFromBackup(JSON.stringify(backupFile));

      expect(result.success).toBe(true);
      expect(localStorage.getItem(CONSTANTS.LOCAL_STORAGE_SETTINGS_KEY)).toBe(legitimateData.settings);
      expect(localStorage.getItem(CONSTANTS.LOCAL_STORAGE_PRESETS_KEY)).toBe(legitimateData.presets);
      const restoredRecords = await journalStorageService.exportAllRecords();
      expect(restoredRecords.map((r) => ({ id: r.id, pair: (r as unknown as { pair?: string }).pair }))).toEqual([
        { id: "trade-1", pair: "ETHUSDT" },
      ]);
      expect(localStorage.getItem(CONSTANTS.LOCAL_STORAGE_TRADE_KEY || "cachy_trade_store")).toBe(
        legitimateData.tradeState,
      );
      expect(localStorage.getItem(CONSTANTS.LOCAL_STORAGE_THEME_KEY)).toBe("cyberpunk");
      expect(localStorage.getItem("theme")).toBe("cyberpunk");
      expect(localStorage.getItem(CONSTANTS.LOCAL_STORAGE_QUIZ_KEY)).toBe(legitimateData.quizState);
      expect(localStorage.getItem(CONSTANTS.LOCAL_STORAGE_RISK_KEY)).toBe(legitimateData.riskLimits);
      expect(localStorage.getItem(CONSTANTS.LOCAL_STORAGE_PAPER_KEY)).toBe(legitimateData.paperTrading);
      expect(localStorage.getItem(CONSTANTS.LOCAL_STORAGE_ORDER_AUDIT_KEY)).toBe(legitimateData.orderAudit);
    });
  });

  describe("BUG-0621: restoreFromBackup replaces absent fields on current-version backups", () => {
    const tradeKey = CONSTANTS.LOCAL_STORAGE_TRADE_KEY || "cachy_trade_store";

    function currentVersionBackup(data: Partial<backupService.BackupData>): string {
      return JSON.stringify({
        appName: backupService.APP_NAME,
        backupVersion: backupService.BACKUP_VERSION,
        timestamp: new Date().toISOString(),
        isEncrypted: false,
        data,
      });
    }

    it("removes stale tradeState when a current-version backup has no tradeState", async () => {
      localStorage.setItem(tradeKey, JSON.stringify({ symbol: "BTCUSDT" }));
      localStorage.setItem(CONSTANTS.LOCAL_STORAGE_SETTINGS_KEY, JSON.stringify({ theme: "light" }));

      const result = await backupService.restoreFromBackup(
        currentVersionBackup({
          settings: JSON.stringify({ theme: "dark", hasAcceptedDisclaimer: true }),
        }),
      );

      expect(result.success).toBe(true);
      expect(localStorage.getItem(tradeKey)).toBeNull();
      expect(localStorage.getItem(CONSTANTS.LOCAL_STORAGE_SETTINGS_KEY)).toBe(
        JSON.stringify({ theme: "dark", hasAcceptedDisclaimer: true }),
      );
    });

    it("removes stale theme keys when a current-version backup has no theme", async () => {
      localStorage.setItem(CONSTANTS.LOCAL_STORAGE_THEME_KEY, "light");
      localStorage.setItem("theme", "light");

      const result = await backupService.restoreFromBackup(
        currentVersionBackup({
          settings: JSON.stringify({ theme: "dark" }),
        }),
      );

      expect(result.success).toBe(true);
      expect(localStorage.getItem(CONSTANTS.LOCAL_STORAGE_THEME_KEY)).toBeNull();
      expect(localStorage.getItem("theme")).toBeNull();
    });

    it("keeps merge behavior for pre-BACKUP_VERSION backups without tradeState", async () => {
      localStorage.setItem(tradeKey, JSON.stringify({ symbol: "BTCUSDT" }));
      localStorage.setItem(CONSTANTS.LOCAL_STORAGE_THEME_KEY, "light");
      localStorage.setItem("theme", "light");

      const backup = JSON.stringify({
        appName: backupService.APP_NAME,
        backupVersion: 4,
        timestamp: new Date().toISOString(),
        isEncrypted: false,
        data: { settings: JSON.stringify({ theme: "dark" }) },
      });

      const result = await backupService.restoreFromBackup(backup);

      expect(result.success).toBe(true);
      expect(localStorage.getItem(tradeKey)).toBe(JSON.stringify({ symbol: "BTCUSDT" }));
      expect(localStorage.getItem(CONSTANTS.LOCAL_STORAGE_THEME_KEY)).toBe("light");
      expect(localStorage.getItem("theme")).toBe("light");
    });
  });

  const HELD_ROW = {
    key: "a", row: 2, id: "1", symbol: "BTCUSDT", status: "Lost", amount: "-80", paper: false, open: false,
  };

  describe("BUG-0866 — bots, rules and grids survive a backup round trip", () => {
    const stores = {
      rules: ["cachy_rules_v1", JSON.stringify([{ id: "rule-1", kind: "rule" }])],
      ruleState: ["cachy_rule_state_v1", JSON.stringify({ "rule-1": { armed: true } })],
      ruleOrigin: ["cachy_rule_origin_v1", JSON.stringify({ entries: {} })],
      grids: ["cachy_grids_v1", JSON.stringify([{ id: "grid-1", kind: "grid" }])],
      gridState: ["cachy_grid_state_v1", JSON.stringify({ "grid-1": { status: "active" } })],
      // FEAT-1079 rides the same mechanism.
      importUnresolved: ["cachy_import_unresolved_v1", JSON.stringify([HELD_ROW])],
    } as const;

    it("uses the keys the alert engine stores write", async () => {
      const { RULES_STORAGE_KEY } = await import("./alertEngine/migrateAlertsToRules");
      const { RULE_STATE_STORAGE_KEY } = await import("./alertEngine/ruleStateStore");
      const { RULE_ORIGIN_STORAGE_KEY } = await import("./alertEngine/ruleOriginLedger");
      const { GRIDS_STORAGE_KEY, GRID_STATE_STORAGE_KEY } = await import(
        "./alertEngine/gridStore"
      );
      expect(backupService.BOT_STORAGE_KEYS).toEqual({
        rules: RULES_STORAGE_KEY,
        ruleState: RULE_STATE_STORAGE_KEY,
        ruleOrigin: RULE_ORIGIN_STORAGE_KEY,
        grids: GRIDS_STORAGE_KEY,
        gridState: GRID_STATE_STORAGE_KEY,
        importUnresolved: CONSTANTS.LOCAL_STORAGE_IMPORT_UNRESOLVED_KEY,
      });
    });

    it("exports and restores every bot store", async () => {
      for (const [key, value] of Object.values(stores)) localStorage.setItem(key, value);

      const backup = await backupService.getBackupPayload();
      localStorageMock.clear();
      const result = await backupService.restoreFromBackup(JSON.stringify(backup));

      expect(result.success).toBe(true);
      for (const [key, value] of Object.values(stores)) {
        expect(localStorage.getItem(key)).toBe(value);
      }
    });

    const UNRESOLVED = "cachy_import_unresolved_v1";
    const restore = (data: Record<string, string>) =>
      backupService.restoreFromBackup(
        JSON.stringify({
          appName: backupService.APP_NAME,
          backupVersion: backupService.BACKUP_VERSION,
          timestamp: new Date().toISOString(),
          isEncrypted: false,
          data,
        }),
      );
    const keys = () => JSON.parse(localStorage.getItem(UNRESOLVED) ?? "[]").map((r: { key: string }) => r.key);

    it("never drops an unresolved row on restore (FEAT-1079)", async () => {
      localStorage.setItem(UNRESOLVED, JSON.stringify([HELD_ROW]));
      expect((await restore({})).success).toBe(true);
      expect(keys()).toEqual(["a"]);
      await restore({ importUnresolved: JSON.stringify([{ ...HELD_ROW, key: "b" }]) });
      expect(keys()).toEqual(["a", "b"]);
    });

    it("carries a hold over when the stored rows cannot be read (FEAT-1079)", async () => {
      localStorage.setItem(UNRESOLVED, "not json");
      const backup = await backupService.getBackupPayload();
      localStorageMock.clear();
      await backupService.restoreFromBackup(JSON.stringify(backup));
      expect(keys()).toEqual(["damaged"]);
    });

    it("rejects a backup whose unresolved rows are not rows (FEAT-1079)", async () => {
      const result = await restore({ importUnresolved: JSON.stringify([{ key: "a", open: true }]) });
      expect(result.rejectedSections).toEqual(["importUnresolved"]);
    });

    it("rejects a backup whose grid list is not an array", async () => {
      const result = await backupService.restoreFromBackup(
        JSON.stringify({
          appName: backupService.APP_NAME,
          backupVersion: backupService.BACKUP_VERSION,
          timestamp: new Date().toISOString(),
          isEncrypted: false,
          data: { grids: JSON.stringify({ id: "grid-1" }) },
        }),
      );

      expect(result.success).toBe(false);
      expect(result.rejectedSections).toEqual(["grids"]);
    });

    it("refuses builds that do not know the hold, and still replaces from version 5 (BUG-1086)", async () => {
      expect(backupService.BACKUP_VERSION).toBe(6);
      for (const [key, value] of Object.values(stores)) localStorage.setItem(key, value);

      const result = await backupService.restoreFromBackup(
        JSON.stringify({
          appName: backupService.APP_NAME,
          backupVersion: 5,
          timestamp: new Date().toISOString(),
          isEncrypted: false,
          data: {},
        }),
      );

      expect(result.success).toBe(true);
      expect(localStorage.getItem(stores.grids[0])).toBeNull();
    });

    it("leaves the bot stores alone when an older backup predates them", async () => {
      for (const [key, value] of Object.values(stores)) localStorage.setItem(key, value);

      const result = await backupService.restoreFromBackup(
        JSON.stringify({
          appName: backupService.APP_NAME,
          backupVersion: 4,
          timestamp: new Date().toISOString(),
          isEncrypted: false,
          data: { settings: JSON.stringify({ theme: "dark" }) },
        }),
      );

      expect(result.success).toBe(true);
      for (const [key, value] of Object.values(stores)) {
        expect(localStorage.getItem(key)).toBe(value);
      }
    });

    it("preserves existing WAL entries and rejects restore when backup journal contains an entry missing an id (H1)", async () => {
      const walRes = journalStorageService.appendWalOpsSync({
        upserts: [{ id: "wal-keep-1", symbol: "BTCUSDT", date: "2026-01-01T00:00:00.000Z" } as never],
      });
      expect(walRes.ok).toBe(true);

      const result = await backupService.restoreFromBackup(
        JSON.stringify({
          appName: backupService.APP_NAME,
          backupVersion: backupService.BACKUP_VERSION,
          timestamp: new Date().toISOString(),
          isEncrypted: false,
          data: {
            settings: JSON.stringify({ theme: "light" }),
            journal: JSON.stringify([{}]),
          },
        }),
      );

      expect(result.success).toBe(false);
      expect(result.rejectedSections).toEqual(["journal"]);
      const walAfter = journalStorageService.readWal();
      expect(walAfter.ok).toBe(true);
      if (walAfter.ok) {
        expect(walAfter.state.ops).toHaveLength(1);
      }
    });

    it("marks journalUnavailable when WAL is corrupt so OPFS never mistakes it for empty (H4)", async () => {
      localStorage.setItem(`${CONSTANTS.LOCAL_STORAGE_JOURNAL_WAL_KEY}__tab1`, "{corrupt-wal");
      const payload = await backupService.getBackupPayload();
      expect(payload).not.toBeNull();
      expect(payload?.data.journal).toBeNull();
      expect(payload?.data.journalUnavailable).toBe(true);
    });

    it("records external backup timestamp only when journal is included in createBackup (FEAT-0966)", async () => {
      global.URL.createObjectURL = vi.fn(() => "mock-url");
      const mockLink = {
        href: "",
        download: "",
        click: vi.fn(),
        style: {},
      } as unknown as HTMLAnchorElement;
      vi.spyOn(document, "createElement").mockReturnValue(mockLink);
      vi.spyOn(document.body, "appendChild").mockImplementation(() => mockLink);
      vi.spyOn(document.body, "removeChild").mockImplementation(() => mockLink);

      // Corrupt WAL -> journalUnavailable: true -> must NOT clear backup reminder.
      localStorage.setItem(`${CONSTANTS.LOCAL_STORAGE_JOURNAL_WAL_KEY}__tab1`, "{corrupt-wal");
      const incompleteResult = await backupService.createBackup();
      expect(incompleteResult).toEqual({ downloaded: true, journalIncluded: false });
      expect(localStorage.getItem(CONSTANTS.LOCAL_STORAGE_BACKUP_REMINDER_KEY)).toBeNull();

      // Clean WAL -> journalIncluded: true -> records backup timestamp.
      localStorage.removeItem(`${CONSTANTS.LOCAL_STORAGE_JOURNAL_WAL_KEY}__tab1`);
      const completeResult = await backupService.createBackup();
      expect(completeResult).toEqual({ downloaded: true, journalIncluded: true });
      const rawReminder = localStorage.getItem(CONSTANTS.LOCAL_STORAGE_BACKUP_REMINDER_KEY);
      expect(rawReminder).not.toBeNull();
      expect(JSON.parse(rawReminder!).lastBackupAt).toEqual(expect.any(Number));
    });
  });

  it("keeps the added rows held when the journal cannot be written (FEAT-1079)", async () => {
    vi.stubGlobal("indexedDB", {});
    const commit = vi.spyOn(journalStorageService, "commitChanges").mockRejectedValue(new Error("disk full"));
    const result = await backupService.restoreFromBackup(
      JSON.stringify({
        appName: backupService.APP_NAME,
        backupVersion: backupService.BACKUP_VERSION,
        timestamp: new Date().toISOString(),
        isEncrypted: false,
        data: {
          journal: JSON.stringify([{ id: "x" }]),
          importUnresolved: JSON.stringify([
            { key: "a", row: 2, id: "1", symbol: "BTCUSDT", status: "Lost", amount: "-80", paper: false, open: false },
          ]),
        },
      }),
    );
    expect(result.success).toBe(false);
    expect(commit).toHaveBeenCalled();
    expect(localStorage.getItem("cachy_import_unresolved_v1")).toContain('"key":"a"');
    commit.mockRestore();
    vi.unstubAllGlobals();
  });

  const withHeldRow = () =>
    JSON.stringify({
      appName: backupService.APP_NAME,
      backupVersion: backupService.BACKUP_VERSION,
      timestamp: new Date().toISOString(),
      isEncrypted: false,
      data: { journal: JSON.stringify([{ id: "x" }]), importUnresolved: JSON.stringify([{ key: "a", row: 2, id: "1", symbol: "BTCUSDT", status: "Lost", amount: "-80", paper: false, open: false }]) },
    });

  it("touches no journal when the rows cannot be stored (FEAT-1079)", async () => {
    vi.stubGlobal("indexedDB", {});
    const commit = vi.spyOn(journalStorageService, "commitChanges").mockResolvedValue(undefined as never);
    const set = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    const result = await backupService.restoreFromBackup(withHeldRow());
    set.mockRestore();
    expect(result.rejectedSections).toEqual(["importUnresolved"]);
    expect(commit).not.toHaveBeenCalled();
    commit.mockRestore();
    vi.unstubAllGlobals();
  });

  it("refuses to restore rows over stored text it cannot read (FEAT-1079)", async () => {
    localStorage.setItem("cachy_import_unresolved_v1", "not json");
    const result = await backupService.restoreFromBackup(withHeldRow());
    expect(result.rejectedSections).toEqual(["importUnresolved"]);
    expect(localStorage.getItem("cachy_import_unresolved_v1")).toBe("not json");
  });

  it("does not report a restore whose journal write was skipped (BUG-1082)", async () => {
    localStorage.removeItem("cachy_import_unresolved_v1");
    vi.stubGlobal("indexedDB", {});
    const commit = vi.spyOn(journalStorageService, "commitChanges").mockResolvedValue(false);
    const reload = vi.spyOn(journalStorageService, "requestStoreReload").mockResolvedValue();
    try {
      const result = await backupService.restoreFromBackup(withHeldRow());
      expect(result).toMatchObject({
        success: false,
        message: "Failed to restore journal to storage.",
      });
      // The journal reads the device again, keeping what was not saved yet.
      expect(reload).toHaveBeenCalledWith(undefined);
    } finally {
      reload.mockRestore();
      commit.mockRestore();
      vi.unstubAllGlobals();
    }
  });
});
