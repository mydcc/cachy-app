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
 * FEAT-0879 stage 3 — what the runtime asks the store (ADR-0031 decisions 3,
 * 6, 7 and 11), as ports so the answers can be faked in tests and so every
 * one of them fails closed.
 */

import type { LiveGridPorts } from "./gridRuntime";
import type { LiveVenueSettings } from "./liveGrid";
import type { LiveGridLimits } from "./liveGridReadiness";

export interface LiveGridPortDeps {
  /** The trader's limits and the opt-in, exactly as stored. */
  limits: () => LiveGridLimits;
  paperEnabled: () => boolean;
  /** The active exchange account, when one is set up. */
  activeAccount: () => { id: string; exchange: string } | undefined;
  /** Whether the policy would ask before this action (FEAT-0024). */
  requires: (action: "place-order" | "cancel-order") => boolean;
  /**
   * The account's settings for one symbol. `null` when they are not known —
   * never a value read for another symbol.
   */
  readVenueSettings: (symbol: string, accountId: string) => Promise<LiveVenueSettings | null>;
}

/** The ports a live grid's start, arming and resume read from the app. */
export function createLiveGridPorts(deps: LiveGridPortDeps): LiveGridPorts {
  return {
    limits: () => deps.limits(),
    executingAccount() {
      // While paper executes, no exchange account does: a live grid must not
      // start and then trade the paper book.
      if (deps.paperEnabled()) return null;
      const account = deps.activeAccount();
      return account === undefined ? null : { id: account.id, venue: account.exchange };
    },
    confirmations: () => ({
      "place-order": deps.requires("place-order"),
      "cancel-order": deps.requires("cancel-order"),
    }),
    async venueSettings(symbol, accountId) {
      try {
        return await deps.readVenueSettings(symbol, accountId);
      } catch {
        // Unknown settings are a refusal, not a reason to guess.
        return null;
      }
    },
  };
}
