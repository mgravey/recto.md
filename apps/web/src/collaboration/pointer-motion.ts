import type { PointerBox } from './pointers.js';

interface Track {
  samples: Sample[];
  box: PointerBox | undefined;
}

interface Sample {
  x: number;
  y: number;
  received: number;
  due: number;
}

export const DEFAULT_DELAY = 150;
export const MAX_DELAY = 500;

function place(element: HTMLElement, x: number, y: number, box?: PointerBox) {
  if (box) {
    const bounds = box.measure?.() ?? box;
    x = bounds.left + x * bounds.width;
    y = bounds.top + y * bounds.height;
  }
  element.style.transform = `translate(${x}px, ${y}px)`;
}

// Interpolate after each pane has mapped the remote anchor into its own layout.
// Keep only moving arrows in the animation loop. A removed or idle marker can
// be collected without an explicit removal callback from CodeMirror.
export class PointerMotion {
  private delay = DEFAULT_DELAY;
  private tracks = new WeakMap<HTMLElement, Track>();
  private active = new Set<HTMLElement>();
  private frame: number | undefined;

  setDelay(ms: number) {
    if (ms === this.delay) return;
    this.delay = ms;
    if (this.frame !== undefined) cancelAnimationFrame(this.frame);
    this.frame = undefined;
    for (const element of this.active) {
      const { samples, box } = this.tracks.get(element)!;
      const latest = samples.at(-1)!;
      place(element, latest.x, latest.y, box);
    }
    this.active.clear();
    this.tracks = new WeakMap();
  }

  readonly move = (element: HTMLElement, x: number, y: number, box?: PointerBox) => {
    // All buffered samples share the latest table bounds. Reflow can move
    // the table by an entire page while a gesture is still playing.
    if (box) {
      x = (x - box.left) / box.width;
      y = (y - box.top) / box.height;
    }
    const now = performance.now();
    const track = this.tracks.get(element);
    if (!track || Boolean(track.box) !== Boolean(box) || track.box?.anchor !== box?.anchor) {
      this.active.delete(element);
      // The basic pointer layer uses a short CSS transition. Never add it
      // on top of frame interpolation, including the zero-delay comparison.
      element.style.transition = 'none';
      place(element, x, y, box);
      if (this.delay) this.tracks.set(element, { box, samples: [{ x, y, received: now, due: now + this.delay }] });
      return;
    }
    track.box = box;
    const { samples } = track;
    const previous = samples.at(-1)!;
    if (Math.abs(previous.x - x) < 1e-6 && Math.abs(previous.y - y) < 1e-6) {
      if (box && samples.length === 1) place(element, x, y, box);
      return;
    }

    // Samples normally arrive 50 ms apart. Absorb uneven delivery, then
    // retire the extra delay gradually, keeping playback times in order.
    // Long pauses mean the writer stopped moving, not network congestion.
    const gap = now - previous.received;
    const extra = gap > 250 ? 0 : Math.max(0, gap - 75, previous.due - previous.received - this.delay - gap / 4);
    if (samples.length === 1 && previous.due < now) previous.due = now;
    samples.push({ x, y, received: now, due: now + Math.min(MAX_DELAY, this.delay + extra) });
    this.active.add(element);
    this.frame ??= requestAnimationFrame(this.draw);
  };

  private draw = (now: number) => {
    this.frame = undefined;
    for (const element of this.active) {
      const { samples, box } = this.tracks.get(element)!;
      if (!element.isConnected) {
        this.active.delete(element);
        this.tracks.delete(element);
        continue;
      }
      while (samples.length > 1 && samples[1]!.due <= now) samples.shift();
      const from = samples[0]!;
      const to = samples[1];
      if (!to) {
        place(element, from.x, from.y, box);
        this.active.delete(element);
      } else if (now > from.due) {
        const progress = (now - from.due) / (to.due - from.due);
        place(element, from.x + (to.x - from.x) * progress, from.y + (to.y - from.y) * progress, box);
      } else if (box) place(element, from.x, from.y, box);
    }
    if (this.active.size) this.frame = requestAnimationFrame(this.draw);
  };
}
