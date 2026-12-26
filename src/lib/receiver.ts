/** Feeds camera frames to a pool of scan workers and reports what happens. */

import type { AssembleReply, AssembleRequest } from '../workers/assemble.worker.ts';
import type { ScanReply, ScanRequest, SeenCode } from '../workers/scan.worker.ts';
import { Advisor, type Advice } from './advice.ts';
import type { FileInfo } from './container.ts';
import { boundsWithMargin, gridQuad, type Quad, type Rect } from './geometry.ts';
import { codecModule, readerModule } from './modules.ts';
import { versionOfPacket } from './profiles.ts';

export interface Progress {
  info: FileInfo | null;
  received: number;
  needed: number;
  restored: number;
  containerLength: number;
}

export interface ReceiverEvents {
  progress(progress: Progress): void;
  /** Outlines of the codes read in the newest frame, in camera pixels. */
  seen(codes: Quad[], width: number, height: number): void;
  advice(advice: Advice): void;
  otherTransfer(): void;
  rebuilding(): void;
  done(info: FileInfo, file: ArrayBuffer): void;
  damaged(): void;
  /** The sender uses a newer version of this page. */
  tooNew(): void;
  failed(error: unknown): void;
}

export interface Statistics {
  /** Frames the camera delivered to the page. */
  frames: number;
  /** Frames dropped because every worker was busy. */
  dropped: number;
  codes: number;
  scanMilliseconds: number;
}

/** After this many frames without a code the next scan looks at the whole picture again. */
const LOSE_CROP_AFTER = 4;

export class Receiver {
  readonly statistics: Statistics = { frames: 0, dropped: 0, codes: 0, scanMilliseconds: 0 };
  readonly #video: HTMLVideoElement;
  readonly #events: ReceiverEvents;
  readonly #idle: Worker[] = [];
  readonly #workers: Worker[] = [];
  #assembler: Worker | undefined;
  #crop: Rect | null = null;
  #misses = 0;
  #stopped = false;
  #frameRequest = 0;
  #timer: ReturnType<typeof setInterval> | undefined;
  #advisor = new Advisor(performance.now());

  constructor(video: HTMLVideoElement, events: ReceiverEvents) {
    this.#video = video;
    this.#events = events;
  }

  async start(): Promise<void> {
    const [zxing, codec] = await Promise.all([readerModule(), codecModule()]);
    if (this.#stopped) return;

    const count = Math.min(4, Math.max(2, (navigator.hardwareConcurrency || 4) - 1));
    const ports: MessagePort[] = [];
    for (let i = 0; i < count; i++) {
      const channel = new MessageChannel();
      ports.push(channel.port1);
      const worker = new Worker(new URL('../workers/scan.worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = ({ data }: MessageEvent<ScanReply>) => {
        if (data.type === 'scanned') this.#scanned(data.codes, data.milliseconds);
        this.#idle.push(worker);
      };
      worker.onerror = (event) => this.#events.failed(event.message);
      const request: ScanRequest = { type: 'open', zxing, codec, packets: channel.port2 };
      worker.postMessage(request, [channel.port2]);
      this.#workers.push(worker);
    }

    this.#assembler = new Worker(new URL('../workers/assemble.worker.ts', import.meta.url), { type: 'module' });
    this.#assembler.onmessage = ({ data }: MessageEvent<AssembleReply>) => this.#assembled(data);
    this.#assembler.onerror = (event) => this.#events.failed(event.message);
    this.#assembler.postMessage({ type: 'open', module: codec, ports } satisfies AssembleRequest, ports);

    // A phone may freeze or drop a hidden page without another warning.
    document.addEventListener('visibilitychange', this.#saveNow);
    addEventListener('pagehide', this.#saveNow);
    this.#timer = setInterval(() => this.#events.advice(this.#advisor.advise(performance.now())), 500);
    this.#requestFrame();
  }

  stop(): void {
    if (this.#stopped) return;
    this.#stopped = true;
    clearInterval(this.#timer);
    document.removeEventListener('visibilitychange', this.#saveNow);
    removeEventListener('pagehide', this.#saveNow);
    if (this.#video.cancelVideoFrameCallback) this.#video.cancelVideoFrameCallback(this.#frameRequest);
    else cancelAnimationFrame(this.#frameRequest);
    for (const worker of this.#workers) worker.terminate();
    // Leaves time for the last symbols to reach the disk.
    this.#saveNow();
    const assembler = this.#assembler;
    if (assembler) {
      assembler.onmessage = null;
      setTimeout(() => assembler.terminate(), 2000);
    }
  }

  readonly #saveNow = () => {
    this.#assembler?.postMessage({ type: 'save' } satisfies AssembleRequest);
  };

  #requestFrame(): void {
    if (this.#stopped) return;
    const next = () => {
      void this.#grab();
      this.#requestFrame();
    };
    this.#frameRequest = this.#video.requestVideoFrameCallback
      ? this.#video.requestVideoFrameCallback(next)
      : requestAnimationFrame(next);
  }

  async #grab(): Promise<void> {
    const video = this.#video;
    if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !video.videoWidth) return;
    this.statistics.frames++;
    const worker = this.#idle.shift();
    if (!worker) {
      this.statistics.dropped++;
      return;
    }
    try {
      // VideoFrame shares the camera's memory, ImageBitmap is the slower stand-in.
      const frame =
        typeof VideoFrame === 'function'
          ? new VideoFrame(video, { timestamp: performance.now() * 1000 })
          : await createImageBitmap(video);
      const request: ScanRequest = { type: 'frame', frame, crop: this.#crop };
      worker.postMessage(request, [frame]);
    } catch {
      // The camera was not ready for this frame. The next one will do.
      this.#idle.push(worker);
    }
  }

  #scanned(codes: SeenCode[], milliseconds: number): void {
    if (this.#stopped) return;
    this.statistics.codes += codes.length;
    this.statistics.scanMilliseconds += milliseconds;
    this.#advisor.add({
      time: performance.now(),
      cells: codes.map(({ grid }) => grid.index),
      gridCells: codes.length ? codes[0].grid.columns * codes[0].grid.rows : 0,
    });

    const { videoWidth, videoHeight } = this.#video;
    if (codes.length) {
      this.#misses = 0;
      // One code is enough to know where the whole grid is.
      const corners = codes.flatMap(({ corners, grid, packetBytes }) =>
        gridQuad(corners, grid, versionOfPacket(packetBytes)),
      );
      this.#crop = boundsWithMargin(corners, videoWidth, videoHeight);
      this.#events.seen(
        codes.map(({ corners }) => corners),
        videoWidth,
        videoHeight,
      );
    } else if (++this.#misses >= LOSE_CROP_AFTER) {
      this.#crop = null;
      this.#events.seen([], videoWidth, videoHeight);
    }
  }

  #assembled(message: AssembleReply): void {
    if (this.#stopped) return;
    switch (message.type) {
      case 'progress':
        this.#events.progress(message);
        break;
      case 'other-transfer':
        this.#events.otherTransfer();
        break;
      case 'rebuilding':
        this.#events.rebuilding();
        break;
      case 'done':
        this.stop();
        this.#events.done(message.info, message.file);
        break;
      case 'too-new':
        this.#events.tooNew();
        break;
      case 'damaged':
        this.#events.damaged();
        break;
    }
  }
}
