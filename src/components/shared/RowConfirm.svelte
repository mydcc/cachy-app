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
  BUG-0975 — the one behaviour of every question asked beside a row: the
  question takes focus, never its first button, so an Enter meant for the row
  cannot answer it unread; Escape answers "no" and goes no further, so it does
  not close the window underneath. The caller returns focus on cancel, because
  only it knows what still exists by then.
-->

<script lang="ts">
    import type { Snippet } from "svelte";
    import Button from "./Button.svelte";

    /**
     * FEAT-0994 — the answer to the question, owned here so its order cannot
     * drift between call sites: cancel first, the action second. The action is
     * the one that does something, so it is never the first tab stop.
     */
    type Answer = {
        cancelLabel: string;
        actionLabel: string;
        onaction: () => void;
        actionDisabled?: boolean;
        /** `danger` for what destroys or places something, `accent` for the rest. */
        actionTone?: "danger" | "accent";
        cancelTestid?: string;
        actionTestid?: string;
    };
    type NoAnswer = { [K in keyof Answer]?: never };

    let {
        oncancel,
        testid,
        role = "alert",
        tone = "warning",
        children,
        cancelLabel,
        actionLabel,
        onaction,
        actionDisabled = false,
        actionTone = "danger",
        cancelTestid,
        actionTestid,
    }: {
        oncancel: () => void;
        testid?: string;
        role?: "alert" | "presentation";
        /** `bare` leaves the look to the content. */
        tone?: "warning" | "bare";
        children: Snippet;
    } & (Answer | NoAnswer) = $props();

    let element: HTMLElement | null = $state(null);

    /*
      FEAT-0982 — answering "yes" removes the question, often with its row, and
      the browser then leaves focus on <body>. If that happens while the trader
      was in the question, focus goes to the nearest region around it that is
      still shown. A "no" is unaffected: the caller has already moved focus.
    */
    const HOMES = '.control-table-wrap, [data-focus-home], section, [role="region"], [role="dialog"]';

    /** Also inside a folded <details> counts as not shown — except its summary. */
    function shown(node: HTMLElement): boolean {
        if (!node.isConnected || node.closest("[hidden]")) return false;
        const folded = node.closest("details:not([open])");
        return !folded || (node.tagName === "SUMMARY" && node.parentElement === folded);
    }
    let hadFocus = false;

    function onfocusout(event: FocusEvent): void {
        const next = event.relatedTarget as Node | null;
        if (next !== null && element && !element.contains(next)) hadFocus = false;
    }

    // No listener is registered; the teardown only hands focus on.
    $effect(() => {
        const question = element;
        if (!question) return;
        const homes: HTMLElement[] = [];
        for (let node = question.parentElement; node; node = node.parentElement) {
            if (node.matches(HOMES)) homes.push(node);
        }
        question.scrollIntoView?.({ block: "nearest" });
        question.focus({ preventScroll: true });
        hadFocus = true;
        return () => {
            if (!hadFocus) return;
            queueMicrotask(() => {
                const active = document.activeElement;
                if (active && active !== document.body && shown(active as HTMLElement)) return;
                const home = homes.find(shown);
                if (!home) return;
                // Borrow a tab stop only where there is none, and give it back once
                // focus leaves — unless its owner has set another meanwhile.
                if (!home.hasAttribute("tabindex")) {
                    home.setAttribute("tabindex", "-1");
                    home.addEventListener(
                        "blur",
                        () => {
                            if (home.getAttribute("tabindex") === "-1") home.removeAttribute("tabindex");
                        },
                        { once: true },
                    );
                }
                home.focus({ preventScroll: true });
            });
        };
    });

    function onkeydown(event: KeyboardEvent): void {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        oncancel();
    }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div
    class="row-confirm"
    class:warning={tone === "warning"}
    {role}
    tabindex="-1"
    bind:this={element}
    {onkeydown}
    onfocusin={() => (hadFocus = true)}
    {onfocusout}
    data-testid={testid}
>
    {@render children()}
    {#if onaction && cancelLabel && actionLabel}
        <div class="row-confirm-answers">
            <Button variant="ghost" size="xs" testid={cancelTestid} onClick={oncancel}>{cancelLabel}</Button>
            <Button
                variant={actionTone}
                size="xs"
                testid={actionTestid}
                disabled={actionDisabled}
                onClick={onaction}>{actionLabel}</Button
            >
        </div>
    {/if}
</div>

<style>
    /* In a table wider than its panel the question stays in view. */
    .row-confirm {
        position: sticky;
        inset-inline-start: var(--space-2);
        max-inline-size: calc(100cqi - 2 * var(--space-3));
        white-space: normal;
    }

    /* The warning tone gaps its flex items itself; the bare tone gets the
       same spacing from this wrapper around the two answers. */
    .row-confirm-answers {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: var(--space-2);
    }

    .warning {
        display: flex;
        align-items: center;
        gap: var(--space-2);
        flex-wrap: wrap;
        padding: var(--space-2);
        border: 1px solid var(--warning-ink);
        border-radius: var(--radius-sm);
        color: var(--warning-ink);
        font-size: var(--type-xs);
    }
</style>
