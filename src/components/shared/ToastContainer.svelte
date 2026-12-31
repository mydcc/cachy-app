<!--
  Copyright (C) 2026 MYDCT

  This program is free software: you can redistribute it and/or modify
  it under the terms of the GNU Affero General Public License as
  published by the Free Software Foundation, either version 3 of the
  License, or (at your option) any later version.

  This program is distributed in the hope that it will be useful,
  but WITHOUT ANY WARRANTY; without even the implied warranty of
  MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
  GNU Affero General Public License for more details.

  You should have received a copy of the GNU Affero General Public License
  along with this program.  If not, see <https://www.gnu.org/licenses/>.
-->

<!-- 
  Copyright (C) 2026 MYDCT
  Toast Container
  Holds and positions toast notifications.
-->
<script lang="ts">
    import { toastService } from "../../services/toastService.svelte";
    import ToastItem from "./ToastItem.svelte";
    import { _ } from "../../locales/i18n";
    import { NUMBER_INPUT } from "../../config/numberInput";
    import { guardNumberFields } from "../../utils/inputUtils";

    // BUG-1028 — one comma rule for every number field on the page.
    $effect(() =>
        guardNumberFields(document, () => toastService.error($_(NUMBER_INPUT.pastedCommaMessage))),
    );
</script>

<div class="toast-container">
    {#each toastService.toasts as toast (toast.id)}
        <ToastItem {toast} />
    {/each}
</div>

<style>
    .toast-container {
        position: fixed;
        top: 24px;
        right: 24px;
        z-index: var(--z-toast);
        display: flex;
        flex-direction: column;
        gap: var(--space-3);
        pointer-events: none; /* Let clicks pass through empty areas */
        max-height: 100vh;
        overflow: hidden;
    }

    @media (max-width: 640px) {
        .toast-container {
            top: auto;
            bottom: 24px;
            right: 16px;
            left: 16px;
            align-items: center;
        }
    }
</style>
