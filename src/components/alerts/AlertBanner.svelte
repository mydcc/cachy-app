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
  FEAT-0990 — the one warning banner of the alert surfaces.

  The composer, the desk and the manage list each drew their own version of
  "the engine cannot evaluate right now" (.banner--warning, .engine-warning,
  .cc-engine-warning); they now render this. The legacy class names stay on
  the element so existing queries keep their hooks, and the caller's own class
  carries only what this component cannot know about its place (a margin in the
  panel, flex-shrink in the desk header).
-->
<script lang="ts">
    import type { Snippet } from "svelte";

    let {
        role,
        testid,
        class: className = "",
        children,
    }: {
        role?: string;
        testid?: string;
        class?: string;
        children: Snippet;
    } = $props();
</script>

<div class="banner banner--warning {className}" {role} data-testid={testid}>
    {@render children()}
</div>

<style>
    .banner {
        padding: var(--space-2) var(--space-3);
        background: var(--bg-secondary);
        border-left: 3px solid var(--warning-color, var(--border-color));
        border-radius: var(--radius-sm);
        color: var(--text-primary);
        font-size: var(--text-sm);
        line-height: 1.5;
    }
    .banner :global(p) {
        margin: 0;
    }
    .banner :global(p + p) {
        margin-block-start: var(--space-1);
    }
    .banner :global(ul) {
        margin: var(--space-1) 0 0 0;
        padding-left: var(--space-4);
    }
</style>
