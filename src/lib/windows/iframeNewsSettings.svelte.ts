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

import type { Settings } from "../../stores/settings/settingsTypes";

export type IframeNewsOpenBehavior = Settings["newsOpenBehavior"];

let newsOpenBehaviorProvider = $state<(() => IframeNewsOpenBehavior) | null>(null);

/**
 * Registers the live `newsOpenBehavior` setting without importing
 * `stores/settings.svelte` into `IframeView` (breaks the WindowManager ↔ settings cycle).
 */
export function setIframeNewsOpenBehaviorProvider(
    provider: (() => IframeNewsOpenBehavior) | null,
): void {
    newsOpenBehaviorProvider = provider;
}

export function getIframeNewsOpenBehavior(): IframeNewsOpenBehavior {
    return newsOpenBehaviorProvider?.() ?? "smart";
}
