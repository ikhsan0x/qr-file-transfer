/** Shows prepared frames at a steady pace. */

import type { SenderReply, SenderRequest } from '../workers/sender.worker.ts';
import { codecModule } from './modules.ts';
import type { Layout, Level } from './profiles.ts';

/** Frames drawn ahead, enough to ride out a busy moment. */
const AHEAD = 4;

export type ReadyFile = Extract<SenderReply, { type: 'ready' }>;

export interface PlayerEvents {
  ready(file: ReadyFile): void;
  /** `sent` is the size after compression, if it came to that. */
  tooLarge(sent: number | undefined): void;
  layout(layout: Layout, cells: number): void;
  failed(message: string): void;
}

export class Player {
  readonly #worker = new Worker(new URL('../workers/sender.worker.ts', import.meta.url), { type: 'module' });
  readonly #canvas: HTMLCanvasElement;
  readonly #context: CanvasRenderingContext2D;
  readonly #events: PlayerEvents;
  readonly #frames: ImageData[] = [];
  #generation = 0;
  #requested = 0;
  #level: Level | undefined;
  #aspect = 0;
  #animation = 0;
  #nextAt = 0;
  #open = false;
  paused = false;
  /** Frames that reached the screen. */
  shown = 0;

  constructor(canvas: HTMLCanvasElement, events: PlayerEvents) {
    this.#canvas = canvas;
    this.#context = canvas.getContext('2d', { alpha: false })!;
    this.#events = events;
    this.#worker.onmessage = ({ data }: MessageEvent<SenderReply>) => this.#receive(data);
    this.#worker.onerror = (event) => events.failed(event.message);
  }

  async open(file: File): Promise<void> {
    this.#send({ type: 'open', module: await codecModule(), file });
  }

  /** Changes speed or shape. What the receiver already has stays useful. */
  arrange(level: Level, aspect: number): void {
    if (level === this.#level && Math.abs(aspect - this.#aspect) < 0.01) return;
    this.#level = level;
    this.#aspect = aspect;
    if (this.#open) this.#send({ type: 'layout', level, aspect });
  }

  close(): void {
    cancelAnimationFrame(this.#animation);
    this.#worker.terminate();
  }

  #send(request: SenderRequest, transfer: Transferable[] = []): void {
    this.#worker.postMessage(request, transfer);
  }

  #receive(message: SenderReply): void {
    switch (message.type) {
      case 'ready':
        this.#open = true;
        this.#events.ready(message);
        if (this.#level) this.#send({ type: 'layout', level: this.#level, aspect: this.#aspect });
        this.#animation = requestAnimationFrame(this.#tick);
        break;
      case 'layout':
        this.#generation = message.generation;
        this.#frames.length = 0;
        this.#requested = 0;
        this.#events.layout(message.layout, message.cells);
        this.#refill();
        break;
      case 'frame':
        // Frames from before the last change have the wrong size.
        if (message.generation !== this.#generation) return;
        this.#requested--;
        this.#frames.push(message.image);
        break;
      case 'too-large':
        this.#events.tooLarge(message.sent);
        break;
      case 'error':
        this.#events.failed(message.message);
        break;
    }
  }

  #refill(buffer?: ArrayBuffer): void {
    while (this.#frames.length + this.#requested < AHEAD) {
      this.#requested++;
      this.#send({ type: 'draw', buffer }, buffer ? [buffer] : []);
      buffer = undefined;
    }
  }

  readonly #tick = (now: number) => {
    this.#animation = requestAnimationFrame(this.#tick);
    const image = this.#frames[0];
    // Half a screen refresh of slack keeps the pace even on 60, 90 and 120 Hz.
    if (this.paused || !image || !this.#level || now < this.#nextAt - 4) return;
    const period = 1000 / this.#level.fps;
    this.#nextAt = Math.max(this.#nextAt + period, now + period / 2);
    this.#frames.shift();
    if (this.#canvas.width !== image.width || this.#canvas.height !== image.height) {
      this.#canvas.width = image.width;
      this.#canvas.height = image.height;
    }
    this.#context.putImageData(image, 0, 0);
    this.shown++;
    this.#refill(image.data.buffer);
  };
}
