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

import { get } from "svelte/store";
import { _ } from "../../locales/i18n";
import { toastService } from "../toastService.svelte";

/** In memory only; the keys are held by the settings store anyway. */
const announced = new Set<string>();

/**
 * Says once per key that a venue refused the private login (ADR-0040). The
 * account read that would report it is off in paper mode.
 */
export function noticeRejectedLogin(venue: string, apiKey: string): void {
  const id = `${venue}:${apiKey}`;
  if (announced.has(id)) return;
  announced.add(id);
  toastService.error(get(_)("connection.loginRejected", { values: { venue } }), 10_000);
}
