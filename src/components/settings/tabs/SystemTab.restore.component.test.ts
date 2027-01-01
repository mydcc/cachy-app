// @vitest-environment happy-dom
/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify it under
 * the terms of the GNU Affero General Public License as published by the Free
 * Software Foundation, either version 3 of the License, or (at your option) any
 * later version.
 *
 * This program is distributed in the hope that it will be useful, but WITHOUT
 * ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS
 * FOR A PARTICULAR PURPOSE. See the GNU Affero General Public License for more
 * details.
 *
 * You should have received a copy of the GNU Affero General Public License along
 * with this program. If not, see <https://www.gnu.org/licenses/>.
 */

/**
 * BUG-0948 — the Load Backup card must be reachable and activatable by keyboard.
 *
 * happy-dom does not turn Enter/Space on a button into a click (checked against
 * 21.0.4), so the keys cannot be dispatched here. What the test pins is the
 * mechanism the browser keys off: a native, focusable `<button>` whose text is
 * its accessible name, and whose activation clicks the hidden file input. The
 * old markup was a `<label>` around a `display: none` input, so there was no
 * button at all and the first test fails on it.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "svelte";
import en from "../../../locales/locales/en.json";

vi.mock("../../../locales/i18n", async () => {
  const { readable } = await import("svelte/store");
  const translate = (key: string) => {
    let value: unknown = en;
    for (const part of key.split(".")) {
      value = (value as Record<string, unknown>)?.[part];
    }
    return typeof value === "string" ? value : key;
  };
  return { _: readable(translate), locale: readable("en") };
});

const settingsMock = vi.hoisted(() => ({
  showTooltips: true,
  debugMode: false,
  enableNetworkLogs: false,
  enableTelemetry: false,
  forceEnglishTechnicalTerms: false,
  hotkeyMode: "mode1",
}));
vi.mock("../../../stores/settings.svelte", () => ({ settingsState: settingsMock }));

const uiMock = vi.hoisted(() => ({
  settingsSystemSubTab: "data",
  showError: vi.fn(),
  showFeedback: vi.fn(),
}));
vi.mock("../../../stores/ui.svelte", () => ({ uiState: uiMock }));

const modalMock = vi.hoisted(() => ({
  show: vi.fn(async () => true),
}));
vi.mock("../../../stores/modal.svelte", () => ({ modalState: modalMock }));

vi.mock("../../../stores/onboarding.svelte", () => ({
  onboardingState: { triggerStartWithDelay: vi.fn() },
}));
vi.mock("../../../services/toastService.svelte", () => ({
  toastService: { success: vi.fn(), error: vi.fn() },
}));
vi.mock("../../../services/trackingService", () => ({
  applyTelemetryConsent: vi.fn(),
  trackCustomEvent: vi.fn(),
}));
vi.mock("../../../services/autoBackupService.svelte", () => ({
  autoBackupState: { isOpfsSupported: false, lastSnapshotTime: null },
  triggerAutoBackup: vi.fn(),
}));
vi.mock("../../../services/fileTargetBackupService.svelte", () => ({
  fileTargetState: {
    slots: {},
    intervalMinutes: 60,
    permission: "unknown",
  },
  isFileSystemAccessSupported: () => false,
  pickFileTarget: vi.fn(),
  clearFileTarget: vi.fn(),
  setFileTargetInterval: vi.fn(),
  requestFileTargetPermission: vi.fn(),
  MIN_INTERVAL_MINUTES: 5,
  MAX_INTERVAL_MINUTES: 1440,
}));
const backupMock = vi.hoisted(() => ({
  createBackup: vi.fn(),
  restoreFromBackup: vi.fn(async () => ({ success: false, message: "bad file" })),
}));
vi.mock("../../../services/backupService", () => backupMock);
vi.mock("../../../services/appReset", () => ({ wipeLocalData: vi.fn() }));
vi.mock("../../../services/hotkeyService", () => ({
  HOTKEY_ACTIONS: [],
  HOTKEY_CATEGORY_KEYS: {},
  MODE1_MAP: {},
  MODE2_MAP: {},
}));

// The surrounding panels are separate surfaces; only the Data cards of the
// System tab are under test here.
vi.mock("../CalculationSettings.svelte", async () => ({
  default: (await import("../../../tests/helpers/EmptySvelteComponent.svelte")).default,
}));
vi.mock("../../shared/CalculationDashboard.svelte", async () => ({
  default: (await import("../../../tests/helpers/EmptySvelteComponent.svelte")).default,
}));
vi.mock("../../shared/PerformanceMonitor.svelte", async () => ({
  default: (await import("../../../tests/helpers/EmptySvelteComponent.svelte")).default,
}));
vi.mock("../EngineDebugPanel.svelte", async () => ({
  default: (await import("../../../tests/helpers/EmptySvelteComponent.svelte")).default,
}));
vi.mock("../DataMaintenance.svelte", async () => ({
  default: (await import("../../../tests/helpers/EmptySvelteComponent.svelte")).default,
}));
vi.mock("../HotkeySettings.svelte", async () => ({
  default: (await import("../../../tests/helpers/EmptySvelteComponent.svelte")).default,
}));

import SystemTab from "./SystemTab.svelte";

function translation(key: string): string {
  return key
    .split(".")
    .reduce<unknown>((value, part) => (value as Record<string, unknown>)?.[part], en) as string;
}

let host: HTMLElement;
let component: ReturnType<typeof mount> | null = null;

function restoreCard(): HTMLElement {
  return host.querySelector<HTMLElement>('[data-setting-id="system.data.restore"]')!;
}

beforeEach(() => {
  uiMock.settingsSystemSubTab = "data";
  host = document.createElement("div");
  document.body.appendChild(host);
  component = mount(SystemTab, { target: host });
  flushSync();
});

afterEach(() => {
  if (component) unmount(component);
  component = null;
  host.remove();
  vi.clearAllMocks();
});

describe("Restore card keyboard access (BUG-0948)", () => {
  it("is a native button, reachable by focus, named by its visible text", () => {
    const control = restoreCard().querySelector<HTMLElement>("button");

    // The label markup this fixes had no button at all.
    expect(control, "the restore card is not a button").not.toBeNull();
    expect(control!.getAttribute("type")).toBe("button");
    expect(control!.textContent).toContain(translation("settings.system.restore"));
    expect(control!.getAttribute("aria-label")).toBeNull();

    control!.focus();
    expect(document.activeElement).toBe(control);
  });

  it("activation clicks the hidden file input, and a chosen file still restores", async () => {
    const control = restoreCard().querySelector<HTMLElement>("button")!;
    const input = restoreCard().querySelector<HTMLInputElement>('input[type="file"]')!;

    // The input must sit beside the button, not inside it: a click on a
    // button that contains its own file input would be forwarded twice.
    expect(control.contains(input)).toBe(false);
    expect(input.className).toContain("hidden");

    const clickSpy = vi.spyOn(input, "click");
    control.click();
    expect(clickSpy).toHaveBeenCalledTimes(1);

    // The picker's onchange path is untouched by this fix.
    const file = new File([JSON.stringify({ app: "cachy" })], "backup.json", {
      type: "application/json",
    });
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    // Svelte 5 delegates `change` to the root, so the event must bubble.
    input.dispatchEvent(new Event("change", { bubbles: true }));

    await vi.waitFor(() => expect(backupMock.restoreFromBackup).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(uiMock.showError).toHaveBeenCalledWith("bad file"));
  });
});

describe("Restore result (BUG-1083)", () => {
  it("shows the read-back warning as text, not as its key", async () => {
    backupMock.restoreFromBackup.mockResolvedValueOnce({ success: true, message: "app.restoreReadbackFailed" });
    const reload = vi.spyOn(window.location, "reload").mockImplementation(() => {});
    const input = restoreCard().querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, "files", { value: [new File(["{}"], "backup.json")], configurable: true });
    input.dispatchEvent(new Event("change", { bubbles: true }));

    // The first dialog asks for confirmation, the second reports the result.
    await vi.waitFor(() => expect(modalMock.show).toHaveBeenCalledTimes(2));
    expect(modalMock.show.mock.calls[1]).toContain(translation("app.restoreReadbackFailed"));
    reload.mockRestore();
  });
});
