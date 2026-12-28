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
  The order cell that opens the details panel, for every order list (BUG-0562,
  BUG-1046). Hover and focus open it, moving into it keeps it, a click or Enter
  pins it, Escape or a press outside closes it. One panel at a time.
-->
<script module lang="ts">
  let closeOpenPanel: (() => void) | null = null;
</script>

<script lang="ts">
  import type { Snippet } from "svelte";
  import type { NormalizedOrder } from "../../types/exchange";
  import { ORDER_POPOVER } from "../../config/orderPopover";
  import { clampPopoverPosition } from "../../utils/tooltipPosition";
  import OrderDetailsTooltip from "./OrderDetailsTooltip.svelte";

  interface Props {
    order: NormalizedOrder;
    label: string;
    class?: string;
    children: Snippet;
  }

  let { order, label, class: className = "", children }: Props = $props();

  const uid = $props.id();
  const popoverId = `order-details-popover-${uid}`;
  let orderId = $derived(String(order.id || order.orderId));
  let triggerId = $derived(`order-details-trigger-${uid}-${encodeURIComponent(orderId)}`);
  let openFor = $state<string | null>(null);
  let pinned = false;
  let open = $derived(openFor === orderId);
  let triggerEl = $state<HTMLButtonElement | null>(null);
  let panelEl = $state<HTMLElement | null>(null);
  let x = $state(0);
  let y = $state(0);
  let closeTimer: ReturnType<typeof setTimeout> | null = null;

  const isInside = (node: EventTarget | null) =>
    node instanceof Node && (!!triggerEl?.contains(node) || !!panelEl?.contains(node));

  function clearClose() {
    if (closeTimer !== null) clearTimeout(closeTimer);
    closeTimer = null;
  }

  function show() {
    clearClose();
    if (open || !triggerEl) return;
    if (closeOpenPanel !== hide) closeOpenPanel?.();
    closeOpenPanel = hide;
    const rect = triggerEl.getBoundingClientRect();
    ({ x, y } = clampPopoverPosition(rect.right, rect.bottom, window.innerWidth, window.innerHeight));
    openFor = orderId;
  }

  function hide() {
    clearClose();
    openFor = null;
    pinned = false;
    if (closeOpenPanel === hide) closeOpenPanel = null;
  }

  function handleClick() {
    if (open && pinned) {
      hide();
      return;
    }
    show();
    pinned = true;
  }

  function scheduleClose() {
    clearClose();
    closeTimer = setTimeout(() => {
      closeTimer = null;
      if (!pinned && !isInside(document.activeElement)) hide();
    }, ORDER_POPOVER.closeDelayMs);
  }

  function handleFocusOut(event: FocusEvent) {
    if (open && !pinned && !isInside(event.relatedTarget)) hide();
  }

  $effect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // Focus first: refocusing while still open does not open it again.
      const active = document.activeElement;
      if (active === document.body || isInside(active)) triggerEl?.focus({ preventScroll: true });
      hide();
    };
    const onPointerDown = (event: PointerEvent) => {
      if (!isInside(event.target)) hide();
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  });

  // A row that now shows another order takes no panel with it.
  $effect(() => {
    if (openFor !== null && openFor !== orderId) hide();
  });

  $effect(() => () => hide());
</script>

<button
  bind:this={triggerEl}
  type="button"
  id={triggerId}
  class={className}
  onpointerenter={show}
  onpointerleave={scheduleClose}
  onclick={handleClick}
  onfocus={show}
  onblur={handleFocusOut}
  aria-expanded={open}
  aria-haspopup="dialog"
  aria-controls={open ? popoverId : undefined}
  aria-label={label}
>
  {@render children()}
</button>

{#if open}
  <div
    id={popoverId}
    role="dialog"
    aria-labelledby={triggerId}
    tabindex="-1"
    bind:this={panelEl}
    class="fixed z-[var(--z-popover)] pointer-events-auto max-w-[calc(100vw-20px)] overflow-y-auto overscroll-contain"
    style="top: {y}px; left: {x}px; width: {ORDER_POPOVER.width}px; max-height: calc(100vh - {y}px - {ORDER_POPOVER.edgePadding}px);"
    onpointerenter={clearClose}
    onpointerleave={scheduleClose}
    onfocusout={handleFocusOut}
  >
    <OrderDetailsTooltip {order} />
  </div>
{/if}
