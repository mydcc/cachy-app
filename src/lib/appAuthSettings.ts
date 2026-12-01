/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as
 * published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

export interface AppAuthSettingsProvider {
  appAccessToken: string;
  readonly secretsReady: Promise<void>;
}

let settingsProvider: (() => AppAuthSettingsProvider) | null = null;

/**
 * Registers the live settings store without importing `stores/settings.svelte`
 * into `lib/appAuth.ts` (kept in a separate module so `vi.mock("../lib/appAuth")`
 * test mocks do not have to re-export this hook).
 */
export function setAppAuthSettingsProvider(
  provider: (() => AppAuthSettingsProvider) | null,
): void {
  settingsProvider = provider;
}

export function getAppAuthSettingsProvider(): AppAuthSettingsProvider | undefined {
  return settingsProvider?.();
}
