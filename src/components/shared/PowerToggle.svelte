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

<script lang="ts">
    import { settingsState } from "../../stores/settings.svelte";
    import { uiState } from "../../stores/ui.svelte";
    import { trackCustomEvent } from "../../services/trackingService";
    import { onMount } from "svelte";
    import { _ } from "../../locales/i18n";

    // SHA-256 Hash of the cheat code (not stored in plaintext)
    const CHEAT_CODE_HASH =
        "ee49857c95936c560e923fb24e0af4b65814fa8937cd0437a7b3a0b3893e6daf";
    const CHEAT_CODE_LENGTH = 5;

    let typedBuffer = $state("");

    async function hashString(input: string): Promise<string> {
        const encoded = new TextEncoder().encode(input);
        const hashBuffer = await crypto.subtle.digest("SHA-256", encoded);
        return Array.from(new Uint8Array(hashBuffer))
            .map((b) => b.toString(16).padStart(2, "0"))
            .join("");
    }

    async function checkCheatCode(buffer: string): Promise<boolean> {
        if (buffer.length < CHEAT_CODE_LENGTH) return false;
        const candidate = buffer.slice(-CHEAT_CODE_LENGTH);
        const hash = await hashString(candidate);
        return hash === CHEAT_CODE_HASH;
    }

    onMount(() => {
        const handleGlobalKeydown = async (e: KeyboardEvent) => {
            // Don't capture when typing in inputs/textareas
            if (
                e.target instanceof HTMLInputElement ||
                e.target instanceof HTMLTextAreaElement
            ) {
                return;
            }

            if (e.key.length !== 1) return;

            typedBuffer += e.key.toUpperCase();
            if (typedBuffer.length > 20) {
                typedBuffer = typedBuffer.slice(-20);
            }

            const isMatch = await checkCheatCode(typedBuffer);
            if (isMatch) {
                // Toggle the entire license
                settingsState.entitlement.isProLicenseActive =
                    !settingsState.entitlement.isProLicenseActive;
                typedBuffer = ""; // Reset buffer after match

                trackCustomEvent(
                    "Security",
                    "CheatCode",
                    settingsState.entitlement.isProLicenseActive ? "Unlocked" : "Locked",
                );

                // If license is deactivated, also deactivate Pro feature to be consistent
                if (!settingsState.entitlement.isProLicenseActive) {
                    settingsState.entitlement.isPro = false;
                }
            }
        };

        window.addEventListener("keydown", handleGlobalKeydown);
        return () => window.removeEventListener("keydown", handleGlobalKeydown);
    });

    function handleToggle(event: Event) {
        if (!settingsState.entitlement.isProLicenseActive) {
            event.preventDefault();
            return;
        }

        const input = event.target as HTMLInputElement;
        settingsState.entitlement.isPro = input.checked;
        trackCustomEvent(
            "ProStatus",
            "Toggle",
            settingsState.entitlement.isPro ? "Activated" : "Deactivated", // Analytics
        );

        if (settingsState.entitlement.isPro) {
            uiState.showFeedback("save");
        }
    }
</script>

<div class="checkbox-wrapper-25">
    <input
        type="checkbox"
        checked={settingsState.entitlement.isPro}
        onchange={handleToggle}
        disabled={!settingsState.entitlement.isProLicenseActive}
        aria-label={$_("app.pro")}
    />
</div>

<style>
    .checkbox-wrapper-25 {
        display: inline-flex;
        align-items: center;
    }

    /* Specimen scaled to 12px height (approx 0.48x) */
    .checkbox-wrapper-25 input[type="checkbox"] {
        background-image:
            -webkit-linear-gradient(
                color-mix(in srgb, var(--shade) 10%, transparent),
                color-mix(in srgb, var(--on-shade) 10%, transparent)
            ),
            -webkit-linear-gradient(
                    left,
                    var(--danger-color) 50%,
                    var(--btn-accent-bg) 50%
                );
        background-image:
            linear-gradient(color-mix(in srgb, var(--shade) 10%, transparent), color-mix(in srgb, var(--on-shade) 10%, transparent)),
            linear-gradient(
                to right,
                var(--danger-color) 50%,
                var(--btn-accent-bg) 50%
            );
        background-size:
            100% 100%,
            200% 100%;
        background-position:
            0 0,
            7.2px 0; /* Scaled 15px * 0.48 */
        border-radius: var(--radius-xl);
        box-shadow:
            inset 0 0.5px 2px color-mix(in srgb, var(--shade) 50%, transparent),
            inset 0 0 5px color-mix(in srgb, var(--shade) 50%, transparent),
            0 0 0 0.5px color-mix(in srgb, var(--shade) 10%, transparent),
            0 -0.5px 1px 1px color-mix(in srgb, var(--shade) 25%, transparent),
            0 1px 1px 1px color-mix(in srgb, var(--on-shade) 10%, transparent);
        cursor: pointer;
        height: 12px;
        padding-right: var(--space-3);
        width: 36px;
        -webkit-appearance: none;
        appearance: none;
        -webkit-transition: 0.25s;
        transition: 0.25s;
        border: none;
        outline: none;
        position: relative;
        box-sizing: border-box;
    }

    .checkbox-wrapper-25 input[type="checkbox"]:after {
        background-color: var(--toggle-circle-bg);
        background-image: -webkit-linear-gradient(
            color-mix(in srgb, var(--on-shade) 10%, transparent),
            color-mix(in srgb, var(--shade) 10%, transparent)
        );
        background-image: linear-gradient(
            color-mix(in srgb, var(--on-shade) 10%, transparent),
            color-mix(in srgb, var(--shade) 10%, transparent)
        );
        border-radius: var(--radius-xl);
        box-shadow:
            inset 0 0.5px 0.5px 0.5px var(--on-shade),
            inset 0 -0.5px 0.5px 0.5px color-mix(in srgb, var(--shade) 25%, transparent),
            0 0.5px 1.5px 0.5px color-mix(in srgb, var(--shade) 50%, transparent),
            0 0 1px color-mix(in srgb, var(--shade) 25%, transparent);
        content: "";
        display: block;
        height: 12px;
        width: 24px;
        position: absolute;
        left: 0;
        top: 0;
        transition: transform 0.25s;
    }

    .checkbox-wrapper-25 input[type="checkbox"]:checked {
        background-position:
            0 0,
            16.8px 0; /* Scaled 35px * 0.48 */
        padding-left: var(--space-3);
        padding-right: 0;
    }

    .checkbox-wrapper-25 input[type="checkbox"]:checked:after {
        transform: translateX(12px);
    }

    .checkbox-wrapper-25 input[type="checkbox"]:disabled {
        cursor: default;
        filter: grayscale(1) opacity(0.3);
    }

    .checkbox-wrapper-25 input[type="checkbox"]:focus {
        outline: none;
    }

    .checkbox-wrapper-25 input[type="checkbox"]:focus-visible {
        outline: 2px solid var(--focus-ring-color);
        outline-offset: 2px;
    }
</style>
