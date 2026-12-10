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

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

type MockCallback = ((...args: unknown[]) => unknown) | undefined;

// 1. Hoisted variables for capturing callbacks and logger mocks
const {
  mockLogger,
  mockCallbacks
} = vi.hoisted(() => ({
  mockLogger: {
    log: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
  mockCallbacks: {
    onConnect: undefined as MockCallback,
    onConnectError: undefined as MockCallback,
    onDisconnect: undefined as MockCallback,
    onApplied: undefined as MockCallback,
    onInsert: undefined as MockCallback,
  }
}));

// 2. Mock logger
vi.mock('./logger', () => ({
  logger: mockLogger,
}));

// 3. Mock SpacetimeDB
vi.mock('../lib/spacetimedb', () => {
  const subscriptionBuilder = {
    onApplied: vi.fn((cb: (...args: unknown[]) => unknown) => {
      mockCallbacks.onApplied = cb;
      return { subscribeToAllTables: vi.fn() };
    })
  };

  // Mirrors DbConnectionBuilder's fluent chain (withUri -> withDatabaseName ->
  // withToken -> onConnect -> onDisconnect -> build) closely enough for
  // cloudService.ts's own call chain to type-check against.
  interface MockDbBuilder {
    withUri: (...args: unknown[]) => MockDbBuilder;
    withDatabaseName: (...args: unknown[]) => MockDbBuilder;
    withToken: (...args: unknown[]) => MockDbBuilder;
    onConnect: (cb: (...args: unknown[]) => unknown) => MockDbBuilder;
    onConnectError: (cb: (...args: unknown[]) => unknown) => MockDbBuilder;
    onDisconnect: (cb: (...args: unknown[]) => unknown) => MockDbBuilder;
    build: () => { subscriptionBuilder: () => typeof subscriptionBuilder };
  }

  const builder: MockDbBuilder = {
    withUri: vi.fn().mockReturnThis(),
    withDatabaseName: vi.fn().mockReturnThis(),
    withToken: vi.fn().mockReturnThis(),
    onConnect: vi.fn(function (this: MockDbBuilder, cb: (...args: unknown[]) => unknown) {
      mockCallbacks.onConnect = cb;
      return this;
    }),
    onConnectError: vi.fn(function (this: MockDbBuilder, cb: (...args: unknown[]) => unknown) {
      mockCallbacks.onConnectError = cb;
      return this;
    }),
    onDisconnect: vi.fn(function (this: MockDbBuilder, cb: (...args: unknown[]) => unknown) {
      mockCallbacks.onDisconnect = cb;
      return this;
    }),
    build: vi.fn(() => ({
      subscriptionBuilder: vi.fn(() => subscriptionBuilder)
    }))
  };

  return {
    DbConnection: {
      builder: vi.fn(() => builder)
    },
    tables: {
      globalMessage: {
        onInsert: vi.fn((cb) => {
          mockCallbacks.onInsert = cb;
        })
      }
    },
    reducers: {
      sendMessage: vi.fn()
    },
    GlobalMessageType: {}
  };
});

// Import service AFTER mocks
import { cloudService } from './cloudService';
import { DbConnection, reducers, tables } from '../lib/spacetimedb';
import { settingsState } from '../stores/settings.svelte';

describe('CloudService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // BUG-0726: connect() is gated on the opt-in setting.
    settingsState.cloudEnabled = true;
    // Reset singleton state (private fields on the real class)
    const internals = cloudService as unknown as {
      connected: boolean;
      connecting: boolean;
      connectionGeneration: number;
      messages: unknown[];
      conn: unknown;
      insertListenerAttached: boolean;
    };
    internals.connected = false;
    internals.connecting = false;
    internals.connectionGeneration = 0;
    internals.messages = [];
    internals.conn = null;
    internals.insertListenerAttached = false;

    // Reset callback holders
    mockCallbacks.onConnect = undefined;
    mockCallbacks.onConnectError = undefined;
    mockCallbacks.onDisconnect = undefined;
    mockCallbacks.onApplied = undefined;
    mockCallbacks.onInsert = undefined;
  });

  afterEach(() => {
    // Restore the opt-in even when an assertion above failed.
    settingsState.cloudEnabled = true;
  });


  it('should throw an error if no token is provided', async () => {
    const host = 'http://localhost:3000';
    await expect(cloudService.connect(host)).rejects.toThrow('A valid authentication token is required to connect to the cloud service. Anonymous access is strictly prohibited.');
  });

  it('refuses to connect while Global Chat is disabled', async () => {
    settingsState.cloudEnabled = false;
    await expect(
      cloudService.connect('https://chat.example', 'cachy-server', 'token'),
    ).rejects.toThrow(/disabled/);
  });

  it('disconnects and refuses to send when the opt-in is turned off', async () => {
    await cloudService.connect('http://localhost:3000', 'cachy-server', 'token');
    mockCallbacks.onConnect!({}, { toHexString: () => 'abc123' });
    expect(cloudService.isConnected()).toBe(true);

    settingsState.cloudEnabled = false;

    await expect(cloudService.sendMessage('hello')).rejects.toThrow(/disabled/);
    cloudService.disconnect();
    expect(cloudService.isConnected()).toBe(false);
    expect(cloudService.status().mySenderId).toBeNull();
  });

  it('does not build a second socket while the first handshake is pending', async () => {
    await cloudService.connect('https://chat.example', 'cachy-server', 'token');
    await cloudService.connect('https://chat.example', 'cachy-server', 'token');

    expect(DbConnection.builder).toHaveBeenCalledTimes(1);
  });

  it('tears down a handshake that completes after the opt-in is turned off', async () => {
    await cloudService.connect('https://chat.example', 'cachy-server', 'token');
    settingsState.cloudEnabled = false;

    mockCallbacks.onConnect!({}, { toHexString: () => 'abc123' });

    expect(cloudService.isConnected()).toBe(false);
    expect(cloudService.status().mySenderId).toBeNull();
    expect(mockLogger.log).not.toHaveBeenCalledWith(
      'network',
      'Connected to SpacetimeDB!',
      'abc123',
    );
  });

  it('ignores a late onConnect from a superseded connection', async () => {
    await cloudService.connect('https://chat.example', 'cachy-server', 'token');
    const staleOnConnect = mockCallbacks.onConnect!;

    cloudService.disconnect();
    await cloudService.connect('https://chat.example', 'cachy-server', 'token');
    staleOnConnect({}, { toHexString: () => 'stale' });

    expect(cloudService.isConnected()).toBe(false);
  });

  it('sends sanitized text and refuses blank or oversized input', async () => {
    await cloudService.connect('http://localhost:3000', 'cachy-server', 'token');
    mockCallbacks.onConnect!({}, { toHexString: () => 'abc123' });

    await cloudService.sendMessage('a\u2800b');
    expect(reducers.sendMessage).toHaveBeenCalledWith('a b');

    await expect(cloudService.sendMessage('\u2800')).rejects.toThrow(/empty/);
    await expect(cloudService.sendMessage('a'.repeat(1001))).rejects.toThrow(
      /too long/,
    );
  });

  it('refuses plain http on a remote host before building a connection', async () => {
    await expect(
      cloudService.connect('http://chat.example', 'cachy-server', 'token'),
    ).rejects.toThrow(/https/);

    // The token must not reach a builder that would put it on the wire.
    expect(DbConnection.builder).not.toHaveBeenCalled();
  });

  it('should use logger service instead of console', async () => {
    const host = 'http://localhost:3000';

    await cloudService.connect(host, 'cachy-server', 'mock-token');

    // 1. Verify connection log
    expect(mockLogger.log).toHaveBeenCalledWith('network', 'Connecting to SpacetimeDB...', host);

    // 2. Simulate connection success. Only the identity is logged; the
    // connection object carries the bearer token and must not be.
    expect(mockCallbacks.onConnect).toBeDefined();
    const ctx = { id: 1 };
    const identity = { toHexString: () => 'abc123' };
    mockCallbacks.onConnect!(ctx, identity);

    expect(mockLogger.log).toHaveBeenCalledWith(
      'network',
      'Connected to SpacetimeDB!',
      'abc123',
    );
    // The connection object carries the bearer token and must never be logged.
    expect(mockLogger.log.mock.calls.flat()).not.toContain(ctx);

    // 3. Simulate subscription applied
    // The onConnect callback should have triggered subscription builder
    // Note: The original code calls subscriptionBuilder() inside the onConnect callback.
    // Our mock needs to ensure that call happens.
    // The mock for builder.build() returns an object with subscriptionBuilder() method.
    // The code: const sub = this.conn?.subscriptionBuilder();
    // My mock: build: vi.fn(() => ({ subscriptionBuilder: ... }))
    // So this.conn is the object returned by build().

    expect(mockCallbacks.onApplied).toBeDefined();
    const appliedCtx = { table: 'all' };
    mockCallbacks.onApplied!(appliedCtx);

    expect(mockLogger.debug).toHaveBeenCalledWith('network', 'Subscription applied', appliedCtx);

    // 4. Simulate message received
    expect(mockCallbacks.onInsert).toBeDefined();
    const msg = { text: 'hello' };
    mockCallbacks.onInsert!(ctx, msg);

    expect(mockLogger.debug).toHaveBeenCalledWith('network', 'New Message Received:', msg);

    // 5. Simulate disconnect
    expect(mockCallbacks.onDisconnect).toBeDefined();
    mockCallbacks.onDisconnect!(ctx);

    expect(mockLogger.log).toHaveBeenCalledWith('network', 'Disconnected from SpacetimeDB', ctx);
  });

  it('should handle onConnectError and record lastError', async () => {
    const host = 'http://localhost:3000';
    await cloudService.connect(host, 'cachy-server', 'mock-token');

    expect(mockCallbacks.onConnectError).toBeDefined();
    const error = new Error('WebSocket connection failed');
    mockCallbacks.onConnectError!({}, error);

    expect(mockLogger.error).toHaveBeenCalledWith('network', 'SpacetimeDB connection error:', error);
    expect(cloudService.status().connected).toBe(false);
    expect(cloudService.status().lastError).toBe('WebSocket connection failed');
  });

  describe('multi-subscriber support', () => {
    it('notifies multiple message and status subscribers simultaneously', async () => {
      const msgCb1 = vi.fn();
      const msgCb2 = vi.fn();
      const statusCb1 = vi.fn();
      const statusCb2 = vi.fn();

      const unsubMsg1 = cloudService.subscribeMessages(msgCb1);
      const unsubMsg2 = cloudService.subscribeMessages(msgCb2);
      const unsubStatus1 = cloudService.subscribeStatus(statusCb1);
      const unsubStatus2 = cloudService.subscribeStatus(statusCb2);

      // Initial invocation
      expect(msgCb1).toHaveBeenCalledTimes(1);
      expect(msgCb2).toHaveBeenCalledTimes(1);
      expect(statusCb1).toHaveBeenCalledTimes(1);
      expect(statusCb2).toHaveBeenCalledTimes(1);

      // Connect to SpacetimeDB and simulate connect event
      await cloudService.connect('http://localhost:3000', 'cachy-server', 'mock-token');
      const ctx = { identity: { toHexString: () => 'mock-identity' } };
      mockCallbacks.onConnect!(ctx, ctx.identity);

      expect(statusCb1).toHaveBeenCalledTimes(2);
      expect(statusCb2).toHaveBeenCalledTimes(2);

      // A message while both are subscribed reaches both (BUG-0357: a later
      // subscriber must not displace an earlier one)
      mockCallbacks.onInsert!(ctx, { text: 'first message', sender: 'a', sentAt: 1 });
      expect(msgCb1).toHaveBeenCalledTimes(2);
      expect(msgCb2).toHaveBeenCalledTimes(2);

      // Unsubscribe subscriber 1
      unsubMsg1();
      unsubStatus1();

      // Trigger new message via simulated SpacetimeDB table insert
      const msg = { text: 'test message', sender: 'a', sentAt: 2 };
      mockCallbacks.onInsert!(ctx, msg);

      // Subscriber 1 receives no further update; Subscriber 2 receives it
      expect(msgCb1).toHaveBeenCalledTimes(2);
      expect(msgCb2).toHaveBeenCalledTimes(3);

      // Trigger disconnect to verify status notifications
      mockCallbacks.onDisconnect!(ctx);
      expect(statusCb1).toHaveBeenCalledTimes(2); // initial + connect, but NOT disconnect after unsub
      expect(statusCb2).toHaveBeenCalledTimes(3); // initial + connect + disconnect

      unsubMsg2();
      unsubStatus2();
    });
  });

  describe('reconnect lifecycle', () => {
    const host = 'http://localhost:3000';

    it('attaches the table listener once, not once per connection', async () => {
      await cloudService.connect(host, 'cachy-server', 'mock-token');
      mockCallbacks.onDisconnect!({});
      await cloudService.connect(host, 'cachy-server', 'mock-token');

      const onInsert = (tables as unknown as {
        globalMessage: { onInsert: ReturnType<typeof vi.fn> };
      }).globalMessage.onInsert;
      expect(onInsert).toHaveBeenCalledTimes(1);
    });

    it('ignores a row re-delivered after reconnect', async () => {
      await cloudService.connect(host, 'cachy-server', 'mock-token');
      const row = { sender: 'abc', text: 'hi', sentAt: 5 };
      mockCallbacks.onInsert!({}, row);
      mockCallbacks.onInsert!({}, row);

      const messages = (cloudService as unknown as { messages: unknown[] }).messages;
      expect(messages).toHaveLength(1);
    });
  });
});
