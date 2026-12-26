<script lang="ts">
  /**
   * Progress as a field of modules. Symbols arrive in no particular order and
   * any of them will do, so the cells fill in scattered rather than left to right.
   */
  const COLUMNS = 40;
  const ROWS = 10;
  const CELLS = COLUMNS * ROWS;

  // A multiplicative step through a prime field visits every cell once.
  const order = (() => {
    const cells: number[] = [];
    for (let i = 1, at = 1; i <= 400; i++) {
      at = (at * 3) % 401;
      if (at <= CELLS) cells.push(at - 1);
    }
    return cells;
  })();

  let { share, label }: { share: number; label: string } = $props();

  const filled = $derived(
    order
      .slice(0, Math.floor(Math.min(1, share) * CELLS))
      .map((cell) => `M${cell % COLUMNS} ${Math.floor(cell / COLUMNS)}h1v1h-1z`)
      .join(''),
  );
</script>

<svg
  viewBox="0 0 {COLUMNS} {ROWS}"
  shape-rendering="crispEdges"
  role="progressbar"
  aria-label={label}
  aria-valuemin="0"
  aria-valuemax="100"
  aria-valuenow={Math.floor(share * 100)}
>
  <path class="filled" d={filled} />
</svg>

<style>
  svg {
    display: block;
    width: 100%;
    background: var(--raised);
    box-shadow: 0 0 0 2px var(--ink);
  }

  .filled {
    fill: light-dark(var(--ink), var(--signal));
  }
</style>
