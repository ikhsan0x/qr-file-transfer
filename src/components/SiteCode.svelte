<script lang="ts">
  /** A normal QR code that opens the receive page on the other device. */
  import { Codec } from '../lib/codec/codec.ts';
  import { i18n } from '../lib/i18n.svelte.ts';
  import { codecModule } from '../lib/modules.ts';

  const t = $derived(i18n.t);
  let canvas = $state<HTMLCanvasElement>();
  let shown = $state(false);

  $effect(() => {
    const target = canvas;
    if (!target) return;
    const address = new URL('#receive', location.href).href;
    codecModule()
      .then((module) => Codec.load(module))
      .then((codec) => {
        const image = codec.textCode(address);
        target.width = image.width;
        target.height = image.height;
        target.getContext('2d')!.putImageData(image, 0, 0);
        shown = true;
      })
      .catch(console.error);
  });
</script>

<div class="site">
  <div class="paper"><canvas bind:this={canvas} class={{ shown }} aria-hidden="true"></canvas></div>
  <p>
    <strong>{t.openOnPhone}</strong><br />
    <span class="soft">{t.openOnPhoneHint}</span>
  </p>
</div>

<style>
  .site {
    display: flex;
    align-items: center;
    gap: calc(var(--m) * 2.5);
  }

  .paper {
    flex: none;
    padding: 12px;
    background: #fff;
  }

  canvas {
    display: block;
    width: 132px;
    height: 132px;
    opacity: 0;
    image-rendering: pixelated;
  }

  .shown {
    opacity: 1;
  }
</style>
