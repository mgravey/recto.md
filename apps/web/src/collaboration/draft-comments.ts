import type { SourceRange } from '@recto/core';
import * as Y from 'yjs';
import { writerName } from './draft-presence.js';

// Leave room for escaped characters, the anchor and host-assigned metadata in a single control frame.
export const MAX_COMMENT_LENGTH = 1000;
const MAX_MESSAGES = 256;
const MAX_PASSAGE = 4096;
const EXCERPT = 120;
const INVALID = 'Invalid shared comment.';

interface DraftMessage {
  readonly id: string;
  readonly createdAt: string;
  readonly author: string;
  readonly body: string;
  readonly saved: boolean;
}

export interface DraftComment {
  readonly id: string;
  readonly createdAt: string;
  readonly exact: string;
  readonly messages: readonly DraftMessage[];
}

// Only item identities cross the channel. The type and associations are implicit,
// so no remote position can resolve against a different Yjs type.
type Item = { client: number; clock: number } | null;
interface Anchor {
  start: Item;
  end?: Item;
}

export interface CommentEntry {
  thread: string;
  message: DraftMessage;
  passage?: { anchor: Anchor; exact: string };
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function id(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
}

function natural(n: unknown): n is number {
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
}

function item(value: unknown): Item {
  if (value === null) return null;
  if (!record(value) || !natural(value.client) || !natural(value.clock)) throw new Error(INVALID);
  return { client: value.client, clock: value.clock };
}

function anchor(value: unknown): Anchor {
  if (!record(value)) throw new Error(INVALID);
  return { start: item(value.start), ...('end' in value ? { end: item(value.end) } : {}) };
}

function resolve(text: Y.Text, { start, end }: Anchor): SourceRange | undefined {
  const offset = (at: Item, assoc: number) => {
    const pos = new Y.RelativePosition(null, 'source', at && Y.createID(at.client, at.clock), assoc);
    // A writer's local undo metadata is unavailable to other peers and after recovery.
    const absolute = Y.createAbsolutePositionFromRelativePosition(pos, text.doc!, false);
    return absolute?.type === text ? absolute.index : undefined;
  };
  const from = offset(start, end === undefined ? -1 : 0);
  if (from === undefined) return;
  if (end === undefined) return { from, to: from };
  const to = offset(end, -1);
  // A deleted passage must not silently become a comment on its neighbour.
  if (to !== undefined && to > from && to - from <= MAX_PASSAGE) return { from, to };
}

// JSON can carry lone surrogates. Normalize before persistence so UTF-8 round trips agree.
function wellFormed(value: string) {
  return value.replace(/[\uD800-\uDFFF]/gu, '\uFFFD');
}

function splitsCharacter(source: string, index: number) {
  return index > 0 && (source.codePointAt(index - 1) ?? 0) > 0xffff;
}

export function commentExcerpt(source: string, { from, to }: SourceRange) {
  const end = Math.min(to, from + EXCERPT);
  return wellFormed(source.slice(from, splitsCharacter(source, end) ? end - 1 : end));
}

export function commentBody(value: unknown) {
  if (typeof value !== 'string' || value.length > MAX_COMMENT_LENGTH || !value.trim())
    throw new Error('Write a comment of up to 1,000 characters.');
  return wellFormed(value.trim().replace(/\r\n?/g, '\n'));
}

/** Append-only, host-issued messages live outside the collaborative source and its undo history. */
export class DraftComments {
  entries: readonly CommentEntry[] = [];
  threads: readonly DraftComment[] = [];
  pending = 0;

  constructor(
    private readonly text: Y.Text,
    recovered: readonly CommentEntry[] = [],
  ) {
    for (const entry of recovered) this.append(entry);
  }

  get full() {
    return this.entries.length >= MAX_MESSAGES;
  }

  anchor({ from, to }: SourceRange): Anchor {
    if (!natural(from) || !natural(to) || to < from || to > this.text.length)
      throw new Error('Choose a position or range in the draft.');
    if (to - from > MAX_PASSAGE) throw new Error('Select up to 4,096 characters for a comment.');
    const at = (index: number, assoc: number) => Y.createRelativePositionFromTypeIndex(this.text, index, assoc).item;
    return from === to ? { start: at(from, -1) } : { start: at(from, 0), end: at(to, -1) };
  }

  range(thread: string) {
    const passage = this.entries.find((entry) => entry.thread === thread)?.passage;
    return passage && resolve(this.text, passage.anchor);
  }

  // Only the host chooses an author, IDs, timestamp and excerpt. A reply is
  // scoped to a thread created in this draft, never an arbitrary sidecar.
  post(author: string, value: unknown, target: unknown): CommentEntry {
    // CommentStore sorts by time then UUID. Preserve host order when two
    // submissions reach the same millisecond or the host's clock moves back.
    const last = this.entries.at(-1)?.message.createdAt;
    const message = {
      id: crypto.randomUUID(),
      createdAt: new Date(Math.max(Date.now(), last ? Date.parse(last) + 1 : 0)).toISOString(),
      author,
      body: commentBody(value),
      saved: false,
    };
    if (typeof target === 'string') return this.append({ thread: target, message });
    const position = anchor(target);
    const range = resolve(this.text, position);
    if (!range) throw new Error('The selected passage was removed. Select another passage.');
    const source = this.text.toString();
    if (splitsCharacter(source, range.from) || splitsCharacter(source, range.to))
      throw new Error('Choose a position between characters.');
    const exact = commentExcerpt(source, range);
    return this.append({ thread: crypto.randomUUID(), message, passage: { anchor: this.anchor(range), exact } });
  }

  append(value: unknown) {
    if (this.full || !record(value) || !id(value.thread) || !record(value.message)) throw new Error(INVALID);
    const { thread } = value;
    const { id: messageId, createdAt, author, body, saved } = value.message;
    if (
      !id(messageId) ||
      typeof createdAt !== 'string' ||
      createdAt.length !== 24 ||
      !Number.isFinite(Date.parse(createdAt)) ||
      typeof author !== 'string' ||
      typeof saved !== 'boolean' ||
      this.entries.some((entry) => entry.message.id === messageId)
    )
      throw new Error(INVALID);
    const message = {
      id: messageId,
      createdAt,
      author: writerName(wellFormed(author)),
      body: commentBody(body),
      saved,
    };
    const entry: CommentEntry = { thread, message };
    const existing = this.threads.find((t) => t.id === thread);
    if (existing) {
      if (value.passage !== undefined) throw new Error(INVALID);
      this.threads = this.threads.map((t) => (t === existing ? { ...t, messages: [...t.messages, message] } : t));
    } else {
      const passage = value.passage;
      if (!record(passage) || typeof passage.exact !== 'string' || passage.exact.length > EXCERPT)
        throw new Error(INVALID);
      const exact = wellFormed(passage.exact);
      entry.passage = { anchor: anchor(passage.anchor), exact };
      this.threads = [...this.threads, { id: thread, createdAt, exact, messages: [message] }];
    }
    this.entries = [...this.entries, entry];
    if (!saved) this.pending++;
    return entry;
  }

  // A review can complete after new replies arrived. Save exactly its messages.
  markSaved(ids: unknown) {
    if (!Array.isArray(ids) || ids.length > MAX_MESSAGES || !ids.every(id)) throw new Error(INVALID);
    const selected = new Set(ids);
    const changed = new Map<string, DraftMessage>();
    this.entries = this.entries.map((entry) => {
      if (entry.message.saved || !selected.has(entry.message.id)) return entry;
      const message = { ...entry.message, saved: true };
      changed.set(message.id, message);
      return { ...entry, message };
    });
    this.pending -= changed.size;
    this.threads = this.threads.map((thread) => ({
      ...thread,
      messages: thread.messages.map((m) => changed.get(m.id) ?? m),
    }));
    return [...changed.keys()];
  }
}
