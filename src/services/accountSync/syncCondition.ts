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

/*
 * FEAT-0967 — ADR-0037 rule 2 as a pure function.
 *
 * A risk-increasing live order needs balance, positions and open orders read
 * under the current account epoch, at most 15 s old, and not contradicted by
 * the last reconciliation. This module only answers "which input fails, and
 * how"; in shadow mode nobody refuses on its answer.
 */

import type { OrderIntent } from "../orderGate";

/** ADR-0037 rule 2: three missed 5 s reconciliations. */
export const ACCOUNT_SYNC_MAX_AGE_MS = 15_000;

export type SyncInput = "balance" | "positions" | "openOrders";

export const SYNC_INPUTS: readonly SyncInput[] = ["balance", "positions", "openOrders"];

/** When an input was last confirmed, and under which account epoch. */
export interface ReadStamp {
    at: number;
    epoch: number;
}

export interface InputState {
    /** The last confirming read, or null when none has landed. */
    stamp: ReadStamp | null;
    /** The last reconciliation disagreed with what the store holds. */
    divergent: boolean;
}

export type SyncCondition = Record<SyncInput, InputState>;

export type FailureState = "absent" | "previousEpoch" | "stale" | "divergent";

export interface InputFailure {
    input: SyncInput;
    state: FailureState;
    /** Age of the last confirming read, when there is one. */
    ageMs?: number;
}

/**
 * ADR-0037 rule 1, as far as the intent itself can tell.
 *
 * `modify` and `bulk` are not classified here: whether a modify increases
 * quantity or widens a stop needs the position it modifies, which the
 * enforcement step brings. Shadow records them as unclassified rather than
 * guessing a direction.
 */
export type RiskClass = "increasing" | "reducing" | "unclassified";

export function classifyIntent(intent: Pick<OrderIntent, "kind">): RiskClass {
    switch (intent.kind) {
        case "open":
        case "add":
        case "grid":
            return "increasing";
        case "reduce":
        case "cancel":
            return "reducing";
        default:
            return "unclassified";
    }
}

/** Every input that does not meet ADR-0037 rule 2 right now; empty when all do. */
export function evaluateSyncCondition(
    condition: SyncCondition,
    epoch: number,
    now: number,
): InputFailure[] {
    const failures: InputFailure[] = [];
    for (const input of SYNC_INPUTS) {
        const { stamp, divergent } = condition[input];
        if (stamp === null) {
            // A disagreement seen before any agreement is still a disagreement.
            failures.push({ input, state: divergent ? "divergent" : "absent" });
            continue;
        }
        const ageMs = now - stamp.at; // audit: safe — epoch-ms age
        if (stamp.epoch !== epoch) failures.push({ input, state: "previousEpoch", ageMs });
        else if (divergent) failures.push({ input, state: "divergent", ageMs });
        else if (!(ageMs <= ACCOUNT_SYNC_MAX_AGE_MS)) failures.push({ input, state: "stale", ageMs });
    }
    return failures;
}
