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
 * FEAT-0967 — the account-sync owner in shadow mode, without its lifecycle.
 *
 * Each reconciliation reads positions and resting orders from the venue and
 * compares them with what the store holds — the store that push and the
 * existing panel reads keep. Agreement under the current epoch stamps the
 * input confirmed; disagreement marks it divergent until the next agreement.
 * The read is never written to the store: in shadow mode the account picture
 * the trader sees and the gate checks is exactly what it was before.
 *
 * A read that failed, came back under another epoch or after a reset, was
 * overtaken by a later read, raced a store write, met a lane the store has
 * not been written since its reset, or could not prove completeness confirms
 * nothing and diverges from nothing (ADR-0037: an empty list counts only from
 * a successful current read — on either side).
 *
 * The comparison covers the fields that define exposure and protection
 * (see the entry builders in `bitunixAccountShadow.svelte.ts`). A stamp
 * confirms those fields; continuously moving ones that no push carries
 * (mark, liquidation price, unrealised PnL) are not compared.
 */

import { Decimal } from "decimal.js";
import type { OrderGateVerdict, OrderIntent } from "../orderGate";
import type { ShadowLog } from "./shadowLog";
import {
    classifyIntent,
    evaluateSyncCondition,
    type InputFailure,
    type ReadStamp,
    type SyncCondition,
} from "./syncCondition";

/** One entry reduced to what identifies it and what would make two copies differ. */
export interface Entry {
    id: string;
    shape: string;
}

export type ListRead =
    | { ok: true; entries: Entry[]; complete: boolean }
    /** `reason` is what the report shows for an inconclusive cycle: a silent failure must be diagnosable. */
    | { ok: false; reason?: string };

export interface EpochSource {
    readonly seq: number;
}

type ListInput = "positions" | "openOrders";

/**
 * The store's lane as it stands, and a revision of it: 0 while nothing has
 * been written since the reset, otherwise a value that changes whenever the
 * compared content does — a write that leaves it as it was (a panel read of
 * the same book, a mark-price push) is no race with a reconciliation.
 */
export interface StoreLane {
    entries: Entry[];
    revision: number;
}

/** 32-bit FNV-1a of a lane's compared content; never 0, which means untouched. */
export function laneRevision(entries: Entry[]): number {
    const text = fingerprint(entries);
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i += 1) {
        h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
    }
    return (h >>> 0) || 1;
}

export interface AccountShadowDeps {
    epoch: EpochSource;
    log: ShadowLog;
    now: () => number;
    readVenue: Record<ListInput, () => Promise<ListRead>>;
    readStore: Record<ListInput, () => StoreLane>;
    /** The balance owner's last confirmed read (`liveBalanceSync`). */
    balanceStamp: () => ReadStamp | null;
}

export function decimalShape(value: Decimal.Value | null | undefined): string {
    if (value === null || value === undefined || value === "") return "0";
    try {
        return new Decimal(value).toString();
    } catch {
        return `unreadable:${String(value)}`;
    }
}

function fingerprint(entries: Entry[]): string {
    return entries
        .map((e) => `${e.id}=${e.shape}`)
        .sort()
        .join(";");
}

/** Counts and ids only; the shapes stay out of the record. */
export function describeDifference(store: Entry[], venue: Entry[]): string {
    const storeById = new Map(store.map((e) => [e.id, e.shape]));
    const venueById = new Map(venue.map((e) => [e.id, e.shape]));
    const onlyVenue = [...venueById.keys()].filter((id) => !storeById.has(id));
    const onlyStore = [...storeById.keys()].filter((id) => !venueById.has(id));
    const changed = [...venueById.keys()].filter(
        (id) => storeById.has(id) && storeById.get(id) !== venueById.get(id),
    );
    return `store ${store.length}, venue ${venue.length}; only venue [${onlyVenue.join(",")}]; only store [${onlyStore.join(",")}]; changed [${changed.join(",")}]`;
}

export class AccountShadow {
    private stamps: Record<ListInput, ReadStamp | null> = { positions: null, openOrders: null };
    private divergent: Record<ListInput | "balance", boolean> = {
        balance: false,
        positions: false,
        openOrders: false,
    };
    private lastAgreed: Record<ListInput, string | null> = { positions: null, openOrders: null };
    /** Bumped by every reset; a read issued before it describes nothing now. */
    private generation = 0;
    private issued: Record<ListInput, number> = { positions: 0, openOrders: 0 };
    private applied: Record<ListInput, number> = { positions: 0, openOrders: 0 };

    constructor(private readonly deps: AccountShadowDeps) {}

    /**
     * The account or its keys changed: nothing read before confirms anything
     * and every answer still on its way is dropped. A stamp of an earlier
     * epoch stays — it is what lets a refusal say "read under the previous
     * account, N s ago" instead of "never read" (ADR-0037 rule 4); one that
     * would still look current is withdrawn.
     */
    resetForEpoch(): void {
        this.generation += 1;
        const seq = this.deps.epoch.seq;
        const keep = (s: ReadStamp | null) => (s !== null && s.epoch !== seq ? s : null);
        this.stamps = { positions: keep(this.stamps.positions), openOrders: keep(this.stamps.openOrders) };
        this.divergent = { balance: false, positions: false, openOrders: false };
        this.lastAgreed = { positions: null, openOrders: null };
    }

    condition(): SyncCondition {
        return {
            balance: { stamp: this.deps.balanceStamp(), divergent: this.divergent.balance },
            positions: { stamp: this.stamps.positions, divergent: this.divergent.positions },
            openOrders: { stamp: this.stamps.openOrders, divergent: this.divergent.openOrders },
        };
    }

    /** Fed by the balance owner after each of its reads. */
    noteBalance(outcome: "agree" | "diverge" | "inconclusive", detail = ""): void {
        if (outcome === "agree") this.divergent.balance = false;
        if (outcome === "diverge") this.divergent.balance = true;
        this.deps.log.noteCycle("balance", outcome, detail);
    }

    async reconcile(input: ListInput): Promise<void> {
        const { epoch, log, now } = this.deps;
        const startedEpoch = epoch.seq;
        const startedGeneration = this.generation;
        const token = ++this.issued[input];
        const startedAt = now();
        const before = this.deps.readStore[input]().revision;
        let read: ListRead;
        try {
            read = await this.deps.readVenue[input]();
        } catch {
            read = { ok: false };
        }
        // Another account's (or another key's) answer describes nothing now.
        if (epoch.seq !== startedEpoch || this.generation !== startedGeneration) return;
        // A later read already landed: it is the better answer, agree or not.
        if (token <= this.applied[input]) return;
        this.applied[input] = token;
        if (!read.ok) return log.noteCycle(input, "inconclusive", read.reason ?? "read failed");
        if (!read.complete) return log.noteCycle(input, "inconclusive", "page may be incomplete");

        const store = this.deps.readStore[input]();
        // Untouched since the reset: an empty lane is no claim to compare.
        if (store.revision === 0) return log.noteCycle(input, "inconclusive", "store untouched");
        // A push or a panel read changed the lane while this was in flight.
        if (store.revision !== before) return log.noteCycle(input, "inconclusive", "store changed during read");

        const held = fingerprint(store.entries);
        const venue = fingerprint(read.entries);
        if (venue === held) {
            this.stamps[input] = { at: startedAt, epoch: startedEpoch };
            this.divergent[input] = false;
            const previous = this.lastAgreed[input];
            this.lastAgreed[input] = venue;
            if (previous !== null && previous !== venue) log.noteActivity();
            log.noteCycle(input, "agree");
            return;
        }
        this.divergent[input] = true;
        log.noteCycle(input, "diverge", describeDifference(store.entries, read.entries));
    }

    /**
     * What ADR-0037 rule 2 would have done with this intent. Records only;
     * the verdict passed in is the one the gate already reached.
     */
    observe(intent: OrderIntent, verdict: OrderGateVerdict): InputFailure[] {
        const { displayed } = intent;
        if (displayed.paperMode === true || displayed.provider !== "bitunix") return [];
        const risk = classifyIntent(intent);
        if (risk !== "increasing") {
            this.deps.log.noteIntent(null, risk === "unclassified");
            return [];
        }
        const failures = evaluateSyncCondition(this.condition(), this.deps.epoch.seq, this.deps.now());
        this.deps.log.noteIntent(
            failures.length === 0
                ? null
                : {
                      at: this.deps.now(),
                      kind: intent.kind,
                      origin: intent.origin ?? "manual",
                      symbol: displayed.symbol,
                      gateRefused: !verdict.approved,
                      failures,
                  },
        );
        return failures;
    }
}
