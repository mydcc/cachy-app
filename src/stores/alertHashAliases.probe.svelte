<script lang="ts">
  import { alertState } from "./alerts.svelte";

  const rows = $derived(
    [...alertState.botHashAliases.entries()].map(([legacy, current]) => `${legacy}>${current}`),
  );
</script>

<!--
  Test-only anchor for alerts.hashAliases.component.test.ts — never imported
  by the app. It reads `alertState.botHashAliases` the way the journal does:
  inside a mounted component's derived. An unowned read from a plain test
  file re-evaluates on every access and cannot show a missing dependency.
-->
<ul data-testid="hash-alias-probe">
  {#each rows as row (row)}
    <li>{row}</li>
  {/each}
</ul>
