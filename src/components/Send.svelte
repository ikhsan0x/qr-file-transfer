<script lang="ts">
  import { onDestroy } from 'svelte';
  import { MAX_FILE_SIZE } from '../lib/container.ts';
  import { symbolCount, SYMBOL_SIZE } from '../lib/codec/codec.ts';
  import { fill, formatBytes, formatTime, i18n } from '../lib/i18n.svelte.ts';
  import { Player, type ReadyFile } from '../lib/player.ts';
  import { cellsFor, DEFAULT_LEVEL, LEVELS, levelRate, type Layout } from '../lib/profiles.ts';
  import { keepAwake } from '../lib/wake-lock.ts';
  import SiteCode from './SiteCode.svelte';

  type Stage = 'pick' | 'preparing' | 'playing';

  const t = $derived(i18n.t);
  let stage = $state<Stage>('pick');
  let problem = $state<{ kind: 'tooLarge' | 'tooLargeSent'; bytes: number } | { kind: 'failed' }>();
  let file = $state<File>();
  let ready = $state.raw<ReadyFile>();
  let levelIndex = $state(DEFAULT_LEVEL);
  let layout = $state<Layout>();
  let paused = $state(false);
  let dragging = $state(false);
  let fullscreen = $state(false);

  let root = $state<HTMLElement>();
  let canvas = $state<HTMLCanvasElement>();
  let stageWidth = $state(0);
  let stageHeight = $state(0);
  let player = $state.raw<Player>();
  let release: (() => void) | undefined;

  const containerLength = $derived(ready?.containerLength ?? 0);
  const level = $derived(LEVELS[levelIndex]);
  const rate = $derived(levelRate(level, cellsFor(level, containerLength)));
  const seconds = $derived(((symbolCount(containerLength) + 2) * SYMBOL_SIZE) / rate);

  /** Whole device pixels per module, so every module is drawn equally wide. */
  const scale = $derived.by(() => {
    if (!layout || !stageWidth || !stageHeight) return 1;
    const exact = Math.min(stageWidth / layout.width, stageHeight / layout.height) * devicePixelRatio;
    return exact >= 1 ? Math.floor(exact) : exact;
  });

  $effect(() => {
    if (stageWidth && stageHeight) player?.arrange(level, stageWidth / stageHeight);
  });

  function choose(files: FileList | null | undefined) {
    const chosen = files?.[0];
    if (!chosen) return;
    if (chosen.size > MAX_FILE_SIZE) {
      problem = { kind: 'tooLarge', bytes: chosen.size };
      return;
    }
    problem = undefined;
    file = chosen;
    stage = 'preparing';
  }

  // The canvas exists as soon as a file is chosen, the player starts with it.
  $effect(() => {
    if (!canvas || !file) return;
    const started = new Player(canvas, {
      ready(next) {
        ready = next;
        stage = 'playing';
      },
      tooLarge(sent) {
        const bytes = sent ?? file!.size;
        stop();
        problem = { kind: sent ? 'tooLargeSent' : 'tooLarge', bytes };
      },
      layout(next) {
        layout = next;
      },
      failed: fail,
    });
    player = started;
    release = keepAwake();
    started.open(file).catch(fail);
    return () => {
      started.close();
      release?.();
      player = undefined;
    };
  });

  function fail(error: unknown) {
    console.error(error);
    stop();
    problem = { kind: 'failed' };
  }

  function stop() {
    if (document.fullscreenElement) void document.exitFullscreen();
    file = undefined;
    ready = undefined;
    layout = undefined;
    paused = false;
    stage = 'pick';
  }

  function togglePause() {
    paused = !paused;
    if (player) player.paused = paused;
  }

  function toggleFullscreen() {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void root?.requestFullscreen?.();
  }

  onDestroy(() => {
    if (document.fullscreenElement) void document.exitFullscreen();
  });
</script>

<svelte:document onfullscreenchange={() => (fullscreen = document.fullscreenElement !== null)} />

{#if stage === 'pick'}
  <div class="pick">
    <h1>{t.send}</h1>
    <label
      class={['drop', { dragging }]}
      ondragover={(event) => {
        event.preventDefault();
        dragging = true;
      }}
      ondragleave={() => (dragging = false)}
      ondrop={(event) => {
        event.preventDefault();
        dragging = false;
        choose(event.dataTransfer?.files);
      }}
    >
      <input type="file" onchange={(event) => choose(event.currentTarget.files)} />
      <span class="button primary">{t.pick}</span>
      <span>{t.drop}</span>
      <span class="soft">{t.limit}</span>
    </label>
    {#if problem}
      <p class="problem" role="alert">
        {problem.kind === 'failed' ? t.prepareFailed : fill(t[problem.kind], { size: formatBytes(problem.bytes) })}
      </p>
    {/if}
    <SiteCode />
  </div>
{:else}
  <div class={['sending', { fullscreen }]} bind:this={root}>
    <div class="stage" bind:clientWidth={stageWidth} bind:clientHeight={stageHeight}>
      <canvas
        bind:this={canvas}
        class={{ hidden: stage !== 'playing' || !layout }}
        style:width="{layout ? (layout.width * scale) / devicePixelRatio : 0}px"
        style:height="{layout ? (layout.height * scale) / devicePixelRatio : 0}px"
        aria-hidden="true"
      ></canvas>
      {#if stage === 'preparing'}
        <p class="preparing" role="status">{fill(t.preparing, { name: file?.name ?? '' })}</p>
      {/if}
    </div>

    <div class="controls">
      <div class="about">
        <strong class="name">{file?.name}</strong>
        <span class="numbers soft">
          {formatBytes(file?.size ?? 0)}
          {#if ready}
            {#if ready.compressed}{fill(t.shrunk, { size: formatBytes(containerLength) })}{/if}
            · {fill(t.estimate, { time: formatTime(seconds) })} · {fill(t.rate, { rate: formatBytes(rate) })}
          {/if}
        </span>
      </div>
      <label class="speed">
        <span>{t.speed}: <strong>{t.speeds[levelIndex]}</strong></span>
        <input
          type="range"
          min="0"
          max={LEVELS.length - 1}
          step="1"
          bind:value={levelIndex}
          aria-valuetext={t.speeds[levelIndex]}
        />
      </label>
      <div class="buttons">
        <button onclick={togglePause} disabled={stage !== 'playing'}>{paused ? t.resume : t.pause}</button>
        {#if document.fullscreenEnabled}
          <button onclick={toggleFullscreen} aria-pressed={fullscreen}>{t.fullscreen}</button>
        {/if}
        <button onclick={stop}>{t.stop}</button>
      </div>
      <p class="tip soft">
        {layout && scale < 2 ? t.tooSmall : `${t.sendTip} ${t.flicker}`}
        {#if ready?.needsUpdate}{t.needsUpdate}{/if}
      </p>
    </div>
  </div>
{/if}

<style>
  h1 {
    font-size: clamp(2rem, 6vw, 3rem);
  }

  .pick {
    display: grid;
    align-content: start;
    gap: calc(var(--m) * 3);
    padding-top: calc(var(--m) * 2);
  }

  .drop {
    position: relative;
    display: grid;
    place-items: center;
    align-content: center;
    gap: var(--m);
    min-height: 260px;
    padding: calc(var(--m) * 3);
    border: 2px dashed var(--ink);
    background: var(--raised);
    text-align: center;
    cursor: pointer;
  }

  .drop.dragging {
    border-style: solid;
    background: color-mix(in srgb, var(--signal) 22%, var(--raised));
  }

  /* Covers the label but stays reachable for the keyboard. */
  .drop input {
    position: absolute;
    inset: 0;
    opacity: 0;
    cursor: pointer;
  }

  .drop:has(:focus-visible) {
    outline: 3px solid light-dark(#1b4dff, #8fb0ff);
    outline-offset: 3px;
  }

  .problem {
    color: var(--alert);
    font-weight: 600;
  }

  .sending {
    display: grid;
    grid-template-rows: minmax(0, 1fr) auto;
    gap: calc(var(--m) * 2);
    /* Room for the header above and the page padding below. */
    height: calc(100dvh - 56px - var(--m) * 5);
    min-height: 480px;
  }

  .sending.fullscreen {
    height: 100dvh;
    padding: var(--m);
    background: #fff;
    color: #121410;
    color-scheme: light;
  }

  .fullscreen .tip {
    display: none;
  }

  /* Always white: the codes need a bright margin in dark mode too. */
  .stage {
    display: grid;
    place-items: center;
    min-height: 0;
    overflow: hidden;
    background: #fff;
    color: #121410;
  }

  canvas {
    image-rendering: pixelated;
  }

  .hidden {
    visibility: hidden;
    position: absolute;
  }

  .preparing {
    padding: calc(var(--m) * 2);
    font-weight: 650;
    overflow-wrap: anywhere;
  }

  .controls {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(200px, 300px) auto;
    align-items: center;
    gap: var(--m) calc(var(--m) * 3);
  }

  .about {
    display: grid;
    min-width: 0;
  }

  .name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .speed {
    display: grid;
  }

  input[type='range'] {
    width: 100%;
    height: 32px;
    margin: 0;
    accent-color: var(--ink);
  }

  .buttons {
    display: flex;
    flex-wrap: wrap;
    gap: var(--m);
  }

  .tip {
    grid-column: 1 / -1;
    font-size: 0.9375rem;
  }

  @media (max-width: 760px) {
    .sending {
      gap: var(--m);
    }

    .controls {
      grid-template-columns: minmax(0, 1fr);
      gap: var(--m);
    }

    .buttons > button {
      flex: 1;
      padding: 0 var(--m);
    }

    .tip {
      font-size: 0.875rem;
      line-height: 1.4;
    }
  }
</style>
