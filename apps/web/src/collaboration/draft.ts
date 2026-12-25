import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import type { SourceRange } from '@recto/core';
import { DraftComments, commentBody, type DraftComment } from './draft-comments.js';
import { citationMetadata, guestCitation, type CitationMetadata } from './draft-citations.js';
import type { CitationRecord } from '@recto/citations';
import { DraftImages, type ImageOffer } from './draft-images.js';
import { DraftChannel, IMAGE, UPDATE, VECTOR } from './draft-channel.js';
import { DraftChanges, type ChangeAuthor } from './draft-changes.js';
import { deleteDraft, saveDraft, type DraftRecord } from './journal.js';
import {
  cursor,
  distinctWriter,
  readRoster,
  remoteId,
  updatePresence,
  updateRoster,
  user,
  validSlot,
  writer,
  type Writer,
} from './draft-presence.js';

export { MAX_COMMENT_LENGTH, type DraftComment } from './draft-comments.js';
export { writerName, MAX_WRITERS, type Writer } from './draft-presence.js';

interface Options {
  /** Disposable local demos must never enter the recovery journal. */
  memoryOnly?: boolean;
  onDeparture?: (slot: number, error?: string, name?: string) => void;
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
  sourceSaved: boolean;
  citations: readonly CitationRecord[];
  comments: readonly DraftComment[];
  pendingComments: number;
  canComment: boolean;
  stored: boolean;
  storageError: string | undefined;
  error: string | undefined;
  peer: string | undefined;
  writers: Writer[];
  self: number;
}

export const MAX_SOURCE = 2 * 1024 * 1024;
const INVALID = 'Incompatible shared draft. Reconnect using the same version of Recto.';
const WRONG_DRAFT = 'These drafts do not match. Recover the same draft on both devices or download your copy.';

export function validateSource(source: string) {
  if (source.length > MAX_SOURCE) throw new Error('Write together supports documents up to 2 million characters.');
  if (/\r(?!\n)/.test(source) || (source.includes('\r') && /(?<!\r)\n/.test(source))) {
    throw new Error('Write together requires consistent LF or CRLF line endings.');
  }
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

function applySource(doc: Y.Doc, data: Uint8Array, origin?: DraftChannel) {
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
  Y.applyUpdate(doc, data, origin);
}

interface Ack {
  sent: number;
  received: number;
  hash: string;
  pause: number;
}

interface Link {
  slot: number;
  channel: DraftChannel;
  writer?: Writer;
  attribution?: boolean;
  images?: boolean;
  extendedImages?: boolean;
  onImageOffer: ((offer: ImageOffer) => void) | undefined;
  imageBundle?: string;
  citations?: boolean;
  comments?: boolean;
  commentsSeen?: number;
  replay?: DraftComments;
  posting?: { resolve(): void; reject(reason: Error): void };
  nextAuthor?: ChangeAuthor;
  sent: number;
  received: number;
  pauseSequence: number;
  remoteAck?: Ack;
}

/** One host document, one verified link per guest. Every link starts with
 * its own state-vector exchange, including on reconnect. */
export class SharedDraft {
  readonly doc = new Y.Doc();
  readonly recoveredHost: boolean;
  readonly text = this.doc.getText('source');
  readonly awareness: Awareness;
  readonly changes: DraftChanges;
  readonly images = new DraftImages();
  // One immutable bundle per live host. This id is never journaled. A new
  // session (even recovery of the same draft) always gets a different one.
  private imageBundle: string | undefined;
  private readonly cited = new Map<string, CitationMetadata>();
  private discussion: DraftComments;
  private readonly subscribers = new Set<() => void>();
  private readonly host: DraftRecord['host'];
  private snapshot: DraftSnapshot;
  private readonly links = new Map<number, Link>();
  private readonly onDeparture: Options['onDeparture'];
  private self: Writer;
  private crlf: boolean;
  private seed = '';
  private savedDigest = '';
  private savedSource = '';
  private readonly prepared: Promise<void>;
  private readonly memoryOnly: boolean;
  private disposed = false;

  private currentDigest = '';
  private validation = 0;
  private checkpointTimer: ReturnType<typeof setTimeout> | undefined;
  private localVersion = 0;
  private storedVersion = 0;
  private journalVersion = 0;
  private writing: Promise<void> | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor({ host, alias, recovered, onDeparture, memoryOnly = false }: Options) {
    this.memoryOnly = memoryOnly;
    this.host = host && { workspaceId: host.workspaceId, path: host.path };
    if (host) this.imageBundle = crypto.randomUUID();
    this.recoveredHost = Boolean(host && recovered);
    this.self = writer(host ? 0 : 1, alias);
    this.onDeparture = onDeparture;
    const id = recovered?.id ?? (host ? crypto.randomUUID() : undefined);
    // Each new guest tab owns a journal, even when several share one browser profile.
    // Keep supporting legacy guest:<draft> keys when recovering existing records.
    const key = host ? 'host:' + id : recovered?.key;
    const guestKey = 'guest:' + id;
    const validGuestKey =
      key === guestKey || (key?.startsWith(guestKey + ':') && /^[0-9a-f-]{36}$/.test(key.slice(guestKey.length + 1)));
    const source = recovered?.source ?? host?.source ?? '';
    validateSource(source);
    this.crlf = recovered?.crlf ?? source.includes('\r\n');
    this.savedSource = recovered?.savedSource ?? host?.source ?? '';
    if (recovered) {
      if (
        !id ||
        (host ? key !== recovered.key : !validGuestKey) ||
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
    this.discussion = new DraftComments(this.text, recovered?.comments);
    const sourceSaved = Boolean(host && host.source === source);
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
      sourceSaved,
      saved: sourceSaved && !this.discussion.pending,
      citations: [],
      comments: this.discussion.threads,
      pendingComments: this.discussion.pending,
      canComment: Boolean(host && !this.discussion.full),
      stored: Boolean(recovered),
      storageError: undefined,
      error: undefined,
      peer: undefined,
      self: this.self.id,
      writers: [this.self],
    };
    this.prepared =
      host && !recovered
        ? digest(source).then((hash) => {
            this.seed = this.savedDigest = hash;
          })
        : Promise.resolve();
    this.changes = new DraftChanges(this.text, (origin) => this.changeAuthor(origin));
    this.awareness = new Awareness(this.doc);
    this.awareness.setLocalStateField('user', user(this.self));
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
    const next = { ...this.snapshot, ...change };
    const hostLink = this.links.get(0);
    const canPost = this.host || (hostLink?.comments && hostLink.received && !hostLink.replay && !hostLink.posting);
    next.canComment = Boolean(canPost && !next.paused && !next.finished && !this.discussion.full);
    next.comments = this.discussion.threads;
    next.pendingComments = this.discussion.pending;
    next.saved = next.sourceSaved && !next.pendingComments && !hostLink?.posting;
    this.snapshot = next;
    for (const subscriber of this.subscribers) subscriber();
  }

  source() {
    const source = this.text.toString();
    return this.crlf ? source.replaceAll('\n', '\r\n') : source;
  }

  get usesCRLF() {
    return this.crlf;
  }

  commentRange(threadId: string): SourceRange | undefined {
    return this.discussion.range(threadId);
  }

  async addComment(range: SourceRange, body: string): Promise<void> {
    return this.submit(this.discussion.anchor(range), body);
  }

  async reply(threadId: string, body: string): Promise<void> {
    if (!this.discussion.threads.some((thread) => thread.id === threadId))
      throw new Error('That thread is not in this draft.');
    return this.submit(threadId, body);
  }

  private submit(target: unknown, body: string) {
    if (!this.snapshot.canComment || this.disposed) throw new Error('Comments are unavailable right now.');
    const text = commentBody(body);
    if (this.host) {
      this.publishComment(this.self, text, target);
      return;
    }
    // Keep the composer intact until the host has accepted and echoed the message.
    const link = this.links.get(0)!;
    return new Promise<void>((resolve, reject) => {
      link.posting = { resolve, reject };
      this.patch({ synced: false });
      link.channel.send({ type: 'post', target, body: text });
    });
  }

  private broadcastComment(message: object) {
    for (const link of this.links.values()) if (link.comments && link.sent) link.channel.send(message);
  }

  private publishComment(author: Writer, body: unknown, target: unknown) {
    const entry = this.discussion.post(author.name, body, target);
    this.broadcastComment({ type: 'comment', entry });
    this.markDirty();
    this.checkSync();
  }

  private commentControl(link: Link, m: Record<string, unknown>) {
    if (this.host) {
      if (m.type === 'commentsSeen' && count(m.total)) {
        if (m.total > this.discussion.entries.length || m.total < (link.commentsSeen ?? 0)) throw new Error(INVALID);
        link.commentsSeen = m.total;
        this.checkSync();
        return true;
      }
      if (m.type !== 'post') return false;
      // Requests preceding a guest's ordered pause acknowledgement were in
      // flight when the host opened the final review. Include them too.
      if (!this.discussion.full && (!this.snapshot.paused || link.remoteAck?.pause !== link.pauseSequence)) {
        try {
          this.publishComment(link.writer!, m.body, m.target);
          link.channel.send({ type: 'postResult', accepted: true });
          return true;
        } catch {
          // A concurrent deletion may have detached the submitted passage.
        }
      }
      link.channel.send({ type: 'postResult', accepted: false });
    } else if (m.type === 'comment' || m.type === 'commentsReady') {
      if (m.type === 'comment') {
        (link.replay ?? this.discussion).append(m.entry);
        if (link.replay) return true;
      } else {
        // Swap the complete history atomically on reconnect. A partial replay
        // cannot truncate a guest's existing browser copy.
        if (!link.replay) throw new Error(INVALID);
        this.discussion = link.replay;
        delete link.replay;
      }
      link.channel.send({ type: 'commentsSeen', total: this.discussion.entries.length });
      this.markDirty();
    } else if (m.type === 'postResult' && link.posting && typeof m.accepted === 'boolean') {
      if (m.accepted) link.posting.resolve();
      else link.posting.reject(new Error('Comment not accepted. Check the selection and session status.'));
      delete link.posting;
      this.patch({});
      this.checkSync();
    } else if (m.type === 'commentsSaved' && !link.replay) {
      this.discussion.markSaved(m.ids);
      this.markDirty();
    } else return false;
    return true;
  }

  async commentsSaved(ids: readonly string[]) {
    if (!this.host || this.disposed || !ids.length) return;
    const changed = this.discussion.markSaved(ids);
    if (!changed.length) return;
    for (let i = 0; i < changed.length; i += 100)
      this.broadcastComment({ type: 'commentsSaved', ids: changed.slice(i, i + 100) });
    this.markDirty();
    await this.flush();
  }

  private changeAuthor(origin: unknown): ChangeAuthor | undefined {
    if (!(origin instanceof DraftChannel)) return;
    for (const link of this.links.values()) {
      if (link.channel !== origin) continue;
      // The first update seeds a new guest. A later vector exchange can merge
      // multiple offline authors and must not be attributed to the sender.
      if (!this.snapshot.ready) return;
      if (!link.received) return 'unknown';
      return this.host ? link.writer : (link.nextAuthor ?? 'unknown');
    }
    return 'unknown';
  }

  connect(rtc: RTCDataChannel, slot = this.host ? 1 : 0, onImageOffer?: (offer: ImageOffer) => void) {
    if (
      this.disposed ||
      this.snapshot.finished ||
      rtc.readyState !== 'open' ||
      !validSlot(slot) ||
      (this.host ? slot === 0 : slot !== 0)
    ) {
      rtc.close();
      return;
    }
    this.disconnect(slot);
    // A guest can send its hello while the host's initial digest is still
    // being computed. Never send a vector ahead of our own hello.
    let introduced = false;
    let earlyHello: Record<string, unknown> | undefined;
    const link: Link = {
      slot,
      onImageOffer,
      sent: 0,
      received: 0,
      pauseSequence: 0,
      channel: new DraftChannel(
        rtc,
        (m) => {
          if (introduced) this.control(link, m);
          else if (!earlyHello && m.type === 'hello') earlyHello = m;
          else throw new Error(INVALID);
        },
        (kind, data) => this.binary(link, kind, data),
        () => this.disconnect(slot),
        (e) => this.reject(link, e),
      ),
    };
    this.links.set(slot, link);
    this.patch({ connected: true, synced: false, error: undefined });
    void this.prepared
      .then(() => {
        if (this.links.get(slot) !== link) return;
        link.channel.send({
          type: 'hello',
          version: 2,
          attribution: 1,
          comments: 1,
          images: 1,
          extendedImages: 1,
          citations: 1,
          imageBundle: this.imageBundle,
          host: Boolean(this.host),
          slot: this.host ? slot : undefined,
          name: this.self.name,
          id: this.snapshot.id,
          seed: this.seed,
          crlf: this.crlf,
          extension: this.snapshot.extension,
          savedDigest: this.savedDigest,
        });
        introduced = true;
        if (earlyHello && this.links.get(slot) === link) this.hello(link, earlyHello);
      })
      .catch((e) => this.reject(link, e));
  }

  private hello(link: Link, m: Record<string, unknown>) {
    if (link.writer || m.host !== !this.host || m.version !== 2 || typeof m.name !== 'string') throw new Error(INVALID);
    link.attribution = m.attribution === 1;
    link.images = m.images === 1;
    link.extendedImages = m.extendedImages === 1;
    link.citations = m.citations === 1;
    if (this.host) {
      // Old clients and interrupted transfers have no receipt and get the
      // whole bundle. A receipt can only suppress this guest's own transfer.
      if (m.imageBundle === this.imageBundle) link.images = false;
    } else if (typeof m.imageBundle === 'string' && /^[a-f0-9-]{36}$/.test(m.imageBundle)) {
      link.imageBundle = m.imageBundle;
    }
    link.comments = m.comments === 1;
    if (!this.host && link.comments) link.replay = new DraftComments(this.text);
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
        if (this.host) throw new Error(WRONG_DRAFT);
        this.seed = m.seed;
        this.crlf = m.crlf;
        this.patch({ id: m.id, key: 'guest:' + m.id + ':' + crypto.randomUUID(), extension: m.extension });
      }
      if (!this.host) this.savedDigest = m.savedDigest;
    } else if (!this.host) throw new Error(WRONG_DRAFT);
    if (this.host) {
      const taken = [this.self];
      for (const other of this.links.values()) if (other.writer) taken.push(other.writer);
      link.writer = distinctWriter(link.slot, m.name, taken);
    } else {
      if (!validSlot(m.slot) || m.slot === 0) throw new Error(INVALID);
      this.self = writer(m.slot, this.self.name);
      this.awareness.setLocalStateField('user', user(this.self));
      link.writer = writer(0, m.name);
      this.setWriters([link.writer, this.self]);
    }
    link.channel.sendBinary(VECTOR, Y.encodeStateVector(this.doc));
  }

  private binary(link: Link, kind: number, data: Uint8Array) {
    if (!link.writer) throw new Error(INVALID);
    if (kind === VECTOR) {
      if (link.sent) throw new Error(INVALID);
      link.sent++;
      link.channel.sendBinary(UPDATE, Y.encodeStateAsUpdate(this.doc, data));
      if (this.host) {
        // Keep the roster ordered after each link's initial update. Never drop
        // it, even when a large draft has filled the transient cursor queue.
        this.publishRoster();
        link.channel.send({ type: 'saved', hash: this.savedDigest });
        if (this.snapshot.paused) this.sendPause(link, true);
        if (link.comments) {
          for (const entry of this.discussion.entries) link.channel.send({ type: 'comment', entry });
          link.channel.send({ type: 'commentsReady' });
        }
        if (link.citations) {
          for (const record of this.cited.values()) link.channel.send({ type: 'citation', record });
        }
        if (link.images) this.images.send(link.channel, link.extendedImages, link.onImageOffer);
        for (const member of this.snapshot.writers) {
          if (member.id === link.slot) continue;
          const state =
            member.id === 0 ? this.awareness.getLocalState() : this.awareness.states.get(remoteId(member.id));
          link.channel.send(cursor(member.id, state));
        }
      } else {
        link.channel.send(cursor(this.self.id, this.awareness.getLocalState()));
      }
      return;
    }
    if (!link.sent) throw new Error(INVALID);
    if (kind === IMAGE) {
      if (this.host || !link.images || !link.received || link.nextAuthor) throw new Error(INVALID);
      if (this.images.receive(link.channel, data)) this.imageBundle = link.imageBundle;
      return;
    }
    // Two individually valid offline edits can exceed the cap when merged.
    // Only stage updates large enough to overflow, counting CRLF expansion.
    if (this.snapshot.source.length + data.length * (this.crlf ? 2 : 1) > MAX_SOURCE) {
      const staged = new Y.Doc();
      try {
        const text = staged.getText('source');
        Y.applyUpdate(staged, Y.encodeStateAsUpdate(this.doc));
        applySource(staged, data);
        const source = text.toString();
        validateSource(this.crlf ? source.replaceAll('\n', '\r\n') : source);
      } finally {
        staged.destroy();
      }
    }
    if (!this.host && link.attribution && link.received && !link.nextAuthor) throw new Error(INVALID);
    applySource(this.doc, data, link.channel);
    delete link.nextAuthor;
    link.received++;
    if (link.received === 1) {
      this.patch({ ready: true, source: this.source() });
      this.markDirty();
    }
    // Even a duplicate update with no Yjs change event counts as received.
    this.checkpoint(link.received > 1);
  }

  shareCitations(records: readonly CitationRecord[]) {
    if (!this.host || this.disposed || this.snapshot.finished) return;
    for (const item of records) {
      if (this.cited.size >= 512) break;
      if (this.cited.has(item.key)) continue;
      const record = citationMetadata(item);
      if (!record) continue;
      this.cited.set(record.key, record);
      for (const link of this.links.values()) {
        if (link.sent && link.citations) link.channel.send({ type: 'citation', record });
      }
    }
  }

  private control(link: Link, m: Record<string, unknown>) {
    if (link.nextAuthor) throw new Error(INVALID);
    if (m.type === 'hello') {
      this.hello(link, m);
      return;
    }
    if (m.type === 'finish') {
      if (!this.host) this.patch({ finished: true });
      this.disconnect(link.slot);
      if (this.host) this.onDeparture?.(link.slot, undefined, link.writer?.name);
      return;
    }
    if (!link.received || !link.writer) throw new Error(INVALID);
    if (!this.host && link.citations && m.type === 'citation') {
      const record = citationMetadata(m.record);
      if (!record || this.cited.has(record.key) || this.cited.size >= 512) return;
      this.cited.set(record.key, record);
      this.patch({ citations: [...this.snapshot.citations, guestCitation(record)] });
      return;
    }
    if (link.comments && this.commentControl(link, m)) return;
    if (!this.host && link.attribution && m.type === 'author' && m.update === link.received + 1) {
      // Guests cannot submit an author. Only the host maps a live slot to a
      // name from the ordered roster, immediately before the matching update.
      const author = this.snapshot.writers.find((w) => w.id === m.id);
      if (m.id === null) link.nextAuthor = 'unknown';
      else if (author && author.id !== this.self.id) link.nextAuthor = author;
      else throw new Error(INVALID);
    } else if (m.type === 'ack' && count(m.sent) && count(m.received) && count(m.pause) && validDigest(m.hash)) {
      // The channel is ordered. Once paused, a guest cannot regress its
      // acknowledgement to submit another comment during the final review.
      if (this.host && (m.pause > link.pauseSequence || m.pause < (link.remoteAck?.pause ?? 0)))
        throw new Error(INVALID);
      link.remoteAck = { sent: m.sent, received: m.received, pause: m.pause, hash: m.hash };
      this.checkSync();
    } else if (m.type === 'cursor') {
      const member = this.host ? link.writer : this.snapshot.writers.find((w) => w.id === m.id);
      if (!member || member.id === this.self.id) throw new Error(INVALID);
      const state = updatePresence(this.awareness, member, m);
      if (this.host) {
        const message = cursor(member.id, state);
        for (const other of this.links.values()) {
          if (other !== link && other.sent) other.channel.sendPresence(member.id, message);
        }
      }
    } else if (!this.host && m.type === 'roster') {
      this.setWriters(readRoster(m.writers, this.self, link.writer));
    } else if (
      !this.host &&
      m.type === 'pause' &&
      m.sequence === link.pauseSequence + 1 &&
      typeof m.value === 'boolean'
    ) {
      link.pauseSequence++;
      this.patch({ paused: m.value, synced: false });
      this.checkpoint();
    } else if (!this.host && m.type === 'saved' && validDigest(m.hash)) {
      this.savedDigest = m.hash;
      // A finish frame can immediately follow the receipt. Use the already
      // acknowledged digest synchronously or compare independently of the link.
      if (this.currentDigest) this.recordReceipt(this.currentDigest);
      else {
        const { source } = this.snapshot;
        this.patch({ sourceSaved: false });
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
    this.patch({ sourceSaved: saved });
    this.markDirty();
  }

  private changed = (update: Uint8Array, origin: unknown) => {
    const source = this.source();
    this.patch({ source, sourceSaved: Boolean(this.host && source === this.savedSource), synced: false });
    this.markDirty();
    if (source.length > MAX_SOURCE) {
      this.fail(new Error('Draft too large to synchronize. Download the source before leaving.'));
      return;
    }
    // Forward only the changes applied by Yjs, never echo back to their sender.
    // Peers still in the handshake will get these changes via their vector.
    const author = this.changeAuthor(origin);
    for (const link of this.links.values()) {
      if (!link.sent || link.channel === origin) continue;
      link.sent++;
      if (this.host && link.attribution)
        link.channel.send({ type: 'author', update: link.sent, id: author === 'unknown' ? null : (author?.id ?? 0) });
      link.channel.sendBinary(UPDATE, update);
    }
    if (!(origin instanceof DraftChannel)) this.checkpoint(true);
  };

  private checkpoint(batch = false) {
    // Invalidate prior checks synchronously. Coalesce only the expensive
    // digest and acknowledgements, never delivery of edits. The first edit
    // starts a bounded window so continuous typing cannot postpone it forever.
    this.validation++;
    this.currentDigest = '';
    if (this.snapshot.synced) this.patch({ synced: false });
    if (!this.links.size) return;
    if (batch && !this.snapshot.paused) {
      this.checkpointTimer ??= setTimeout(() => this.checkpoint(), 150);
      return;
    }
    clearTimeout(this.checkpointTimer);
    this.checkpointTimer = undefined;
    const version = this.validation;
    const { source } = this.snapshot;
    void digest(source)
      .then((hash) => {
        if (version !== this.validation || !this.links.size) return;
        this.currentDigest = hash;
        if (!this.host && hash === this.savedDigest && source !== this.savedSource) {
          this.savedSource = source;
          this.markDirty();
        }
        this.patch({ sourceSaved: hash === this.savedDigest });
        for (const link of this.links.values()) {
          if (link.received)
            link.channel.send({
              type: 'ack',
              sent: link.sent,
              received: link.received,
              pause: link.pauseSequence,
              hash,
            });
        }
        this.checkSync();
      })
      .catch((e) => this.fail(e));
  }

  // State vectors alone cannot confirm deletions. Require the exact text,
  // both update counts, all posted comments and the current pause sequence on every live link.
  private checkSync() {
    const synced =
      this.links.size > 0 &&
      [...this.links.values()].every((link) => {
        const ack = link.remoteAck;
        return (
          !link.posting &&
          (!this.host || !link.comments || (link.commentsSeen ?? 0) === this.discussion.entries.length) &&
          link.received > 0 &&
          ack?.received === link.sent &&
          ack.sent === link.received &&
          ack.pause === link.pauseSequence &&
          ack.hash === this.currentDigest
        );
      });
    if (synced !== this.snapshot.synced) this.patch({ synced });
  }

  async saved(source: string) {
    if (!this.host || this.disposed) return;
    await this.prepared;
    const hash = await digest(source);
    this.savedDigest = hash;
    this.savedSource = source;
    this.patch({ sourceSaved: source === this.snapshot.source });
    this.markDirty();
    for (const link of this.links.values()) if (link.sent) link.channel.send({ type: 'saved', hash });
    await this.flush();
  }

  private sendPause(link: Link, value: boolean) {
    link.channel.send({ type: 'pause', value, sequence: ++link.pauseSequence });
  }

  pause(value: boolean) {
    if (!this.host || this.snapshot.paused === value) return;
    this.patch({ paused: value, synced: false });
    for (const link of this.links.values()) if (link.sent) this.sendPause(link, value);
    this.checkpoint();
  }

  private presence = (_event: unknown, origin: unknown) => {
    if (origin !== 'local') return;
    const message = cursor(this.self.id, this.awareness.getLocalState());
    for (const link of this.links.values()) if (link.sent) link.channel.sendPresence(this.self.id, message);
  };

  private setWriters(writers: Writer[]) {
    const local = writers.find((w) => w.id === this.self.id)!;
    if (this.self.name !== local.name) {
      this.self = local;
      this.awareness.setLocalStateField('user', user(local));
    }
    writers.sort((a, b) => a.id - b.id);
    updateRoster(this.awareness, local.id, writers);
    this.patch({ self: local.id, writers, peer: writers.find((w) => w.id !== local.id)?.name });
  }

  private publishRoster() {
    const writers = [this.self];
    for (const link of this.links.values()) if (link.writer && link.sent) writers.push(link.writer);
    this.setWriters(writers);
    for (const link of this.links.values()) {
      if (link.sent) link.channel.send({ type: 'roster', writers: this.snapshot.writers });
    }
  }

  private reject(link: Link, error: unknown) {
    if (this.links.get(link.slot) !== link) return;
    if (!this.host) return this.fail(error);
    this.disconnect(link.slot);
    this.onDeparture?.(link.slot, error instanceof Error ? error.message : INVALID, link.writer?.name);
  }

  private fail(error: unknown) {
    this.disconnect();
    this.patch({ error: error instanceof Error ? error.message : INVALID });
  }

  disconnect(slot?: number) {
    if (!this.links.size || (slot !== undefined && !this.links.has(slot))) return;
    for (const [id, link] of this.links) {
      if (slot !== undefined && id !== slot) continue;
      this.links.delete(id);
      for (const other of this.links.values()) other.channel.forgetPresence(id);
      this.images.disconnect(link.channel);
      link.posting?.reject(new Error('Connection lost. Check the discussion before posting again.'));
      link.channel.close();
    }
    if (!this.links.size) {
      clearTimeout(this.checkpointTimer);
      this.checkpointTimer = undefined;
      this.validation++;
      this.currentDigest = '';
    }
    if (this.host) this.publishRoster();
    else this.setWriters([this.self]);
    this.patch({ connected: this.links.size > 0, paused: Boolean(this.host && this.snapshot.paused) });
    this.checkSync();
  }

  remove(slot: number) {
    if (!this.host) return;
    this.links.get(slot)?.channel.send({ type: 'finish' });
    this.disconnect(slot);
  }

  end() {
    for (const link of this.links.values()) link.channel.send({ type: 'finish' });
    this.patch({ finished: true });
    this.disconnect();
  }

  private onHide = () => {
    void this.flush();
  };

  private markDirty() {
    if (this.memoryOnly || !this.snapshot.ready || this.disposed) return;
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
    // A restored host has no reliable roster from before the reload. Another
    // guest may still need this exact history to merge their offline edits.
    if (this.recoveredHost || !finished || !key || !saved || !stored || this.disposed) return;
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
      alias: this.self.name,
      source,
      extension,
      crlf: this.crlf,
      seed: this.seed,
      savedDigest: this.savedDigest,
      savedSource: this.savedSource,
      ...(this.host ? { host: this.host } : {}),
      version: this.journalVersion + 1,
      state: Y.encodeStateAsUpdate(this.doc),
      comments: this.discussion.entries,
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
    this.images.dispose();
    this.changes.dispose();
    this.doc.destroy();
    this.subscribers.clear();
  }
}
