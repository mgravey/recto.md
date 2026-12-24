import * as Y from 'yjs';
import { Awareness, removeAwarenessStates } from 'y-protocols/awareness';
import { DraftChannel, UPDATE, VECTOR } from './draft-channel.js';
import { deleteDraft, saveDraft, type DraftRecord } from './journal.js';

interface Options {
  alias: string;
  host?: { source: string; workspaceId: string; path: string } | undefined;
  recovered?: DraftRecord | undefined;
}

export interface DraftSnapshot {
  id: string | undefined;
  key: string | undefined;
  extension: 'md' | 'qmd';
  source: string;
  ready: boolean;
  connected: boolean;
  synced: boolean;
  paused: boolean;
  finished: boolean;
  saved: boolean;
  stored: boolean;
  storageError: string | undefined;
  error: string | undefined;
  peer: string | undefined;
}

const REMOTE = Symbol('remote');
// A synthetic awareness ID avoids trusting a client-supplied identity. Yjs IDs are unsigned.
const PEER = -1;
export const MAX_SOURCE = 2 * 1024 * 1024;
const INVALID = 'Incompatible shared draft. Reconnect using the same version of Recto.';
const WRONG_DRAFT = 'These drafts do not match. Recover the same draft on both devices or download your copy.';

export function validateSource(source: string) {
  if (source.length > MAX_SOURCE) throw new Error('Write together supports documents up to 2 million characters.');
  if (/\r(?!\n)/.test(source) || (source.includes('\r') && /(?<!\r)\n/.test(source))) {
    throw new Error('Write together requires consistent LF or CRLF line endings.');
  }
}

export function writerName(input: string): string {
  return (
    Array.from(input.replace(/[\p{Cc}\p{Cf}]/gu, '').trim())
      .slice(0, 40)
      .join('') || 'Writer'
  );
}

function identity(alias: string, host: boolean) {
  const color = host ? '#00766c' : '#b45221';
  return { name: writerName(alias), color, colorLight: color + '33' };
}

async function digest(source: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(source));
  return btoa(String.fromCharCode(...new Uint8Array(bytes)));
}

function validDigest(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9+/]{43}=$/.test(value);
}

function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function position(value: unknown) {
  if (!value || typeof value !== 'object' || !('tname' in value) || value.tname !== 'source' || !('item' in value))
    return;
  const item = value.item;
  if (item === null) return new Y.RelativePosition(null, 'source', null);
  if (
    !item ||
    typeof item !== 'object' ||
    !('client' in item) ||
    !('clock' in item) ||
    !count(item.client) ||
    !count(item.clock)
  )
    return;
  return new Y.RelativePosition(null, 'source', Y.createID(item.client, item.clock));
}

function applySource(doc: Y.Doc, data: Uint8Array) {
  // CodeMirror only inserts plain text. Reject attributes, embeds, nested objects and other shared types.
  for (const struct of Y.decodeUpdate(data).structs) {
    if (
      struct instanceof Y.Item &&
      ((struct.parent !== null && String(struct.parent) !== 'source') ||
        struct.parentSub !== null ||
        !(
          struct.content instanceof Y.ContentDeleted ||
          (struct.content instanceof Y.ContentString && !struct.content.str.includes('\r'))
        ))
    )
      throw new Error(INVALID);
  }
  Y.applyUpdate(doc, data, REMOTE);
}

interface Ack {
  sent: number;
  received: number;
  hash: string;
  pause: number;
}

/** One draft can survive multiple verified RTC channels. Every new connection
 * starts with a two-way state-vector exchange. Counters are per channel. */
export class SharedDraft {
  readonly doc = new Y.Doc();
  readonly text = this.doc.getText('source');
  readonly awareness: Awareness;
  private readonly subscribers = new Set<() => void>();
  private readonly host: DraftRecord['host'];
  private snapshot: DraftSnapshot;
  private channel: DraftChannel | undefined;
  private crlf: boolean;
  private seed = '';
  private savedDigest = '';
  private savedSource = '';
  private readonly prepared: Promise<void>;
  private disposed = false;
  private resumed: boolean;

  // A state vector alone does not capture deletions. Acknowledge every packet
  // after applying it, including a no-op, and compare the resulting text too.
  private sent = 0;
  private received = 0;
  private pauseSequence = 0;
  private remoteAck: Ack | undefined;
  private currentDigest = '';
  private validation = 0;
  private localVersion = 0;
  private storedVersion = 0;
  private journalVersion = 0;
  private writing: Promise<void> | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor({ host, alias, recovered }: Options) {
    this.host = host && { workspaceId: host.workspaceId, path: host.path };
    this.resumed = Boolean(recovered);
    const id = recovered?.id ?? (host ? crypto.randomUUID() : undefined);
    const key = id ? (host ? 'host:' : 'guest:') + id : undefined;
    const source = recovered?.source ?? host?.source ?? '';
    validateSource(source);
    this.crlf = recovered?.crlf ?? source.includes('\r\n');
    this.savedSource = recovered?.savedSource ?? host?.source ?? '';
    if (recovered) {
      if (
        !id ||
        key !== recovered.key ||
        !validDigest(recovered.seed) ||
        !validDigest(recovered.savedDigest) ||
        Boolean(host) !== Boolean(recovered.host) ||
        (host &&
          (host.path !== recovered.host?.path ||
            host.workspaceId !== recovered.host.workspaceId ||
            host.source !== recovered.savedSource))
      ) {
        this.doc.destroy();
        throw new Error(WRONG_DRAFT);
      }
      applySource(this.doc, recovered.state);
      if (this.source() !== recovered.source) {
        this.doc.destroy();
        throw new Error('This recovery copy is damaged. Download the text to keep a copy.');
      }
      this.journalVersion = recovered.version;
      this.seed = recovered.seed;
      this.savedDigest = recovered.savedDigest;
    } else if (host) {
      this.text.insert(0, source.replaceAll('\r\n', '\n'));
    }
    this.snapshot = {
      id,
      key,
      source,
      extension: recovered?.extension ?? (host?.path.toLowerCase().endsWith('.qmd') ? 'qmd' : 'md'),
      ready: Boolean(id),
      connected: false,
      synced: false,
      paused: false,
      finished: false,
      saved: Boolean(host && host.source === source),
      stored: Boolean(recovered),
      storageError: undefined,
      error: undefined,
      peer: undefined,
    };
    this.prepared =
      host && !recovered
        ? digest(source).then((hash) => {
            this.seed = this.savedDigest = hash;
          })
        : Promise.resolve();
    this.awareness = new Awareness(this.doc);
    this.awareness.setLocalStateField('user', identity(alias, Boolean(host)));
    this.awareness.on('update', this.presence);
    this.doc.on('update', this.changed);
    globalThis.addEventListener?.('pagehide', this.onHide);
  }

  getSnapshot = (): DraftSnapshot => this.snapshot;
  subscribe = (callback: () => void) => {
    this.subscribers.add(callback);
    return () => {
      this.subscribers.delete(callback);
    };
  };

  private patch(change: Partial<DraftSnapshot>) {
    if (this.disposed) return;
    this.snapshot = { ...this.snapshot, ...change };
    for (const subscriber of this.subscribers) subscriber();
  }

  source() {
    const source = this.text.toString();
    return this.crlf ? source.replaceAll('\n', '\r\n') : source;
  }

  get usesCRLF() {
    return this.crlf;
  }

  connect(rtc: RTCDataChannel) {
    if (this.disposed || this.snapshot.finished || rtc.readyState !== 'open') {
      rtc.close();
      return;
    }
    this.disconnect();
    this.sent = this.received = this.pauseSequence = 0;
    this.remoteAck = undefined;
    this.currentDigest = '';
    // A guest can send its hello while the host's initial digest is still
    // being computed. Never send a vector ahead of our own hello.
    let introduced = false;
    let earlyHello: Record<string, unknown> | undefined;
    const channel = new DraftChannel(
      rtc,
      (m) => {
        if (introduced) this.control(m);
        else if (!earlyHello && m.type === 'hello') earlyHello = m;
        else throw new Error(INVALID);
      },
      (kind, data) => this.binary(kind, data),
      () => this.disconnect(),
      (e) => this.fail(e),
    );
    this.channel = channel;
    this.patch({ connected: true, error: undefined });
    void this.prepared
      .then(() => {
        if (this.channel !== channel) return;
        channel.send({
          type: 'hello',
          version: 1,
          host: Boolean(this.host),
          name: this.awareness.getLocalState()?.user.name,
          id: this.snapshot.id,
          seed: this.seed,
          crlf: this.crlf,
          extension: this.snapshot.extension,
          savedDigest: this.savedDigest,
          resumed: this.resumed,
        });
        introduced = true;
        if (earlyHello && this.channel === channel) this.hello(earlyHello);
      })
      .catch((e) => {
        if (this.channel === channel) this.fail(e);
      });
  }

  private hello(m: Record<string, unknown>) {
    if (this.snapshot.peer || m.host !== !this.host || m.version !== 1 || typeof m.name !== 'string')
      throw new Error(INVALID);
    if (m.id !== undefined) {
      if (
        typeof m.id !== 'string' ||
        !/^[0-9a-f-]{36}$/.test(m.id) ||
        !validDigest(m.seed) ||
        !validDigest(m.savedDigest) ||
        typeof m.crlf !== 'boolean' ||
        (m.extension !== 'md' && m.extension !== 'qmd')
      )
        throw new Error(INVALID);
      if (this.snapshot.id) {
        if (
          m.id !== this.snapshot.id ||
          m.seed !== this.seed ||
          m.crlf !== this.crlf ||
          m.extension !== this.snapshot.extension
        )
          throw new Error(WRONG_DRAFT);
      } else {
        if (this.host || m.resumed) throw new Error(WRONG_DRAFT);
        this.seed = m.seed;
        this.crlf = m.crlf;
        this.patch({ id: m.id, key: 'guest:' + m.id, extension: m.extension });
      }
      if (!this.host) this.savedDigest = m.savedDigest;
    } else if (!this.host || this.resumed) throw new Error(WRONG_DRAFT);
    this.patch({ peer: writerName(m.name) });
    this.channel?.sendBinary(VECTOR, Y.encodeStateVector(this.doc));
  }

  private binary(kind: number, data: Uint8Array) {
    if (!this.snapshot.peer) throw new Error(INVALID);
    if (kind === VECTOR) {
      if (this.sent) throw new Error(INVALID);
      this.sent++;
      this.channel?.sendBinary(UPDATE, Y.encodeStateAsUpdate(this.doc, data));
      // The host may have saved after sending its hello, before this vector arrived.
      if (this.host) this.channel?.send({ type: 'saved', hash: this.savedDigest });
      this.presence(undefined, 'local');
      return;
    }
    if (!this.sent) throw new Error(INVALID);
    applySource(this.doc, data);
    this.received++;
    if (this.received === 1) {
      this.resumed = true;
      this.patch({ ready: true, source: this.source() });
      this.markDirty();
    }
    this.checkpoint();
  }

  private control(m: Record<string, unknown>) {
    if (m.type === 'hello') {
      this.hello(m);
      return;
    }
    if (m.type === 'finish') {
      this.patch({ finished: true });
      this.disconnect();
      return;
    }
    if (!this.received) throw new Error(INVALID);
    if (m.type === 'ack' && count(m.sent) && count(m.received) && count(m.pause) && validDigest(m.hash)) {
      this.remoteAck = { sent: m.sent, received: m.received, pause: m.pause, hash: m.hash };
      this.checkSync();
    } else if (m.type === 'cursor') {
      this.receivePresence(position(m.anchor), position(m.head));
    } else if (
      !this.host &&
      m.type === 'pause' &&
      m.sequence === this.pauseSequence + 1 &&
      typeof m.value === 'boolean'
    ) {
      this.pauseSequence++;
      this.patch({ paused: m.value, synced: false });
      this.checkpoint();
    } else if (!this.host && m.type === 'saved' && validDigest(m.hash)) {
      this.savedDigest = m.hash;
      // A finish frame can immediately follow the receipt. Use the already
      // acknowledged digest synchronously or compare independently of the link.
      if (this.currentDigest) this.recordReceipt(this.currentDigest);
      else {
        const { source } = this.snapshot;
        this.patch({ saved: false });
        this.markDirty();
        void digest(source)
          .then((hash) => {
            if (!this.disposed && this.snapshot.source === source && this.savedDigest === m.hash)
              this.recordReceipt(hash);
          })
          .catch((e) => this.fail(e));
      }
    } else {
      throw new Error(INVALID);
    }
  }

  private recordReceipt(hash: string) {
    const saved = hash === this.savedDigest;
    if (saved) this.savedSource = this.snapshot.source;
    this.patch({ saved });
    this.markDirty();
  }

  private changed = (update: Uint8Array, origin: unknown) => {
    const source = this.source();
    this.patch({ source, saved: Boolean(this.host && source === this.savedSource), synced: false });
    this.markDirty();
    if (source.length > MAX_SOURCE) {
      this.fail(new Error('Draft too large to synchronize. Download the source before leaving.'));
      return;
    }
    if (origin !== REMOTE && this.sent && this.channel) {
      this.sent++;
      this.channel.sendBinary(UPDATE, update);
      this.checkpoint();
    }
  };

  private checkpoint() {
    const version = ++this.validation;
    this.currentDigest = '';
    const { source } = this.snapshot;
    this.patch({ synced: false });
    if (!this.received || !this.channel) return;
    void digest(source)
      .then((hash) => {
        if (version !== this.validation || !this.channel) return;
        this.currentDigest = hash;
        if (!this.host && hash === this.savedDigest && source !== this.savedSource) {
          this.savedSource = source;
          this.markDirty();
        }
        this.patch({ saved: hash === this.savedDigest });
        this.channel.send({ type: 'ack', sent: this.sent, received: this.received, pause: this.pauseSequence, hash });
        this.checkSync();
      })
      .catch((e) => this.fail(e));
  }

  private checkSync() {
    const ack = this.remoteAck;
    if (
      ack &&
      ack.received === this.sent &&
      ack.sent === this.received &&
      ack.pause === this.pauseSequence &&
      ack.hash === this.currentDigest &&
      this.channel
    )
      this.patch({ synced: true });
  }

  async saved(source: string) {
    if (!this.host || this.disposed) return;
    await this.prepared;
    const hash = await digest(source);
    this.savedDigest = hash;
    this.savedSource = source;
    this.patch({ saved: source === this.snapshot.source });
    this.markDirty();
    if (this.sent) this.channel?.send({ type: 'saved', hash });
    await this.flush();
  }

  pause(value: boolean) {
    if (!this.host || !this.channel || !this.received || this.snapshot.paused === value) return;
    this.pauseSequence++;
    this.patch({ paused: value, synced: false });
    this.channel.send({ type: 'pause', value, sequence: this.pauseSequence });
    this.checkpoint();
  }

  private presence = (_event: unknown, origin: unknown) => {
    if (origin !== 'local' || !this.sent) return;
    const cursor = this.awareness.getLocalState()?.cursor;
    this.channel?.send({ type: 'cursor', anchor: cursor?.anchor, head: cursor?.head }, true);
  };

  private receivePresence(anchor: Y.RelativePosition | undefined, head: Y.RelativePosition | undefined) {
    if (!this.snapshot.peer) return;
    const added = !this.awareness.states.has(PEER);
    this.awareness.states.set(PEER, {
      user: identity(this.snapshot.peer, !this.host),
      cursor: anchor && head ? { anchor, head } : null,
    });
    this.awareness.meta.set(PEER, { clock: 0, lastUpdated: Date.now() });
    this.awareness.emit('change', [{ added: added ? [PEER] : [], updated: added ? [] : [PEER], removed: [] }, REMOTE]);
  }

  private fail(error: unknown) {
    this.disconnect();
    this.patch({ error: error instanceof Error ? error.message : INVALID });
  }

  disconnect() {
    const channel = this.channel;
    if (!channel) return;
    this.channel = undefined;
    this.validation++;
    channel.close();
    removeAwarenessStates(this.awareness, [PEER], REMOTE);
    this.patch({ connected: false, peer: undefined, synced: false, paused: false });
  }

  end() {
    this.channel?.send({ type: 'finish' });
    this.patch({ finished: true });
    this.disconnect();
  }

  private onHide = () => {
    void this.flush();
  };

  private markDirty() {
    if (!this.snapshot.ready || this.disposed) return;
    this.localVersion++;
    this.patch({ stored: false });
    this.timer ??= setTimeout(this.onHide, 150);
  }

  async flush(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.disposed || !this.snapshot.ready || this.localVersion === this.storedVersion) return;
    if (this.writing) {
      await this.writing;
      if (this.snapshot.storageError) return;
      return this.flush();
    }
    this.writing = this.persist()
      .catch(() =>
        this.patch({
          stored: false,
          storageError: 'Recovery could not be saved in this browser. Download your draft before leaving.',
        }),
      )
      .finally(() => {
        this.writing = undefined;
      });
    await this.writing;
  }

  /** Automatic exit cleanup cannot remove unsent changes or another tab's newer draft. */
  async clearSavedCopy(): Promise<void> {
    const { finished, key, saved, stored } = this.snapshot;
    if (!finished || !key || !saved || !stored || this.disposed) return;
    await deleteDraft(key, this.journalVersion);
    this.patch({ stored: false });
  }

  private async persist() {
    await this.prepared;
    const { id, key, extension, source } = this.snapshot;
    if (!id || !key || this.disposed) return;
    const version = this.localVersion;
    await saveDraft({
      id,
      key,
      source,
      extension,
      crlf: this.crlf,
      seed: this.seed,
      savedDigest: this.savedDigest,
      savedSource: this.savedSource,
      ...(this.host ? { host: this.host } : {}),
      version: this.journalVersion + 1,
      state: Y.encodeStateAsUpdate(this.doc),
      updatedAt: Date.now(),
    });
    this.journalVersion++;
    this.storedVersion = version;
    this.patch({ stored: version === this.localVersion, storageError: undefined });
  }

  dispose() {
    this.disconnect();
    this.disposed = true;
    clearTimeout(this.timer);
    globalThis.removeEventListener?.('pagehide', this.onHide);
    this.doc.destroy();
    this.subscribers.clear();
  }
}
