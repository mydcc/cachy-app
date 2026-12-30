<script lang="ts">
  let { oncancel }: { oncancel: (orderId: string, symbol: string) => void } =
    $props();
</script>

<button type="button" data-testid="cancel-order" onclick={() => oncancel("1", "BTCUSDT")}>
  cancel
</button>
