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
  One exchange account's credential card — FEAT-0026.

  Extracted from `ConnectionsTab`, which held two near-identical 244-line
  copies differing only in labels, hardcoded element ids and whether a
  passphrase field appeared. Those hardcoded ids (`bitunix-key`,
  `showKeys["bitunix_k"]`, …) are exactly what made a second account on one
  venue impossible to render: two cards would have collided on every `id` and
  shared every visibility toggle. Everything is keyed by `account.id` now.

  **Never hold a captured `account` across a lock.** `settingsState.lock()`
  replaces the array with freshly redacted objects, so a card bound to a
  detached object silently swallows typing. The parent passes the live object
  out of `settingsState.accounts` on every render for that reason.
-->

<script lang="ts">
    import { _ } from "../../locales/i18n";
    import type { ExchangeAccount } from "../../stores/settings/accounts";
    import {
        accountVerification,
        type AccountVerificationStatus,
    } from "../../stores/accountVerification.svelte";
    import { areKeysLocked } from "../shared/liveGridKeyLock.svelte";

    interface Props {
        account: ExchangeAccount;
        /** Marks the card whose credentials sign orders right now. */
        isActive?: boolean;
    }

    let { account, isActive = false }: Props = $props();

    /** ADR-0031 decision 12 — keys cannot change under a running live grid. */
    let keysLocked = $derived(areKeysLocked(account.id));

    /**
     * Which fields are currently revealed, per field of this card.
     *
     * Local to the card, so revealing one account's secret cannot reveal
     * another's — the shared `showKeys` map in `ConnectionsTab` keyed on
     * venue literals could not have made that distinction.
     */
    let shown: Record<string, boolean> = $state({});

    /** The card element, so `focusout` can tell "inside" from "gone". */
    let card = $state<HTMLElement | null>(null);

    const fieldId = (part: string) => `account-${account.id}-${part}`;
    const toggle = (part: string) => (shown[part] = !shown[part]);

    /**
     * Hides every revealed field once focus leaves the card — BUG-0670.
     *
     * The reveal toggle renders a key as plaintext. Until the window manager
     * stopped sweeping the settings pane (BUG-0667) that plaintext vanished
     * with the pane the moment anything else opened; now the pane outlives a
     * modal, so a revealed credential would sit on screen behind it, and
     * after it, with nothing saying so.
     *
     * Focus is the right signal because it needs to know nothing about
     * windows or modals: it is already the record of where the trader's
     * attention is. Staying inside the card is not leaving it — tabbing from
     * a field to its own reveal button must not hide what was just revealed.
     * `relatedTarget === null` means focus went somewhere non-focusable
     * (the page background, another application), which is the same "gone"
     * case from this card's point of view.
     */
    function handleFocusOut(event: FocusEvent) {
        const next = event.relatedTarget as Node | null;
        if (next && card?.contains(next)) return;
        shown = {};
    }

    /**
     * What we actually know about these credentials — BUG-0560.
     *
     * This used to be "are the three fields nonempty", which made a revoked or
     * mistyped key look exactly as healthy as a working one: the card was
     * telling the trader their credentials were fine on the strength of having
     * typed them. The answer now comes from the verification store, which only
     * reports `verified` after a signed account read came back from the venue.
     *
     * Per account, so switching accounts cannot show the previous account's
     * verdict, and derived from the account object the parent passes on every
     * render (see the file note on never holding a captured `account`).
     */
    const status = $derived<AccountVerificationStatus>(
        accountVerification.statusFor({
            id: account.id,
            exchange: account.exchange,
            keys: account.keys,
        }),
    );

    /**
     * The one state that gets the green dot.
     *
     * Not "not red": only a read that the venue accepted. `verifying` and
     * `stale` are both unproven, and colouring them as anything but pending
     * would be the bug again in a different shade.
     */
    const isVerified = $derived(status === "verified");

    const failure = $derived(
        accountVerification.recordFor({
            id: account.id,
            exchange: account.exchange,
            keys: account.keys,
        })?.failure,
    );

    /**
     * Whether the last read never reached the venue.
     *
     * A dropped connection is not the trader's key being refused, and the dot
     * has to say so too. The label already carried this distinction; the colour
     * did not, so a network blip drew the same red dot as a rejected key and
     * contradicted the words right next to it. Amber is a connection state;
     * red is an accusation.
     */
    const isUnreachable = $derived(
        status === "rejected" && failure === "unreachable",
    );

    const statusLabel = $derived(
        $_(
            `settings.connections.accounts.verifyStatus.${
                isUnreachable ? "unreachable" : status
            }`,
        ),
    );

    const statusTitle = $derived(
        $_("settings.connections.accounts.verifyStatusAria", {
            values: { status: statusLabel },
        }),
    );
</script>

{#snippet revealButton(part: string)}
    <!-- FEAT-0611 escape: icon-only reveal toggle absolutely positioned inside the input; the primitive's padding would shift the icon out of the field -->
    <button
        class="toggle-btn absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-secondary)]"
        onclick={() => toggle(part)}
        aria-label={$_("settings.connections.aria.toggleKey")}
    >
        <svg
            xmlns="http://www.w3.org/2000/svg"
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            ><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z" /><circle
                cx="12"
                cy="12"
                r="3"
            /></svg
        >
    </button>
{/snippet}

<div class="api-card" class:active={isActive} bind:this={card} onfocusout={handleFocusOut}>
    <div class="header">
        <span class="font-bold text-sm">{account.name}</span>
        <div class="flex items-center gap-2">
            {#if isActive}
                <span class="active-badge"
                    >{$_("settings.connections.accounts.active")}</span
                >
            {/if}
            <span
                class="status-dot {isVerified ? 'connected' : ''}"
                class:verifying={status === "verifying"}
                class:stale={status === "stale"}
                class:unreachable={isUnreachable}
                class:rejected={status === "rejected" && !isUnreachable}
                title={statusTitle}
                role="img"
                aria-label={statusTitle}
            ></span>
        </div>
    </div>
    <div class="body">
        {#if keysLocked}
            <p class="text-xs text-[var(--warning-ink)] mb-2" role="status" data-testid="account-keys-locked">
                {$_("settings.connections.accounts.keysLockedByGrid")}
            </p>
        {/if}
        <div class="field-group">
            <label for={fieldId("key")}
                >{$_("settings.connections.apiKey")}</label
            >
            <div class="input-wrapper relative">
                <input
                    id={fieldId("key")}
                    type={shown.key ? "text" : "password"}
                    bind:value={account.keys.key}
                    readonly={keysLocked}
                    class="api-input pr-8"
                    placeholder={$_("settings.connections.placeholders.apiKey")}
                />
                {@render revealButton("key")}
            </div>
        </div>

        <div class="field-group mt-3">
            <label for={fieldId("secret")}
                >{$_("settings.connections.apiSecret")}</label
            >
            <div class="input-wrapper relative">
                <input
                    id={fieldId("secret")}
                    type={shown.secret ? "text" : "password"}
                    bind:value={account.keys.secret}
                    readonly={keysLocked}
                    class="api-input pr-8"
                    placeholder={$_(
                        "settings.connections.placeholders.apiSecret",
                    )}
                />
                {@render revealButton("secret")}
            </div>
        </div>

        {#if account.exchange === "bitget"}
            <div class="field-group mt-3">
                <label for={fieldId("passphrase")}
                    >{$_("settings.connections.passphrase")}</label
                >
                <div class="input-wrapper relative">
                    <input
                        id={fieldId("passphrase")}
                        type={shown.passphrase ? "text" : "password"}
                        bind:value={account.keys.passphrase}
                        readonly={keysLocked}
                        class="api-input pr-8"
                        placeholder={$_(
                            "settings.connections.placeholders.passphrase",
                        )}
                    />
                    {@render revealButton("passphrase")}
                </div>
            </div>
        {/if}
    </div>
</div>

<style>
    .api-card {
        background: var(--bg-tertiary);
        border: 1px solid var(--border-color);
        border-radius: var(--radius-lg);
        overflow: hidden;
    }
    /* The active account is the one that signs orders; say so structurally,
       not only with a badge. */
    .api-card.active {
        border-color: var(--accent-ink);
    }
    .header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        padding: var(--space-3);
        background: var(--bg-secondary);
        border-bottom: 1px solid var(--border-color);
    }
    .active-badge {
        font-size: var(--text-xs);
        font-weight: var(--font-semibold);
        text-transform: uppercase;
        letter-spacing: 0.05em;
        color: var(--accent-ink);
    }
    .body {
        padding: var(--space-4);
    }
    .status-dot {
        width: var(--dot-size);
        height: var(--dot-size);
        border-radius: 50%;
        background: var(--text-secondary);
        opacity: 0.3;
    }
    .status-dot.connected {
        background: var(--success-color);
        opacity: 1;
        box-shadow: 0 0 8px var(--success-color);
    }
    /* BUG-0560: a read in flight and a verdict that has expired are two
       different unknowns, and both are unproven — amber, not green. They are
       not the same unknown, though, so they do not look the same: the pulse
       says "a read is happening, waiting will answer this", and a steady amber
       says "nothing is happening, and nothing here is proven". Animating an
       expired verdict would promise a resolution that no read is on its way to
       deliver. The animation moves nothing for a screen reader, which gets the
       same words from `aria-label` either way. */
    /* BUG-0560: a read in flight, an expired verdict and a venue that could not
       be reached are three unknowns, and the third is a connection problem
       rather than an accusation — it wears the same amber as the other two,
       because the label beside it already said so. */
    .status-dot.verifying,
    .status-dot.stale,
    .status-dot.unreachable {
        background: var(--warning-color);
        opacity: 1;
    }
    .status-dot.verifying {
        animation: status-pulse 1.6s ease-in-out infinite;
    }
    .status-dot.rejected {
        background: var(--danger-color);
        opacity: 1;
    }
    @keyframes status-pulse {
        0%,
        100% {
            opacity: 0.45;
        }
        50% {
            opacity: 1;
        }
    }
    @media (prefers-reduced-motion: reduce) {
        .status-dot.verifying {
            animation: none;
        }
    }
    .api-input {
        width: 100%;
        background: var(--bg-primary);
        border: 1px solid var(--border-color);
        padding: var(--space-2);
        border-radius: var(--radius-sm);
        font-size: var(--text-sm);
        color: var(--text-primary);
    }
    .api-input:focus {
        border-color: var(--focus-ring-color);
        outline: none;
    }
    label {
        font-size: var(--text-xs);
        font-weight: var(--font-semibold);
        color: var(--text-secondary);
        margin-bottom: var(--space-1);
        display: block;
    }
</style>
