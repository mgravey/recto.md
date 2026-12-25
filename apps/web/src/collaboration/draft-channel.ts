/** Ordered RTC data channel. A slow or interrupted peer resyncs from Yjs,
 * never an unlimited outgoing queue. Images have lower priority than edits. */
const CHUNK = 8192;
const HIGH_WATER = 256 * 1024;
const MAX_UPDATE = 8 * 1024 * 1024;
const MORE = 128;
export const VECTOR = 1;
export const UPDATE = 2;
export const IMAGE = 3;

export class DraftChannel {
  private queue: (string | ArrayBuffer)[] = [];
  private queued = 0;
  private pendingPresence = new Map<number, string>();
  private parts: Uint8Array[] = [];
  private partBytes = 0;
  private partKind = 0;
  private closed = false;
  private images: Uint8Array | undefined;

  constructor(
    private readonly rtc: RTCDataChannel,
    private readonly control: (message: Record<string, unknown>) => void,
    private readonly binary: (kind: number, data: Uint8Array) => void,
    private readonly onClose: () => void,
    private readonly onError: (reason: unknown) => void,
  ) {
    rtc.binaryType = 'arraybuffer';
    rtc.bufferedAmountLowThreshold = HIGH_WATER / 2;
    rtc.onbufferedamountlow = () => this.drain();
    rtc.onmessage = ({ data }) => {
      try {
        this.receive(data);
      } catch (error) {
        this.onError(error);
      }
    };
    rtc.addEventListener('close', onClose);
    // The transport can reconnect this seat after a transient RTC failure.
    // Reserve onError for protocol and queue failures that require intervention.
    rtc.addEventListener('error', onClose);
  }

  private receive(data: unknown) {
    if (typeof data === 'string') {
      if (data.length > CHUNK || this.parts.length) throw new Error('Invalid shared draft message.');
      this.control(JSON.parse(data));
      return;
    }
    if (!(data instanceof ArrayBuffer) || data.byteLength < 2 || data.byteLength > CHUNK) {
      throw new Error('Invalid shared draft frame.');
    }
    const header = new Uint8Array(data)[0]!;
    const kind = header & ~MORE;
    const body = new Uint8Array(data, 1);
    if (header === IMAGE && !this.parts.length) {
      this.binary(IMAGE, body);
      return;
    }
    if (
      (kind !== VECTOR && kind !== UPDATE) ||
      (this.parts.length && this.partKind !== kind) ||
      this.partBytes + body.length > MAX_UPDATE ||
      (header & MORE && data.byteLength !== CHUNK)
    ) {
      throw new Error('Invalid or oversized shared draft update.');
    }
    if (header & MORE) {
      this.partKind = kind;
      this.parts.push(body);
      this.partBytes += body.length;
      return;
    }
    if (!this.parts.length) {
      this.binary(kind, body);
      return;
    }
    const combined = new Uint8Array(this.partBytes + body.length);
    let offset = 0;
    for (const part of this.parts) {
      combined.set(part, offset);
      offset += part.length;
    }
    combined.set(body, offset);
    this.parts = [];
    this.partBytes = 0;
    this.binary(kind, combined);
  }

  // Keep the final sample (especially a clear) during backpressure. IDs
  // are the bounded writer slots assigned by this room, never peer input.
  sendPresence(id: number, message: object) {
    if (this.closed) return;
    this.pendingPresence.set(id, JSON.stringify(message));
    this.drain(false);
  }

  forgetPresence(id: number) {
    this.pendingPresence.delete(id);
  }

  send(message: object) {
    this.enqueue(JSON.stringify(message));
  }

  sendBinary(kind: number, bytes: Uint8Array) {
    if (bytes.length > MAX_UPDATE) {
      this.onError(new Error('Draft is too large to synchronize. Download a copy before leaving.'));
      return;
    }
    for (let offset = 0; offset < bytes.length && !this.closed; offset += CHUNK - 1) {
      const body = bytes.subarray(offset, offset + CHUNK - 1);
      const frame = new Uint8Array(body.length + 1);
      frame[0] = kind | (offset + body.length < bytes.length ? MORE : 0);
      frame.set(body, 1);
      this.enqueue(frame.buffer);
    }
  }

  /** All guests borrow slices of the same bundle. Keep it out of the editor
   * queue, including when a slow guest is still receiving the initial text. */
  sendImages(bytes: Uint8Array) {
    if (this.closed) return;
    this.images = bytes;
    queueMicrotask(this.drain);
  }

  private enqueue(frame: string | ArrayBuffer) {
    if (this.closed) return;
    this.queued += size(frame);
    if (this.queued > 2 * MAX_UPDATE) {
      this.onError(new Error('The connection is too slow. Reconnect to send outstanding edits.'));
      return;
    }
    this.queue.push(frame);
    this.drain(false);
  }

  private drain = (includeImages = true) => {
    try {
      while (this.queue.length && this.rtc.bufferedAmount <= HIGH_WATER) {
        const frame = this.queue.shift()!;
        this.queued -= size(frame);
        if (typeof frame === 'string') this.rtc.send(frame);
        else this.rtc.send(frame);
      }
      if (!this.queue.length) {
        for (const [id, frame] of this.pendingPresence) {
          if (this.rtc.bufferedAmount > HIGH_WATER) break;
          this.pendingPresence.delete(id);
          this.rtc.send(frame);
        }
      }
      // Never interrupt a multipart update, or an author + update pair.
      while (includeImages && this.images?.length && this.rtc.bufferedAmount <= HIGH_WATER) {
        const part = this.images.subarray(0, CHUNK - 1);
        const frame = new Uint8Array(1 + part.length);
        frame[0] = IMAGE;
        frame.set(part, 1);
        this.images = part.length === this.images.length ? undefined : this.images.subarray(part.length);
        this.rtc.send(frame.buffer);
      }
    } catch {
      this.onClose();
    }
  };

  close() {
    this.closed = true;
    this.rtc.onmessage = this.rtc.onbufferedamountlow = null;
    this.rtc.removeEventListener('close', this.onClose);
    this.rtc.removeEventListener('error', this.onClose);
    this.rtc.close();
    this.queue = [];
    this.pendingPresence.clear();
    this.parts = [];
    this.images = undefined;
  }
}

function size(frame: string | ArrayBuffer) {
  return typeof frame === 'string' ? frame.length * 2 : frame.byteLength;
}
