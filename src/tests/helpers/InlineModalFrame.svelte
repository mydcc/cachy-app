<!--
  Stands in for ModalFrame in component tests: the content renders in place
  instead of on the window stack.
-->
<script lang="ts">
  import type { Snippet } from "svelte";

  let { children }: { children?: Snippet } = $props();
</script>

{@render children?.()}
