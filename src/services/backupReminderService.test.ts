// @vitest-environment jsdom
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

import { beforeEach, describe, expect, it, vi } from "vitest";
import { CONSTANTS } from "../lib/constants";
import {
  BACKUP_REMINDER_INTERVAL_MS,
  BACKUP_REMINDER_MIN_ENTRIES,
  BACKUP_REMINDER_SNOOZE_MS,
  getBackupReminderStatus,
  readBackupReminderState,
  recordExternalBackup,
  snoozeBackupReminder,
  subscribeBackupReminder,
} from "./backupReminderService";

describe("FEAT-0966 — backupReminderService", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("stays hidden when journal has fewer than BACKUP_REMINDER_MIN_ENTRIES entries", () => {
    const now = Date.UTC(2026, 6, 1);
    const status = getBackupReminderStatus(BACKUP_REMINDER_MIN_ENTRIES - 1, now);
    expect(status.shouldShow).toBe(false);
    expect(status.neverBackedUp).toBe(true);
    expect(status.nextCheckAt).toBeNull();
  });

  it("shows neverBackedUp reminder once entryCount reaches threshold", () => {
    const now = Date.UTC(2026, 6, 1);
    const status = getBackupReminderStatus(BACKUP_REMINDER_MIN_ENTRIES, now);
    expect(status.shouldShow).toBe(true);
    expect(status.neverBackedUp).toBe(true);
    expect(status.daysSinceBackup).toBeNull();
    expect(status.nextCheckAt).toBeNull();
  });

  it("hides reminder after recordExternalBackup and becomes overdue after 30 days", () => {
    const t0 = Date.UTC(2026, 0, 1);
    const listener = vi.fn();
    const unsub = subscribeBackupReminder(listener);

    recordExternalBackup(t0);
    expect(listener).toHaveBeenCalledTimes(1);

    const before30d = getBackupReminderStatus(15, t0 + BACKUP_REMINDER_INTERVAL_MS - 1000);
    expect(before30d.shouldShow).toBe(false);
    expect(before30d.neverBackedUp).toBe(false);
    expect(before30d.daysSinceBackup).toBe(29);
    expect(before30d.nextCheckAt).toBe(t0 + BACKUP_REMINDER_INTERVAL_MS);

    const at30d = getBackupReminderStatus(15, t0 + BACKUP_REMINDER_INTERVAL_MS);
    expect(at30d.shouldShow).toBe(true);
    expect(at30d.neverBackedUp).toBe(false);
    expect(at30d.daysSinceBackup).toBe(30);
    expect(at30d.nextCheckAt).toBeNull();

    unsub();
  });

  it("snoozes reminder for 14 days without losing lastBackupAt", () => {
    const t0 = Date.UTC(2026, 0, 1);
    recordExternalBackup(t0);
    const overdueAt = t0 + BACKUP_REMINDER_INTERVAL_MS + 86_400_000;
    expect(getBackupReminderStatus(20, overdueAt).shouldShow).toBe(true);

    snoozeBackupReminder(overdueAt);
    const whileSnoozed = getBackupReminderStatus(20, overdueAt + BACKUP_REMINDER_SNOOZE_MS - 1000);
    expect(whileSnoozed.shouldShow).toBe(false);
    expect(whileSnoozed.lastBackupAt).toBe(t0);
    expect(whileSnoozed.nextCheckAt).toBe(overdueAt + BACKUP_REMINDER_SNOOZE_MS);

    const afterSnooze = getBackupReminderStatus(20, overdueAt + BACKUP_REMINDER_SNOOZE_MS);
    expect(afterSnooze.shouldShow).toBe(true);
    expect(afterSnooze.daysSinceBackup).toBe(45);
    expect(afterSnooze.nextCheckAt).toBeNull();
  });

  it("handles corrupt JSON and future-skewed timestamps safely", () => {
    const now = Date.UTC(2026, 6, 1);
    localStorage.setItem(CONSTANTS.LOCAL_STORAGE_BACKUP_REMINDER_KEY, "{corrupt");
    expect(readBackupReminderState(now)).toEqual({ lastBackupAt: null, snoozedUntil: null });

    localStorage.setItem(
      CONSTANTS.LOCAL_STORAGE_BACKUP_REMINDER_KEY,
      JSON.stringify({
        lastBackupAt: now + 365 * 86_400_000,
        snoozedUntil: now + 365 * 86_400_000,
      }),
    );
    expect(readBackupReminderState(now)).toEqual({ lastBackupAt: null, snoozedUntil: null });
    expect(getBackupReminderStatus(12, now).shouldShow).toBe(true);
  });
});
