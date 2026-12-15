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
 * Proactive local external-backup reminder state (FEAT-0966).
 *
 * Class A metadata only: stores the last manual JSON/CSV export timestamp and
 * optional snooze deadline in `localStorage` so the user is reminded locally
 * when no external backup has been exported for 30 days.
 */

import { CONSTANTS } from "../lib/constants";

export const BACKUP_REMINDER_INTERVAL_MS = 30 * 24 * 60 * 60 * 1000;
export const BACKUP_REMINDER_SNOOZE_MS = 14 * 24 * 60 * 60 * 1000;
export const BACKUP_REMINDER_MIN_ENTRIES = 10;

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const CLOCK_SKEW_TOLERANCE_MS = 60_000;

export interface BackupReminderState {
  lastBackupAt: number | null;
  snoozedUntil: number | null;
}

export interface BackupReminderStatus {
  shouldShow: boolean;
  neverBackedUp: boolean;
  daysSinceBackup: number | null;
  lastBackupAt: number | null;
  nextCheckAt: number | null;
}

const listeners = new Set<() => void>();

function notifyListeners(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // Keep other listeners running
    }
  }
}

export function subscribeBackupReminder(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function isValidNonNegativeFinite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function writeBackupReminderState(state: BackupReminderState): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(
      CONSTANTS.LOCAL_STORAGE_BACKUP_REMINDER_KEY,
      JSON.stringify(state),
    );
  } catch {
    // Best-effort metadata persistence; never block exports or UI rendering.
  }
}

export function readBackupReminderState(now = Date.now()): BackupReminderState {
  try {
    if (typeof localStorage === "undefined") {
      return { lastBackupAt: null, snoozedUntil: null };
    }
    const raw = localStorage.getItem(CONSTANTS.LOCAL_STORAGE_BACKUP_REMINDER_KEY);
    if (!raw) {
      return { lastBackupAt: null, snoozedUntil: null };
    }
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { lastBackupAt: null, snoozedUntil: null };
    }
    const record = parsed as Record<string, unknown>;
    const lastBackupAt =
      isValidNonNegativeFinite(record.lastBackupAt) &&
      record.lastBackupAt <= now + CLOCK_SKEW_TOLERANCE_MS
        ? record.lastBackupAt
        : null;
    const snoozedUntil =
      isValidNonNegativeFinite(record.snoozedUntil) &&
      record.snoozedUntil <= now + BACKUP_REMINDER_SNOOZE_MS + CLOCK_SKEW_TOLERANCE_MS
        ? record.snoozedUntil
        : null;
    return { lastBackupAt, snoozedUntil };
  } catch {
    return { lastBackupAt: null, snoozedUntil: null };
  }
}

export function recordExternalBackup(now = Date.now()): BackupReminderState {
  const next: BackupReminderState = {
    lastBackupAt: now,
    snoozedUntil: null,
  };
  writeBackupReminderState(next);
  notifyListeners();
  return next;
}

export function snoozeBackupReminder(
  now = Date.now(),
  snoozeMs = BACKUP_REMINDER_SNOOZE_MS,
): BackupReminderState {
  const current = readBackupReminderState(now);
  const next: BackupReminderState = {
    lastBackupAt: current.lastBackupAt,
    snoozedUntil: now + snoozeMs,
  };
  writeBackupReminderState(next);
  notifyListeners();
  return next;
}

export function getBackupReminderStatus(
  entryCount: number,
  now = Date.now(),
  intervalMs = BACKUP_REMINDER_INTERVAL_MS,
): BackupReminderStatus {
  const state = readBackupReminderState(now);
  const daysSinceBackup =
    state.lastBackupAt !== null
      ? Math.max(0, Math.floor((now - state.lastBackupAt) / MS_PER_DAY))
      : null;

  if (entryCount < BACKUP_REMINDER_MIN_ENTRIES) {
    return {
      shouldShow: false,
      neverBackedUp: state.lastBackupAt === null,
      daysSinceBackup,
      lastBackupAt: state.lastBackupAt,
      nextCheckAt: null,
    };
  }

  if (state.snoozedUntil !== null && now < state.snoozedUntil) {
    return {
      shouldShow: false,
      neverBackedUp: state.lastBackupAt === null,
      daysSinceBackup,
      lastBackupAt: state.lastBackupAt,
      nextCheckAt: state.snoozedUntil,
    };
  }

  if (state.lastBackupAt === null) {
    return {
      shouldShow: true,
      neverBackedUp: true,
      daysSinceBackup: null,
      lastBackupAt: null,
      nextCheckAt: null,
    };
  }

  const overdue = now - state.lastBackupAt >= intervalMs;
  return {
    shouldShow: overdue,
    neverBackedUp: false,
    daysSinceBackup,
    lastBackupAt: state.lastBackupAt,
    nextCheckAt: overdue ? null : state.lastBackupAt + intervalMs,
  };
}
