<script lang="ts">
  /** Small pictures drawn from square modules, like the codes themselves. */
  const SHAPES = {
    up: ['...#...', '..###..', '.#####.', '...#...', '...#...', '...#...', '.#####.'],
    down: ['...#...', '...#...', '...#...', '.#####.', '..###..', '...#...', '.#####.'],
    check: ['......#', '.....##', '#...##.', '##.##..', '.###...', '..#....', '.......'],
  };

  let { name, size = 56 }: { name: keyof typeof SHAPES; size?: number } = $props();

  const path = $derived(
    SHAPES[name].flatMap((row, y) => [...row].map((c, x) => (c === '#' ? `M${x} ${y}h1v1h-1z` : ''))).join(''),
  );
</script>

<svg viewBox="0 0 7 7" width={size} height={size} shape-rendering="crispEdges" aria-hidden="true">
  <path d={path} fill="currentColor" />
</svg>
