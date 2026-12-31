<!--
  Copyright (C) 2026 MYDCT

  This program is free software: you can redistribute it and/or modify
  it under the terms of the GNU Affero General Public License as published by
  the Free Software Foundation, either version 3 of the License, or
  (at your option) any later version.

  This program is distributed in the hope that it will be useful,
  but WITHOUT ANY WARRANTY; without even the implied warranty of
  MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
  GNU Affero General Public License for more details.

  You should have received a copy of the GNU Affero General Public License
  along with this program.  If not, see <https://www.gnu.org/licenses/>.
-->
<!--
  FEAT-0608: no SettingsGrid. The rows in this tab are full-width fields and
  lists; a column grid would only add empty tracks.
-->


<script lang="ts">
    import Button from "../../shared/Button.svelte";
  import { cloudService, type CloudStatus } from '../../../services/cloudService';
  import { cloudHostIssue } from '../../../services/cloudHost';
  import {
    hasVisibleChatText,
    MAX_CHAT_MESSAGE_LENGTH,
  } from '../../../lib/utils/chatText';
  import { settingsState } from '../../../stores/settings.svelte';
  import { _ } from '../../../locales/i18n';
  import type { Infer } from 'spacetimedb';
  import type GlobalMessageType from '../../../lib/spacetimedb/global_message_type';

  type GlobalMessage = Infer<typeof GlobalMessageType>;

  let messages = $state<GlobalMessage[]>([]);
  let messageText = $state("");
  let errorMsg = $state("");
  let status = $state<CloudStatus>({ connected: false, lastError: null, mySenderId: null });

  const connected = $derived(status.connected);
  // Shown before the user clicks Connect; `connect()` enforces the same rule.
  const hostIssue = $derived(cloudHostIssue(settingsState.cloudHost));

  $effect(() => {
    const unsubMessages = cloudService.subscribeMessages((msgs) => {
      messages = msgs;
    });
    const unsubStatus = cloudService.subscribeStatus((s) => {
      status = s;
    });

    return () => {
      unsubMessages();
      unsubStatus();
    };
  });

  async function connect() {
    errorMsg = "";
    try {
      await cloudService.connect(
        settingsState.cloudHost,
        settingsState.cloudDbName,
        settingsState.cloudToken,
      );
    } catch (e) {
      errorMsg = e instanceof Error ? e.message : $_("cloud.connectionFailed");
    }
  }

  function setCloudEnabled(enabled: boolean) {
    settingsState.cloudEnabled = enabled;
    if (!enabled) {
      // This tab is where the opt-in is switched off, and it may be the only
      // mounted surface. Call disconnect unconditionally: it is idempotent and
      // also invalidates a handshake that has not completed yet. The chat store
      // is loaded lazily with the Assistant window and may not be mounted.
      cloudService.disconnect();
    }
  }

  async function send() {
    if (!hasVisibleChatText(messageText)) return;
    try {
      await cloudService.sendMessage(messageText);
      messageText = "";
    } catch (e) {
      errorMsg = e instanceof Error ? e.message : String(e);
    }
  }

  // Erasure is irreversible and hits the server, so it takes two clicks.
  let confirmingErase = $state(false);
  let eraseNotice = $state("");

  const canErase = $derived(connected && cloudService.canDeleteMyMessages());

  function eraseMyMessages() {
    eraseNotice = "";
    if (!confirmingErase) {
      confirmingErase = true;
      return;
    }

    confirmingErase = false;
    try {
      cloudService.deleteMyMessages();
      eraseNotice = $_("cloud.eraseDone");
    } catch (e) {
      eraseNotice = e instanceof Error ? e.message : String(e);
    }
  }
</script>

<div class="space-y-4">
  <h3 class="text-lg font-bold" style="color: var(--text-primary);">
    {$_("cloud.title")}
  </h3>

  <!--
    ADR-0001 requires Global Chat to be opt-in, off by default, authenticated,
    minimal and non-essential. The four conditions are stated here rather than
    only in a document, because this tab is where someone decides to turn it on.
  -->
  <div class="cloud-panel">
    <p class="text-sm" style="color: var(--text-secondary);">
      {$_("cloud.description")}
    </p>

    <label class="cloud-toggle" data-setting-id="cloud.enable">
      <input
        type="checkbox"
        checked={settingsState.cloudEnabled}
        onchange={(event) => setCloudEnabled(event.currentTarget.checked)}
      />
      <span>{$_("cloud.enableLabel")}</span>
    </label>

    <p class="text-xs" style="color: var(--text-secondary);">
      {settingsState.cloudEnabled
        ? $_("cloud.stateOn")
        : $_("cloud.stateOff")}
    </p>

    <ul class="cloud-conditions">
      <li>{$_("cloud.conditionOptIn")}</li>
      <li>{$_("cloud.conditionAuthenticated")}</li>
      <li>{$_("cloud.conditionMinimal")}</li>
      <li>{$_("cloud.conditionNonEssential")}</li>
    </ul>
  </div>

  {#if settingsState.cloudEnabled}
    <div class="cloud-panel">
      <label class="cloud-field">
        <span>{$_("cloud.hostLabel")}</span>
        <input
          id="cloud-host-input"
          bind:value={settingsState.cloudHost}
          type="text"
          spellcheck="false"
          placeholder="http://127.0.0.1:3000"
          disabled={connected}
          aria-describedby={hostIssue ? "cloud-host-warning" : undefined}
        />
      </label>
      {#if hostIssue}
        <p
          id="cloud-host-warning"
          class="text-xs"
          style="color: var(--warning-ink);"
          aria-live="polite"
        >
          {$_(hostIssue === "invalid_url" ? "cloud.invalidHostWarning" : "cloud.insecureHostWarning")}
        </p>
      {/if}

      <label class="cloud-field">
        <span>{$_("cloud.dbNameLabel")}</span>
        <input
          id="cloud-db-input"
          bind:value={settingsState.cloudDbName}
          type="text"
          spellcheck="false"
          placeholder="cachy-server"
          disabled={connected}
        />
      </label>

      {#if !connected}
        <label class="cloud-field">
          <span>{$_("cloud.tokenLabel")}</span>
          <input
            id="cloud-token-input"
            bind:value={settingsState.cloudToken}
            type="password"
            placeholder={$_("cloud.tokenPlaceholder")}
          />
        </label>
        <p class="text-xs" style="color: var(--text-secondary);">
          {$_("cloud.tokenHelp")}
        </p>
        <Button id="cloud-connect" variant="accent" size="sm" onClick={connect}>
          {$_("cloud.connectButton")}
        </Button>
      {:else}
        <p class="text-sm" style="color: var(--success-ink);">
          {$_("connection.connected")}
        </p>
      {/if}

      {#if errorMsg || status.lastError}
        <p class="text-sm" style="color: var(--danger-ink);">
          {errorMsg || status.lastError}
        </p>
        <p class="text-xs" style="color: var(--text-secondary);">
          {$_("cloud.offlineNotice")}
        </p>
      {/if}
    </div>

    <!-- GDPR right to erasure, self-service. See docs/GLOBAL-CHAT.md section 4. -->
    <div class="cloud-panel">
      <p class="text-xs" style="color: var(--text-secondary);">
        {$_("cloud.retentionNotice")}
      </p>

      <Button id="cloud-erase" variant="danger" size="sm" onClick={eraseMyMessages} disabled={!canErase}>
        {confirmingErase ? $_("cloud.eraseConfirm") : $_("cloud.eraseButton")}
      </Button>

      {#if !connected}
        <p class="text-xs" style="color: var(--text-secondary);">
          {$_("cloud.eraseNeedsConnection")}
        </p>
      {:else if !cloudService.canDeleteMyMessages()}
        <p class="text-xs" style="color: var(--warning-ink);">
          {$_("cloud.eraseUnavailable")}
        </p>
      {/if}

      {#if eraseNotice}
        <p class="text-xs" style="color: var(--text-secondary);">{eraseNotice}</p>
      {/if}
    </div>

    <div class="cloud-log">
      {#each messages as msg (msg.sender + ':' + msg.sentAt)}
        <div class="cloud-log-row">
          <span class="cloud-log-sender">
            {typeof msg.sender === 'string' ? msg.sender.substring(0, 8) : 'Unknown'}:
          </span>
          <!--
            Deliberately text interpolation. Chat text is remote input; an
            HTML-rendering directive here would turn every stored message into
            stored XSS. The architecture test `chat_rendering.test.ts` pins
            this block.
          -->
          <span style="color: var(--text-primary);">{msg.text}</span>
        </div>
      {/each}
      {#if messages.length === 0}
        <div class="cloud-log-empty">{$_("cloud.noMessages")}</div>
      {/if}
    </div>

    <div class="flex gap-2">
      <input
        id="cloud-message-input"
        bind:value={messageText}
        placeholder={$_("cloud.placeholder")}
        maxlength={MAX_CHAT_MESSAGE_LENGTH}
        disabled={!connected}
        class="cloud-input flex-1"
      />
      <Button id="cloud-send" variant="success" size="sm" onClick={send} disabled={!connected}>
        {$_("cloud.sendButton")}
      </Button>
    </div>
  {/if}
</div>

<style>
  .cloud-panel {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    padding: var(--space-4);
    border: 1px solid var(--border-color);
    border-radius: var(--radius-md);
    background-color: var(--bg-secondary);
  }

  .cloud-toggle {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    color: var(--text-primary);
    cursor: pointer;
  }

  .cloud-conditions {
    margin: 0;
    padding-left: 1.1rem;
    font-size: var(--text-xs);
    line-height: 1.5;
    color: var(--text-secondary);
    list-style: disc;
  }

  .cloud-field {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    font-size: var(--text-xs);
    color: var(--text-secondary);
  }

  .cloud-field input,
  .cloud-input {
    padding: var(--space-2);
    border: 1px solid var(--border-color);
    border-radius: var(--radius-md);
    background-color: var(--bg-tertiary);
    color: var(--text-primary);
    font-size: var(--text-sm);
    transition: border-color 0.15s ease;
  }

  .cloud-field input:focus,
  .cloud-input:focus {
    outline: none;
    border-color: var(--focus-ring-color);
  }

  .cloud-field input:disabled,
  .cloud-input:disabled {
    opacity: 0.75;
  }


  .cloud-log {
    height: 12rem;
    overflow-y: auto;
    padding: var(--space-4);
    border: 1px solid var(--border-color);
    border-radius: var(--radius-md);
    background-color: var(--bg-tertiary);
    font-family: monospace;
    font-size: var(--text-sm);
  }

  .cloud-log-row {
    margin-bottom: var(--space-1);
    padding-bottom: var(--space-1);
    border-bottom: 1px solid var(--border-color);
  }

  .cloud-log-row:last-child {
    border-bottom: 0;
  }

  .cloud-log-sender {
    font-size: var(--text-xs);
    font-weight: var(--font-bold);
    color: var(--accent-ink);
  }

  .cloud-log-empty {
    margin-top: 2.5rem;
    text-align: center;
    font-style: italic;
    color: var(--text-secondary);
  }
</style>
