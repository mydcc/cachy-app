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

import { browser } from "$app/env";
import { CONSTANTS } from "../lib/constants";
import { CREDENTIAL_SCHEMA_VERSION } from "../stores/settings/accounts";
import { SENSITIVE_KEYS } from "../stores/settings/secretsLoader";
import { cryptoService } from "./cryptoService";
import { journalStorageService } from "./journalStorageService";
import { recordExternalBackup } from "./backupReminderService";
import { safeLocalStorage } from "../utils/storageWrapper";
import {
  addUnresolved,
  exportUnresolved,
  parseRows,
} from "../lib/importUnresolvedRows";

// Version 4: PBKDF2 600k Iterations + Strict Data Validation
// Version 5: bots, rules and grids (BUG-0866)
export const BACKUP_VERSION = 6;
/** From this version on a backup is complete, so an absent field was empty. */
const FULL_REPLACE_SINCE = 5;
export const APP_NAME = "R-Calculator";

// The structure for the data payload in the backup
export interface BackupData {
  settings: string | null; // Stored as a raw string from localStorage
  presets: string | null; // Stored as a raw string from localStorage
  journal: string | null; // Stored as a raw string from localStorage
  /** True when IDB export failed or a WAL was corrupt, distinct from an empty journal (H4). */
  journalUnavailable?: boolean;
  tradeState: string | null; // Stored as a raw string from localStorage
  theme: string | null; // Stored as a raw string from localStorage
  quizState: string | null; // Stored as a raw string from localStorage
  riskLimits?: string | null; // Optional: FEAT-0013 risk limits & kill switch
  paperTrading?: string | null; // Optional: FEAT-0012 paper trading state
  orderAudit?: string | null; // Optional: FEAT-0015 order audit log
  // BUG-0866 — bots, rules and grids. A paper book restored without the
  // grids that own its orders would leave those orders and positions
  // without an owner.
  rules?: string | null;
  ruleState?: string | null;
  ruleOrigin?: string | null;
  grids?: string | null;
  gridState?: string | null;
  // FEAT-1079: without them a restore would lift the daily limit's hold.
  importUnresolved?: string | null;
}

/**
 * BUG-0866 — the alert engine's stores, by backup section. Literal strings
 * rather than imports: the stores sit in the import graph's frozen cycle and
 * this module does not. A test pins them to the stores' own constants.
 */
export const BOT_STORAGE_KEYS = {
  rules: "cachy_rules_v1",
  ruleState: "cachy_rule_state_v1",
  ruleOrigin: "cachy_rule_origin_v1",
  grids: "cachy_grids_v1",
  gridState: "cachy_grid_state_v1",
  importUnresolved: "cachy_import_unresolved_v1",
} as const;

type BotSection = keyof typeof BOT_STORAGE_KEYS;
const BOT_SECTIONS = Object.keys(BOT_STORAGE_KEYS) as BotSection[];

/** The JSON shape each store's reader accepts: a list or a keyed object. */
const BOT_SECTION_SHAPE: Record<BotSection, "array" | "object"> = {
  rules: "array",
  ruleState: "object",
  ruleOrigin: "object",
  grids: "array",
  gridState: "object",
  importUnresolved: "array",
};

export function validateBotSection(section: BotSection, raw: unknown): boolean {
  if (typeof raw !== "string" || !raw.trim()) return false;
  try {
    if (section === "importUnresolved") return !parseRows(raw).damaged;
    const parsed: unknown = JSON.parse(raw);
    if (BOT_SECTION_SHAPE[section] === "array") return Array.isArray(parsed);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed);
  } catch {
    return false;
  }
}

// The overall structure of the backup file
export interface BackupFile {
  backupVersion: number;
  timestamp: string;
  appName: string;
  data?: BackupData;
  encryptedData?: string; // Base64 ciphertext if encrypted
  isEncrypted?: boolean;
  salt?: string; // Base64
  iv?: string; // Base64
  kdfHash?: "SHA-512" | "SHA-256"; // PBKDF2 hash algorithm used for key derivation
}

/**
 * Result of a restore operation.
 */
export interface RestoreResult {
  success: boolean;
  /** Either a literal message or, when it starts with "app.", a translation key (see BUG-0354). */
  message: string;
  /** Interpolation values for `message` when it is a translation key. */
  messageParams?: Record<string, unknown>;
  needsPassword?: boolean;
  rejectedSections?: string[];
}

/**
 * Safe check for host/URL strings to prevent injection of malicious schemes
 * (e.g. javascript:, data:, vbscript:) or invalid structures.
 */
export function isSafeHostOrUrl(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (trimmed === "") return true; // empty string is acceptable

  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith("javascript:") ||
    lower.startsWith("data:") ||
    lower.startsWith("vbscript:") ||
    lower.startsWith("file:")
  ) {
    return false;
  }

  if (lower.includes("://")) {
    try {
      const url = new URL(trimmed);
      return ["http:", "https:", "ws:", "wss:"].includes(url.protocol);
    } catch {
      return false;
    }
  }

  // Host/port format (e.g., localhost:11434, 127.0.0.1:8080, api.example.com, or relative path /api)
  return /^[a-zA-Z0-9.\-_:/~?#[\]@!$&'()*+,;=]+$/.test(trimmed);
}

/**
 * Validates the serialized settings payload.
 */
export function validateSettings(raw: unknown): boolean {
  if (typeof raw !== "string" || !raw.trim()) return false;
  try {
    const parsed = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return false;
    }

    // Sanity check known boolean flags
    const knownBooleanKeys = [
      "hasConsentedTelemetry",
      "hasAcceptedDisclaimer",
      "hasCompletedOnboarding",
      "isEncrypted",
      "isLocked",
      "soundEnabled",
      "hapticsEnabled",
      "notificationsEnabled",
      "autoHideHeader",
      "compactLayout",
      "showPositionSummary",
      "developerMode",
      "showRuler",
      "showPnlInHeader",
      "privacyMode",
      "expertMode",
      "twoFactorEnabled",
      "enableAuditLog",
      "liveSyncEnabled",
    ];

    for (const key of knownBooleanKeys) {
      if (key in parsed && parsed[key] !== null && parsed[key] !== undefined) {
        if (typeof parsed[key] !== "boolean") {
          return false;
        }
      }
    }

    // Sanity check known host / URL fields
    const knownUrlKeys = [
      "ollamaCustomHost",
      "customApiUrl",
      "spacetimedbHost",
      "backendUrl",
      "webhookUrl",
      "proxyUrl",
    ];

    for (const key of knownUrlKeys) {
      if (key in parsed && parsed[key] !== null && parsed[key] !== undefined) {
        if (!isSafeHostOrUrl(parsed[key])) {
          return false;
        }
      }
    }

    // FEAT-0333: refuse a payload written by a newer build rather than
    // restoring the part of it we happen to understand. A settings section
    // restored without its credentials looks like a success and is not one.
    if (
      "credentialSchemaVersion" in parsed &&
      typeof parsed.credentialSchemaVersion === "number" &&
      parsed.credentialSchemaVersion > CREDENTIAL_SCHEMA_VERSION
    ) {
      return false;
    }

    // Sanity check the account list if present
    if (
      "accounts" in parsed &&
      parsed.accounts !== null &&
      parsed.accounts !== undefined &&
      !Array.isArray(parsed.accounts)
    ) {
      return false;
    }

    // Sanity check apiKeys structure if present
    if (
      "apiKeys" in parsed &&
      parsed.apiKeys !== null &&
      parsed.apiKeys !== undefined &&
      (typeof parsed.apiKeys !== "object" || Array.isArray(parsed.apiKeys))
    ) {
      return false;
    }

    return true;
  } catch {
    return false;
  }
}

/**
 * Validates the serialized presets payload.
 */
export function validatePresets(raw: unknown): boolean {
  if (typeof raw !== "string" || !raw.trim()) return false;
  try {
    const parsed = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) {
      return false;
    }
    if (Array.isArray(parsed)) {
      return parsed.every(
        (item) => typeof item === "object" && item !== null && !Array.isArray(item),
      );
    }
    // Object map
    return Object.values(parsed).every(
      (item) => typeof item === "object" && item !== null && !Array.isArray(item),
    );
  } catch {
    return false;
  }
}

/**
 * Validates the serialized journal payload.
 */
export function validateJournal(raw: unknown): boolean {
  if (typeof raw !== "string" || !raw.trim()) return false;
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.every(
        (item) => typeof item === "object" && item !== null && !Array.isArray(item),
      );
    }
    if (typeof parsed === "object" && parsed !== null) {
      if ("entries" in parsed && Array.isArray(parsed.entries)) {
        return parsed.entries.every(
          (item: unknown) => typeof item === "object" && item !== null && !Array.isArray(item),
        );
      }
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Validates the serialized tradeState payload.
 */
export function validateTradeState(raw: unknown): boolean {
  if (typeof raw !== "string" || !raw.trim()) return false;
  try {
    const parsed = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed);
  } catch {
    return false;
  }
}

/**
 * Validates the theme identifier string.
 */
export function validateTheme(raw: unknown): boolean {
  if (typeof raw !== "string" || !raw.trim()) return false;
  const cleaned = raw.trim().replace(/^"|"$/g, "");
  return /^[a-zA-Z0-9_-]{1,64}$/.test(cleaned);
}

/**
 * Validates the serialized quizState payload.
 */
export function validateQuizState(raw: unknown): boolean {
  if (typeof raw !== "string" || !raw.trim()) return false;
  try {
    const parsed = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed);
  } catch {
    return false;
  }
}

/**
 * Validates the serialized riskLimits payload.
 */
export function validateRiskLimits(raw: unknown): boolean {
  if (typeof raw !== "string" || !raw.trim()) return false;
  try {
    const parsed = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed);
  } catch {
    return false;
  }
}

/**
 * Validates the serialized paperTrading payload.
 */
export function validatePaperTrading(raw: unknown): boolean {
  if (typeof raw !== "string" || !raw.trim()) return false;
  try {
    const parsed = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed);
  } catch {
    return false;
  }
}

/**
 * Validates the serialized orderAudit payload.
 */
export function validateOrderAudit(raw: unknown): boolean {
  if (typeof raw !== "string" || !raw.trim()) return false;
  try {
    const parsed = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null;
  } catch {
    return false;
  }
}

/**
 * Validates all present sections of a BackupData payload.
 */
export function validateBackupSections(data: BackupData): {
  valid: boolean;
  rejectedSections: string[];
} {
  const rejectedSections: string[] = [];

  if (data.settings !== null && data.settings !== undefined) {
    if (!validateSettings(data.settings)) rejectedSections.push("settings");
  }
  if (data.presets !== null && data.presets !== undefined) {
    if (!validatePresets(data.presets)) rejectedSections.push("presets");
  }
  if (data.journal !== null && data.journal !== undefined) {
    if (!validateJournal(data.journal)) rejectedSections.push("journal");
  }
  if (data.tradeState !== null && data.tradeState !== undefined) {
    if (!validateTradeState(data.tradeState)) rejectedSections.push("tradeState");
  }
  if (data.theme !== null && data.theme !== undefined) {
    if (!validateTheme(data.theme)) rejectedSections.push("theme");
  }
  if (data.quizState !== null && data.quizState !== undefined) {
    if (!validateQuizState(data.quizState)) rejectedSections.push("quizState");
  }
  if (data.riskLimits !== null && data.riskLimits !== undefined) {
    if (!validateRiskLimits(data.riskLimits)) rejectedSections.push("riskLimits");
  }
  if (data.paperTrading !== null && data.paperTrading !== undefined) {
    if (!validatePaperTrading(data.paperTrading)) rejectedSections.push("paperTrading");
  }
  if (data.orderAudit !== null && data.orderAudit !== undefined) {
    if (!validateOrderAudit(data.orderAudit)) rejectedSections.push("orderAudit");
  }
  for (const section of BOT_SECTIONS) {
    const raw = data[section];
    if (raw !== null && raw !== undefined && !validateBotSection(section, raw)) {
      rejectedSections.push(section);
    }
  }

  return {
    valid: rejectedSections.length === 0,
    rejectedSections,
  };
}

/**
 * Retrieves raw data directly from localStorage.
 * @param key The localStorage key.
 * @returns The raw string data or null if not found.
 */
function getDataFromLocalStorage(key: string): string | null {
  if (!browser && typeof localStorage === "undefined") return null;
  return safeLocalStorage.getItem(key);
}

/**
 * Blanks or removes every credential-shaped field on a parsed settings object.
 *
 * Shared by the export path and the restore path (BUG-0721): an unencrypted
 * backup must carry no Class-A credential, and an unencrypted backup that is
 * being restored must not be able to inject one. It never adds a field, so a
 * payload without credentials round-trips unchanged.
 */
function scrubCredentialFields(parsed: Record<string, unknown>): void {
  // Exchange credentials, both shapes. An export taken from a profile that has
  // not been re-saved since FEAT-0333 still carries the venue-indexed block,
  // and "we migrated, so the old field cannot be here" is exactly the
  // assumption that leaks it (BUG-0283).
  if (Array.isArray(parsed.accounts)) {
    for (const account of parsed.accounts) {
      if (!account || typeof account !== "object") continue;
      const entry = account as Record<string, unknown>;
      const keys = entry.keys;
      if (keys && typeof keys === "object") {
        // Blank only the fields that exist: a Bitunix account has no
        // passphrase, and adding one would contradict the per-venue shape
        // `blankKeysFor` documents.
        const keyFields = keys as Record<string, unknown>;
        for (const field of ["key", "secret", "passphrase"]) {
          if (field in keyFields) keyFields[field] = "";
        }
      } else {
        entry.keys = { key: "", secret: "" };
      }
    }
  }
  if (
    parsed.apiKeys &&
    typeof parsed.apiKeys === "object" &&
    !Array.isArray(parsed.apiKeys)
  ) {
    for (const value of Object.values(parsed.apiKeys as Record<string, unknown>)) {
      if (!value || typeof value !== "object") continue;
      const keys = value as Record<string, unknown>;
      for (const field of ["key", "secret", "passphrase"]) {
        if (field in keys) keys[field] = "";
      }
    }
  }
  // User-defined AI providers carry a live key and an endpoint. Blanking only
  // the key is not enough: an empty key with a custom `baseUrl` still routes
  // prompts to that host, so both go (BUG-0721).
  if (Array.isArray(parsed.userProviders)) {
    for (const provider of parsed.userProviders) {
      if (!provider || typeof provider !== "object") continue;
      const entry = provider as Record<string, unknown>;
      if ("apiKey" in entry) entry.apiKey = "";
      if ("baseUrl" in entry) entry.baseUrl = "";
    }
  }
  // Every encrypted store, by prefix: an explicit list is exactly how
  // `encryptedProviderConfigs` was forgotten (BUG-0721).
  for (const key of Object.keys(parsed)) {
    if (/^encrypted/i.test(key)) delete parsed[key];
  }

  // Third-party and AI API keys (SENSITIVE_KEYS inventory + extras).
  for (const key of SENSITIVE_KEYS) {
    if (key in parsed) {
      parsed[key] = "";
    }
  }
  // `openrouterApiKey` is in `SENSITIVE_KEYS`, but an older profile can still
  // carry it in cleartext; being explicit keeps a future edit to the inventory
  // from silently unprotecting an already-exported backup. (An earlier version
  // of this comment credited BUG-0654 for removing the field. BUG-0654 removed
  // `imgurClientId`; this one was never removed.)
  if ("openrouterApiKey" in parsed) parsed.openrouterApiKey = "";
  if ("imgurClientId" in parsed) parsed.imgurClientId = "";
}

/**
 * Hosts a restored settings payload may point at. An unencrypted backup is
 * untrusted input, and a redirect of AI prompts, alerts, or sync traffic to a
 * host the user never chose is the other half of "restore as injection"
 * (BUG-0721). The values are dropped, so the defaults apply again.
 */
const RESTORE_PIVOT_HOSTS = [
  "spacetimedbHost",
  "backendUrl",
  "ollamaCustomHost",
  "customApiUrl",
  "proxyUrl",
  "webhookUrl",
];

/**
 * Strips exchange credentials, API keys, and sensitive tokens from settings JSON
 * for unencrypted backup exports (BUG-0283, BUG-0721).
 */
export function sanitizeSettingsForUnencryptedExport(settingsJson: string | null): string | null {
  if (!settingsJson) return null;
  try {
    const parsed = JSON.parse(settingsJson);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;

    scrubCredentialFields(parsed);
    // The export always carries an explicit empty exchange block, so the
    // file's shape does not depend on whether the profile ever held keys.
    parsed.apiKeys = {
      bitunix: { key: "", secret: "" },
      bitget: { key: "", secret: "", passphrase: "" },
    };

    return JSON.stringify(parsed);
  } catch {
    return null;
  }
}

/**
 * Restore-time counterpart of the export scrubber (BUG-0721). An unencrypted
 * backup is untrusted input: a legitimate one already has every credential
 * blanked, so the only thing this can remove is an injected key. It never adds
 * fields, which keeps a credential-free payload semantically unchanged.
 */
function sanitizeRestoredSettings(settingsJson: string): string | null {
  try {
    const parsed = JSON.parse(settingsJson);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    scrubCredentialFields(parsed);
    for (const host of RESTORE_PIVOT_HOSTS) {
      if (host in parsed) delete parsed[host];
    }
    return JSON.stringify(parsed);
  } catch {
    return null;
  }
}

/**
 * Generates the BackupFile structure containing validated data from localStorage.
 */
async function buildBackupPayloadWithMeta(
  password?: string,
): Promise<{ backupFile: BackupFile; journalIncluded: boolean } | null> {
  if (!browser && typeof localStorage === "undefined") return null;

  // Validation: Ensure we are not backing up garbage
  const getValidatedData = (key: string): string | null => {
    const raw = getDataFromLocalStorage(key);
    if (!raw) return null;
    try {
      JSON.parse(raw); // Check if valid JSON
      return raw;
    } catch {
      console.error(
        `Backup Logic: Detected corrupt JSON for key ${key}. Skipping.`,
      );
      return null;
    }
  };

  let journalPayload: string | null;
  let journalUnavailable = false;
  try {
    // Drain commitQueue via exportAllRecords() BEFORE reading WALs so no
    // in-flight commit is missed or double-counted (H4 / M3).
    const idbRecords = await journalStorageService.exportAllRecords();
    const walCheck = journalStorageService.readAllWals();
    if (!walCheck.ok && walCheck.reason === "corrupt") {
      journalPayload = null;
      journalUnavailable = true;
    } else {
      const walOps = walCheck.ok ? walCheck.allOps : [];
      if (idbRecords.length > 0 || walOps.length > 0) {
        const mergedById = new Map<string, Record<string, unknown>>();
        for (const rec of idbRecords as Array<Record<string, unknown>>) {
          mergedById.set(String(rec.id), rec);
        }
        for (const op of walOps) {
          if (op.op === "clear") {
            mergedById.clear();
          } else if (op.op === "replace") {
            mergedById.clear();
            for (const rec of op.entries as Array<Record<string, unknown>>) {
              mergedById.set(String(rec.id), rec);
            }
          } else if (op.op === "put") {
            mergedById.set(String(op.entry.id), op.entry);
          } else if (op.op === "delete") {
            mergedById.delete(op.id);
          }
        }
        const merged = Array.from(mergedById.values());
        journalPayload =
          merged.length > 0
            ? JSON.stringify(merged)
            : getValidatedData(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY);
      } else {
        journalPayload = getValidatedData(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY);
      }
    }
  } catch (err) {
    console.warn("Backup Logic: IndexedDB export failed, falling back to localStorage:", err);
    const legacy = getValidatedData(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY);
    journalPayload = legacy;
    if (legacy === null) {
      journalUnavailable = true;
    }
  }

  const rawData: BackupData = {
    settings: getValidatedData(CONSTANTS.LOCAL_STORAGE_SETTINGS_KEY),
    presets: getValidatedData(CONSTANTS.LOCAL_STORAGE_PRESETS_KEY),
    journal: journalPayload,
    ...(journalUnavailable ? { journalUnavailable: true } : {}),
    tradeState: getValidatedData(
      CONSTANTS.LOCAL_STORAGE_TRADE_KEY || "cachy_trade_store",
    ),
    theme:
      getDataFromLocalStorage(CONSTANTS.LOCAL_STORAGE_THEME_KEY) ||
      getDataFromLocalStorage("theme"),
    quizState: getValidatedData(CONSTANTS.LOCAL_STORAGE_QUIZ_KEY),
    riskLimits: getValidatedData(CONSTANTS.LOCAL_STORAGE_RISK_KEY),
    paperTrading: getValidatedData(CONSTANTS.LOCAL_STORAGE_PAPER_KEY),
    orderAudit: getValidatedData(CONSTANTS.LOCAL_STORAGE_ORDER_AUDIT_KEY),
    rules: getValidatedData(BOT_STORAGE_KEYS.rules),
    ruleState: getValidatedData(BOT_STORAGE_KEYS.ruleState),
    ruleOrigin: getValidatedData(BOT_STORAGE_KEYS.ruleOrigin),
    grids: getValidatedData(BOT_STORAGE_KEYS.grids),
    gridState: getValidatedData(BOT_STORAGE_KEYS.gridState),
    importUnresolved: exportUnresolved(),
  };

  const backupFile: BackupFile = {
    backupVersion: BACKUP_VERSION,
    timestamp: new Date().toISOString(),
    appName: APP_NAME,
  };

  if (password) {
    const dataString = JSON.stringify(rawData);
    const blob = await cryptoService.encrypt(dataString, password);
    backupFile.encryptedData = blob.ciphertext;
    backupFile.salt = blob.salt;
    backupFile.iv = blob.iv;
    backupFile.kdfHash = blob.kdfHash;
    backupFile.isEncrypted = true;
  } else {
    // Unencrypted backup: sanitize sensitive credentials and API keys (BUG-0283)
    const sanitizedData: BackupData = {
      ...rawData,
      settings: sanitizeSettingsForUnencryptedExport(rawData.settings),
    };
    backupFile.data = sanitizedData;
    backupFile.isEncrypted = false;
  }

  return {
    backupFile,
    journalIncluded: !journalUnavailable,
  };
}

/**
 * Generates the BackupFile structure containing validated data from localStorage.
 */
export async function getBackupPayload(password?: string): Promise<BackupFile | null> {
  const built = await buildBackupPayloadWithMeta(password);
  return built ? built.backupFile : null;
}

/**
 * Creates a JSON backup file of the user's data and triggers a download.
 */
export async function createBackup(
  password?: string,
): Promise<{ downloaded: boolean; journalIncluded: boolean }> {
  if (!browser) return { downloaded: false, journalIncluded: false };

  const built = await buildBackupPayloadWithMeta(password);
  if (!built) return { downloaded: false, journalIncluded: false };

  const jsonString = JSON.stringify(built.backupFile, null, 2);
  const blob = new Blob([jsonString], { type: "application/json" });

  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  const date = new Date().toISOString().split("T")[0];
  link.download = `${APP_NAME}-Backup-${date}.json`;

  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(link.href);
  if (built.journalIncluded) {
    recordExternalBackup();
  }
  return { downloaded: true, journalIncluded: built.journalIncluded };
}

const READ_BACK_TIMEOUT_MS = 15_000;

/**
 * Lifts the restore fence and has the store read the device again. A restored
 * journal replaces what is in memory; after a failure unsaved changes are kept.
 * False if the journal was not read back; the store stays closed while it reads.
 */
async function resumeJournal(restored: boolean): Promise<boolean> {
  const readBack = journalStorageService
    .endRestore(restored ? { discardPending: true } : undefined)
    .catch((err) => {
      console.error("Backup Logic: Failed to reload the journal after a restore:", err);
      return false;
    });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), READ_BACK_TIMEOUT_MS);
  });
  try {
    return await Promise.race([readBack, timedOut]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Restores user data from a JSON backup file content.
 * This function writes the data to localStorage and then triggers a page reload.
 * @param jsonContent The string content of the uploaded JSON file.
 * @param password Optional password for encrypted backups.
 * @returns An object indicating success or failure with a message and optional rejected sections.
 */
export async function restoreFromBackup(
  jsonContent: string,
  password?: string,
): Promise<RestoreResult> {
  if (!browser && typeof localStorage === "undefined") {
    return {
      success: false,
      message: "Backup can only be restored in a browser environment.",
    };
  }

  let done: { success: boolean; message: string } | undefined;
  let journalRestored = false;
  let fenced = false;
  try {
    const backup: BackupFile = JSON.parse(jsonContent);

    // --- Validation ---
    if (backup.appName !== APP_NAME) {
      return {
        success: false,
        message: "This backup file is not for this application.",
      };
    }
    if (!backup.backupVersion || backup.backupVersion > BACKUP_VERSION) {
      return {
        success: false,
        message: `Unsupported backup version. This app supports up to version ${BACKUP_VERSION}.`,
      };
    }

    let data: BackupData | undefined;

    if (backup.isEncrypted) {
      if (!password) {
        return {
          success: false,
          message: "app.backupPasswordRequired",
          needsPassword: true,
        };
      }

      try {
        let decryptedJson: string;

        // Legacy Support for Version 2 (and 1 if encrypted)
        // V3 also supports weak encryption if it was created before this patch, but marked as V3.
        // New CryptoService handles legacy via CBC fallback if method is AES-CBC.
        // We defaults to AES-CBC for backups < V4 if needed, but usually explicit.

        let method: "AES-GCM" | "AES-CBC" = "AES-GCM"; // Default for V4
        if (backup.backupVersion < 4) {
          method = "AES-CBC";
        }

        if (!backup.encryptedData || !backup.salt || !backup.iv) {
          return {
            success: false,
            message: "Invalid encrypted backup file format (Missing Salt/IV).",
          };
        }

        // The declared KDF is attacker-controlled input. A value outside the
        // two hashes this build can produce would silently downgrade the
        // derivation (SHA-1 is still reachable in the legacy fallback), so it
        // is refused rather than passed through (BUG-0721).
        const declaredKdfHash: unknown = backup.kdfHash;
        if (
          declaredKdfHash != null &&
          declaredKdfHash !== "SHA-256" &&
          declaredKdfHash !== "SHA-512"
        ) {
          return {
            success: false,
            message:
              "Invalid backup file format (Unsupported key derivation hash).",
          };
        }

        decryptedJson = await cryptoService.decrypt({
          ciphertext: backup.encryptedData,
          salt: backup.salt,
          iv: backup.iv,
          method: method,
          kdfHash: (declaredKdfHash ?? undefined) as
            | "SHA-256"
            | "SHA-512"
            | undefined
        }, password);

        data = JSON.parse(decryptedJson);
      } catch {
        return {
          success: false,
          message: "app.backupWrongPassword",
        };
      }
    } else {
      data = backup.data;
    }

    if (!data) {
      return {
        success: false,
        message: "Invalid backup file format: Missing data.",
      };
    }

    // --- Strict Structural & Schema Validation (BUG-0284) ---
    const validation = validateBackupSections(data);
    if (!validation.valid) {
      return {
        success: false,
        message: "app.backupRejected",
        messageParams: { sections: validation.rejectedSections.join(", ") },
        rejectedSections: validation.rejectedSections,
      };
    }

    // --- Restore to localStorage (Fail-Closed: Only executed after all validations pass) ---
    // Backups from FULL_REPLACE_SINCE on are complete by schema: an absent field means
    // "was empty", so remove it (full replace, BUG-0621). Older backups may
    // predate fields, so they keep merge behavior and only write present
    // fields — restoring a pre-feature backup must not wipe newer stores.
    // A new payload field needs a BACKUP_VERSION bump and its own threshold here,
    // or restoring an older backup wipes it.
    const fullReplace = backup.backupVersion >= FULL_REPLACE_SINCE;

    // An unencrypted backup is untrusted input. The export path blanks every
    // credential before writing, so a legitimate unencrypted file carries
    // none; re-running the same scrubber here rejects an injected key rather
    // than writing it into localStorage (BUG-0721). Encrypted backups are
    // trusted by the password the user just supplied. A `null` settings
    // section is legitimate (the exporter writes null when the live store is
    // corrupt) and is not a reason to reject the other sections.
    let settingsPayload: string | null = data.settings ?? null;
    if (!backup.isEncrypted && data.settings != null) {
      settingsPayload = sanitizeRestoredSettings(data.settings);
      if (settingsPayload === null) {
        return {
          success: false,
          message: "app.backupRejected",
          messageParams: { sections: "settings" },
          rejectedSections: ["settings"],
        };
      }
    }

    const restoreField = (raw: string | null | undefined, key: string) => {
      if (raw) {
        safeLocalStorage.setItem(key, raw);
      } else if (fullReplace) {
        safeLocalStorage.removeItem(key);
      }
    };

    // FEAT-1079: rows hold the daily limit until the trader discards them, so a
    // restore only ever adds to them, so this section is not a full-replace
    // field. Version 6 makes builds without the hold refuse the file. They are written
    // before the journal: a failure then leaves a hold too many, never one
    // missing. Unreadable stored text refuses them, or they would be lost.
    const heldRows = data.importUnresolved ? parseRows(data.importUnresolved).rows : [];
    const heldRefused = {
      success: false,
      message: "app.backupRejected",
      messageParams: { sections: "importUnresolved" },
      rejectedSections: ["importUnresolved"],
    };

    // Restore journal FIRST before mutating settings/presets or clearing WALs so
    // a validation or IDB failure never drops WAL entries or causes partial restore (H1, H4, H6).
    if (!data.journal && !addUnresolved(heldRows)) return heldRefused;
    if (data.journal) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(data.journal);
      } catch {
        return {
          success: false,
          message: "app.backupRejected",
          messageParams: { sections: "journal" },
          rejectedSections: ["journal"],
        };
      }
      const entriesArray = Array.isArray(parsed)
        ? parsed
        : parsed &&
            typeof parsed === "object" &&
            Array.isArray((parsed as { entries?: unknown }).entries)
          ? (parsed as { entries: unknown[] }).entries
          : null;
      if (entriesArray === null) {
        return {
          success: false,
          message: "app.backupRejected",
          messageParams: { sections: "journal" },
          rejectedSections: ["journal"],
        };
      }
      for (const item of entriesArray) {
        if (!item || typeof item !== "object" || Array.isArray(item)) {
          return {
            success: false,
            message: "app.backupRejected",
            messageParams: { sections: "journal" },
            rejectedSections: ["journal"],
          };
        }
        const id = (item as { id?: unknown }).id;
        if (!((typeof id === "string" && id !== "") || (typeof id === "number" && Number.isFinite(id)))) {
          return {
            success: false,
            message: "app.backupRejected",
            messageParams: { sections: "journal" },
            rejectedSections: ["journal"],
          };
        }
      }
      if (!addUnresolved(heldRows)) return heldRefused;
      // Pending changes are written first where the device accepts them, so a
      // failed restore cannot lose them. A failing save must not stop the restore
      // that may be its remedy.
      await journalStorageService.requestStoreFlush().catch((err) => {
        console.warn("Backup Logic: Could not save pending changes before restore:", err);
      });
      if (!journalStorageService.beginRestore()) {
        return { success: false, message: "A restore is already running." };
      }
      fenced = true;
      if (typeof indexedDB !== "undefined") {
        try {
          const committed = await journalStorageService.commitChanges(
            { replaceAll: entriesArray },
            undefined,
            undefined,
            { restore: true },
          );
          if (committed === false) throw new Error("Journal restore was superseded");
          // From here the device holds the restored journal.
          journalRestored = true;
          safeLocalStorage.removeItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY);
        } catch (err) {
          console.error("Backup Logic: Failed to restore journal to IndexedDB:", err);
          return {
            success: false,
            message: "Failed to restore journal to storage.",
          };
        }
      } else {
        journalStorageService.clearAllWalsSync();
        restoreField(JSON.stringify(entriesArray), CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY);
        journalRestored = true;
      }
    }

    restoreField(settingsPayload, CONSTANTS.LOCAL_STORAGE_SETTINGS_KEY);
    restoreField(data.presets, CONSTANTS.LOCAL_STORAGE_PRESETS_KEY);
    restoreField(data.tradeState, CONSTANTS.LOCAL_STORAGE_TRADE_KEY || "cachy_trade_store");
    if (data.theme) {
      const sanitizedTheme = data.theme.replace(/^"|"$/g, "").trim();
      safeLocalStorage.setItem(CONSTANTS.LOCAL_STORAGE_THEME_KEY, sanitizedTheme);
      safeLocalStorage.setItem("theme", sanitizedTheme);
    } else if (fullReplace) {
      safeLocalStorage.removeItem(CONSTANTS.LOCAL_STORAGE_THEME_KEY);
      safeLocalStorage.removeItem("theme");
    }
    restoreField(data.quizState, CONSTANTS.LOCAL_STORAGE_QUIZ_KEY);
    restoreField(data.riskLimits, CONSTANTS.LOCAL_STORAGE_RISK_KEY);
    restoreField(data.paperTrading, CONSTANTS.LOCAL_STORAGE_PAPER_KEY);
    restoreField(data.orderAudit, CONSTANTS.LOCAL_STORAGE_ORDER_AUDIT_KEY);
    for (const section of BOT_SECTIONS) {
      if (section !== "importUnresolved") restoreField(data[section], BOT_STORAGE_KEYS[section]);
    }

    done = {
      success: true,
      message: "Restore successful! The application will now reload.",
    };
    return done;
  } catch (error) {
    console.error("Failed to parse or restore backup file.", error);
    done = {
      success: false,
      message: journalRestored
        ? "The journal was restored, but the rest of the backup could not be applied."
        : "The selected file is not a valid backup file.",
    };
    return done;
  } finally {
    // Also when a later section failed: memory must not stay on the old journal.
    if (fenced || journalRestored) {
      const readBack = await resumeJournal(journalRestored);
      // Only a restored journal can be reported as not read back.
      if (!readBack && journalRestored && done) {
        done.message = done.success
          ? "app.restoreReadbackFailed"
          : "app.restorePartialReadbackFailed";
      }
    }
  }
}
