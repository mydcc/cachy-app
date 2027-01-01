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

import { bitunixWs } from "../bitunixWs";
import { bitgetWs, bitgetWsPrivate } from "../bitgetWs";
import type { ExchangeId } from "./types";

/**
 * FEAT-0018 conformance harness.
 *
 * The conformance suite must stay adapter-agnostic: shipping a third exchange
 * must NOT touch `adapterConformance.test.ts`. Every adapter that participates
 * supplies exactly one of these, so the suite drives the transport through the
 * harness instead of branching on `adapter.id`. One map entry per adapter keeps
 * the suite's AC "adding an adapter requires no change to the suite itself".
 */
export interface AdapterTestHarness {
    /**
     * Open the socket(s) this suite drives. The Bitget harness deliberately
     * opens only the public socket: the conformance cases inject private
     * fixtures directly, and the private lifecycle has its own suite. Calling
     * this is not the same as `adapter.connection.connect` for that reason.
     */
    connect(force?: boolean): void;
    /** The market-data socket whose silence the suite measures (ADR-0040). */
    getPublicSocket(): WebSocket | null;
    /** The authenticated socket the suite drives onopen / close against. */
    getPrivateSocket(): WebSocket | null;
    /** Adds a market-data subscription the venue does not hold yet. */
    subscribeNew(): void;
    /** Opens the venue's private stream, if `connect` did not, and returns it. */
    openPrivateStream(): WebSocket | null;
    /** The venue's answer to a login it accepts. */
    readonly acceptedLoginFrame: string;
    /** The venue's answer to a login with a key it refuses. */
    readonly rejectedLoginFrame: string;
    /**
     * Feed the login-success frame the adapter expects so it begins subscribing
     * to private channels. Adapters that log in autonomously leave this a no-op.
     */
    simulateLogin(inject: (raw: string) => void): void;
    /** Timer advance (ms) that guarantees a reconnect has settled. */
    readonly reconnectBackoffMs: number;
    /** Count of public channel subscriptions currently held by the venue. */
    getSubscriptionCount(): number;
}

/** A closed socket is replaced on the supervisor's next tick (ADR-0040). */
const RECONNECT_BACKOFF_MS = 1000;

const bitunixHarness: AdapterTestHarness = {
    connect(force?: boolean) {
        // `connect` is public on the service; no visibility bypass required.
        bitunixWs.connect(force);
    },
    getPublicSocket() {
        // @ts-expect-error bypass private visibility for the conformance suite
        return bitunixWs.wsPublic as WebSocket | null;
    },
    getPrivateSocket() {
        // @ts-expect-error bypass private visibility for the conformance suite
        return bitunixWs.wsPrivate as WebSocket | null;
    },
    subscribeNew() {
        bitunixWs.subscribe("ETHUSDT", "price");
    },
    openPrivateStream() {
        bitunixWs.connect();
        // @ts-expect-error bypass private visibility for the conformance suite
        return bitunixWs.wsPrivate as WebSocket | null;
    },
    acceptedLoginFrame: JSON.stringify({ op: "login", data: { nonce: "n", result: true } }),
    rejectedLoginFrame: JSON.stringify({ op: "login", data: { nonce: "n", result: false } }),
    simulateLogin(inject: (raw: string) => void) {
        // Account frames are booked only after the venue confirms the login.
        inject(this.acceptedLoginFrame);
    },
    reconnectBackoffMs: RECONNECT_BACKOFF_MS,
    getSubscriptionCount() {
        return bitunixWs.pendingSubscriptions.size;
    },
};

const bitgetHarness: AdapterTestHarness = {
    connect(force?: boolean) {
        // `connect` is public on the service; no visibility bypass required.
        bitgetWs.connect(force);
    },
    getPublicSocket() {
        // @ts-expect-error bypass private visibility for the conformance suite
        return bitgetWs.ws as WebSocket | null;
    },
    getPrivateSocket() {
        // @ts-expect-error bypass private visibility for the conformance suite
        return bitgetWs.ws as WebSocket | null;
    },
    subscribeNew() {
        // Bitget has no "price" channel and drops it before any socket logic.
        bitgetWs.subscribe("ETHUSDT", "ticker");
    },
    openPrivateStream() {
        bitgetWsPrivate.connect(true);
        // @ts-expect-error bypass private visibility for the conformance suite
        return bitgetWsPrivate.ws as WebSocket | null;
    },
    acceptedLoginFrame: JSON.stringify({ event: "login", code: "00000" }),
    rejectedLoginFrame: JSON.stringify({ event: "login", code: 30005, msg: "Invalid API key" }),
    simulateLogin(inject: (raw: string) => void) {
        // Account frames arrive on the private socket only, once logged in.
        (this.openPrivateStream() as unknown as { onopen?: () => void }).onopen?.();
        inject(JSON.stringify({ event: "login", code: "00000" }));
    },
    reconnectBackoffMs: RECONNECT_BACKOFF_MS,
    getSubscriptionCount() {
        return bitgetWs.subscriptions.size;
    },
};

/** One harness per adapter id — the suite reads from this, never the adapters. */
export const adapterTestHarnesses: Record<ExchangeId, AdapterTestHarness> = {
    bitunix: bitunixHarness,
    bitget: bitgetHarness,
};
