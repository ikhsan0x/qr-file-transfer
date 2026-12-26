<script lang="ts">
  import { onDestroy, onMount, tick } from 'svelte';
  import type { Advice } from '../lib/advice.ts';
  import { CameraFailure, openCamera, type CameraError, type Resolution } from '../lib/camera.ts';
  import { symbolCount, SYMBOL_SIZE } from '../lib/codec/codec.ts';
  import type { FileInfo } from '../lib/container.ts';
  import type { Quad } from '../lib/geometry.ts';
  import { fill, formatBytes, formatTime, i18n } from '../lib/i18n.svelte.ts';
  import { Receiver, type Progress } from '../lib/receiver.ts';
  import { deleteTransfer, listTransfers, type SavedTransfer } from '../lib/storage.ts';
  import { keepAwake } from '../lib/wake-lock.ts';
  import Glyph from './Glyph.svelte';
  import ProgressGrid from './ProgressGrid.svelte';

  type Stage = 'start' | 'opening' | 'scanning' | 'done';
  type Problem = CameraError | 'scanner' | 'tooNew';

  interface Result {
    info: FileInfo;
    url: string;
    file: File;
    seconds: number;
    rate: number;
  }

  /** Speed is measured over this long, so it settles but still follows changes. */
  const RATE_WINDOW_MS = 5000;

  const t = $derived(i18n.t);
  let stage = $state<Stage>('start');
  let problem = $state<Problem>();
  let resolution = $state<Resolution>('fast');
  let saved = $state<SavedTransfer[]>([]);
  let progress = $state<Progress>();
  let advice = $state<Advice>('aim');
  let notice = $state<'otherTransfer' | 'damaged'>();
  let rebuilding = $state(false);
  let outlines = $state<{ codes: Quad[]; width: number; height: number }>({ codes: [], width: 16, height: 9 });
  let result = $state<Result>();

  let video = $state<HTMLVideoElement>();
  let receiver: Receiver | undefined;
  let stream: MediaStream | undefined;
  let release: (() => void) | undefined;
  let noticeTimer: ReturnType<typeof setTimeout> | undefined;
  let firstAt = 0;
  let samples: { time: number; received: number }[] = [];
  let rate = $state(0);

  const share = $derived(progress ? Math.min(0.99, progress.received / (progress.needed + 2)) : 0);
  const secondsLeft = $derived(
    progress && rate > 0 ? ((progress.needed + 2 - progress.received) * SYMBOL_SIZE) / rate : undefined,
  );
  const canShare = $derived(result !== undefined && navigator.canShare?.({ files: [result.file] }) === true);

  onMount(refreshSaved);
  onDestroy(() => {
    close();
    if (result) URL.revokeObjectURL(result.url);
  });

  function refreshSaved() {
    listTransfers().then(
      (transfers) => (saved = transfers),
      () => (saved = []),
    );
  }

  function savedPercent({ received, length }: SavedTransfer): number {
    return Math.min(99, Math.floor((received / symbolCount(length)) * 100));
  }

  async function remove(key: string) {
    await deleteTransfer(key).catch(() => {});
    refreshSaved();
  }

  async function start() {
    if (result) URL.revokeObjectURL(result.url);
    result = progress = problem = notice = undefined;
    rebuilding = false;
    samples = [];
    rate = 0;
    advice = 'aim';
    outlines = { codes: [], width: 16, height: 9 };
    stage = 'opening';
    try {
      stream = await openCamera(resolution);
    } catch (error) {
      problem = error instanceof CameraFailure ? error.reason : 'unknown';
      stage = 'start';
      return;
    }
    await tick();
    // The page may have been left while the browser asked for permission.
    if (!video) {
      close();
      return;
    }
    video.srcObject = stream;
    await video.play().catch(() => {});
    stream.getVideoTracks()[0].addEventListener('ended', () => fail('busy'));
    stage = 'scanning';
    release = keepAwake();

    receiver = new Receiver(video, {
      progress: update,
      seen(codes, width, height) {
        outlines = { codes, width, height };
      },
      advice: (next) => (advice = next),
      otherTransfer: () => notify('otherTransfer'),
      rebuilding: () => (rebuilding = true),
      damaged() {
        rebuilding = false;
        progress = undefined;
        samples = [];
        notify('damaged');
      },
      tooNew: () => fail('tooNew'),
      done: finish,
      failed(error) {
        console.error(error);
        fail('scanner');
      },
    });
    receiver.start().catch((error) => {
      console.error(error);
      fail('scanner');
    });
  }

  function update(next: Progress) {
    const now = performance.now();
    // A new total means that another file took over.
    if (progress?.containerLength !== next.containerLength) samples = [];
    if (!samples.length) firstAt = now;
    progress = next;
    // Rebuilding can fail once in a while and simply waits for one more code.
    rebuilding = false;
    samples.push({ time: now, received: next.received });
    while (now - samples[0].time > RATE_WINDOW_MS) samples.shift();
    const elapsed = now - samples[0].time;
    if (elapsed > 500) rate = ((next.received - samples[0].received) * SYMBOL_SIZE * 1000) / elapsed;
  }

  function finish(info: FileInfo, bytes: ArrayBuffer) {
    // A tiny file can be complete with its very first code.
    const seconds = Math.max(0.1, (performance.now() - firstAt) / 1000);
    const file = new File([bytes], info.name, { type: info.type || 'application/octet-stream' });
    const fresh = progress ? (progress.received - progress.restored) * SYMBOL_SIZE : info.size;
    result = { info, file, url: URL.createObjectURL(file), seconds, rate: fresh / seconds };
    close();
    stage = 'done';
    navigator.vibrate?.(80);
  }

  function notify(kind: 'otherTransfer' | 'damaged') {
    notice = kind;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => (notice = undefined), kind === 'damaged' ? 8000 : 2500);
  }

  function fail(reason: Problem) {
    close();
    problem = reason;
    stage = 'start';
    refreshSaved();
  }

  function close() {
    receiver?.stop();
    receiver = undefined;
    for (const track of stream?.getTracks() ?? []) track.stop();
    stream = undefined;
    release?.();
    release = undefined;
    clearTimeout(noticeTimer);
  }

  function stop() {
    close();
    stage = 'start';
    // The last symbols are still on their way to the disk.
    setTimeout(refreshSaved, 400);
  }

  async function shareFile() {
    if (!result) return;
    // Rejects when the person closes the share sheet.
    await navigator.share({ files: [result.file] }).catch(() => {});
  }
</script>

{#if stage === 'done' && result}
  <div class="done">
    <span class="mark"><Glyph name="check" size={48} /></span>
    <div>
      <h1>{t.done}</h1>
      <p class="name">{result.info.name}</p>
    </div>
    <p class="numbers">
      {fill(t.doneIn, {
        size: formatBytes(result.info.size),
        time: formatTime(result.seconds),
        rate: formatBytes(result.rate),
      })}
    </p>
    <p class="soft">{t.verified}</p>
    <div class="buttons">
      <a class="button primary" href={result.url} download={result.info.name}>{t.save}</a>
      {#if canShare}<button onclick={shareFile}>{t.share}</button>{/if}
      <button onclick={start}>{t.another}</button>
    </div>
  </div>
{:else if stage === 'start'}
  <div class="start">
    <h1>{t.receive}</h1>
    <p>{t.receiveHint}</p>
    {#if problem}<p class="problem" role="alert">{t.errors[problem]}</p>{/if}
    <div class="buttons">
      <button class="primary" onclick={start}>{problem ? t.retry : t.openCamera}</button>
    </div>
    <label class="camera">
      <span>{t.camera}</span>
      <select bind:value={resolution}>
        <option value="fast">{t.cameraFast}</option>
        <option value="detail">{t.cameraDetail}</option>
      </select>
    </label>

    {#if saved.length}
      <section>
        <h2>{t.unfinished}</h2>
        <p class="soft">{t.unfinishedHint}</p>
        <ul>
          {#each saved as transfer (transfer.key)}
            <li>
              <span class="name">{transfer.info?.name ?? t.unnamed}</span>
              <span class="numbers">{savedPercent(transfer)}%</span>
              <button class="plain" onclick={() => remove(transfer.key)}>{t.remove}</button>
            </li>
          {/each}
        </ul>
      </section>
    {/if}
  </div>
{:else}
  <div class="scanning">
    <div class="view">
      <!-- svelte-ignore a11y_media_has_caption -->
      <video bind:this={video} playsinline muted></video>
      <svg viewBox="0 0 {outlines.width} {outlines.height}" aria-hidden="true">
        {#each outlines.codes as corners}
          <polygon points={corners.map(({ x, y }) => `${x},${y}`).join(' ')} />
        {/each}
      </svg>
      {#if stage === 'opening'}<p class="opening" role="status">{t.opening}</p>{/if}
    </div>

    <div class="panel">
      <p class={['hint', { quiet: advice === 'good' }]} role="status">
        {#if notice}
          {t[notice]}
        {:else if rebuilding}
          {t.rebuilding}
        {:else}
          {t.advice[advice]}
        {/if}
      </p>

      {#if progress}
        <div class="figures">
          <strong class="percent numbers">{Math.floor(share * 100)}%</strong>
          <div>
            <p class="name">{progress.info?.name ?? t.waitingInfo}</p>
            <p class="numbers soft">
              {#if progress.info}{formatBytes(progress.info.size)} ·{/if}
              {fill(t.rate, { rate: formatBytes(rate) })}
              {#if secondsLeft !== undefined}· {fill(t.left, { time: formatTime(secondsLeft) })}{/if}
            </p>
          </div>
        </div>
        <ProgressGrid {share} label={progress.info?.name ?? t.received} />
        {#if progress.restored > 0}
          <p class="soft">
            {fill(t.restored, { percent: Math.floor((progress.restored / progress.needed) * 100) })}
          </p>
        {/if}
      {/if}
      <button onclick={stop}>{t.stop}</button>
    </div>
  </div>
{/if}

<style>
  h1 {
    font-size: clamp(2rem, 6vw, 3rem);
  }

  h2 {
    font-size: 1.25rem;
  }

  .start,
  .done {
    display: grid;
    align-content: start;
    justify-items: start;
    gap: calc(var(--m) * 2.5);
    padding-top: calc(var(--m) * 2);
    min-width: 0;
  }

  .problem {
    max-width: 40rem;
    color: var(--alert);
    font-weight: 600;
  }

  .buttons {
    display: flex;
    flex-wrap: wrap;
    gap: calc(var(--m) * 1.5);
  }

  .camera {
    display: grid;
    gap: calc(var(--m) / 2);
    font-weight: 650;
  }

  select {
    min-height: 48px;
    padding: 0 calc(var(--m) * 1.5);
    border: 2px solid var(--line);
    border-radius: 0;
    background: var(--raised);
    font-weight: 400;
  }

  section {
    display: grid;
    gap: var(--m);
    width: 100%;
    max-width: 40rem;
    margin-top: calc(var(--m) * 2);
  }

  ul {
    margin: 0;
    padding: 0;
    list-style: none;
  }

  li {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto auto;
    align-items: center;
    gap: calc(var(--m) * 2);
    border-top: 1px solid var(--line);
  }

  .name {
    font-weight: 650;
    overflow-wrap: anywhere;
  }

  .mark {
    display: grid;
    place-items: center;
    width: 96px;
    height: 96px;
    background: var(--signal);
    color: var(--on-signal);
  }

  .scanning {
    display: grid;
    align-content: start;
    gap: calc(var(--m) * 2);
    min-width: 0;
  }

  .view {
    position: relative;
    display: grid;
    background: #000;
    /* The full camera picture has to stay visible, so nothing is cropped. */
    max-height: 58dvh;
    min-height: 220px;
    overflow: hidden;
  }

  video,
  .view svg {
    grid-area: 1 / 1;
    width: 100%;
    height: 100%;
    max-height: 58dvh;
    object-fit: contain;
  }

  polygon {
    fill: rgb(255 214 10 / 0.22);
    stroke: var(--signal);
    stroke-width: 3;
    vector-effect: non-scaling-stroke;
  }

  .opening {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    color: #fff;
  }

  .panel {
    display: grid;
    align-content: start;
    gap: calc(var(--m) * 1.5);
    min-width: 0;
  }

  .hint {
    padding: calc(var(--m) * 1.25) calc(var(--m) * 1.5);
    background: var(--signal);
    color: var(--on-signal);
    font-weight: 600;
  }

  .hint.quiet {
    background: var(--raised);
    color: var(--ink);
  }

  .figures {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    align-items: center;
    gap: calc(var(--m) * 2);
  }

  .percent {
    min-width: 3.4ch;
    font-size: 2.75rem;
    font-stretch: 118%;
    line-height: 1;
  }

  @media (min-width: 900px) {
    .scanning {
      grid-template-columns: minmax(0, 3fr) minmax(280px, 2fr);
    }

    .view,
    video,
    .view svg {
      max-height: 74dvh;
    }
  }
</style>
