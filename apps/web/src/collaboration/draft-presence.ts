import * as Y from 'yjs';
import { removeAwarenessStates, type Awareness } from 'y-protocols/awareness';

const colors = ['#00766c', '#b45221', '#4358be', '#a33268', '#61740b', '#7242ab', '#067696', '#b03335'] as const;
export const MAX_WRITERS = colors.length;

export interface Writer {
  id: number;
  name: string;
  color: string;
}

export function writerName(input: string, fallback = 'Writer'): string {
  return (
    Array.from(input.replace(/[\p{Cc}\p{Cf}]/gu, '').trim())
      .slice(0, 40)
      .join('') || fallback
  );
}

export function validSlot(slot: unknown): slot is number {
  return typeof slot === 'number' && Number.isInteger(slot) && slot >= 0 && slot < MAX_WRITERS;
}

export function writer(id: number, name: string): Writer {
  return { id, name: writerName(name), color: colors[id]! };
}

export function distinctWriter(id: number, input: string, taken: Writer[]) {
  const name = writerName(input);
  let display = name;
  let suffix = 2;
  while (display.toLowerCase() === 'host' || taken.some((w) => w.name.toLowerCase() === display.toLowerCase())) {
    display = Array.from(name).slice(0, 37).join('').trimEnd() + ' ' + suffix++;
  }
  return writer(id, display);
}

export function user(w: Writer) {
  return { ...w, colorLight: w.color + '33' };
}

export function readRoster(value: unknown, self: Writer, host: Writer): Writer[] {
  const members = new Map<number, Writer>();
  if (Array.isArray(value) && value.length <= MAX_WRITERS) {
    for (const w of value) {
      if (!validSlot(w?.id) || typeof w.name !== 'string' || members.has(w.id)) break;
      members.set(w.id, w.id === 0 ? host : writer(w.id, w.name));
    }
    if (members.size === value.length && members.has(self.id) && members.has(0)) return [...members.values()];
  }
  throw new Error('Invalid shared draft roster.');
}

// Synthetic negative awareness IDs never collide with a local unsigned Yjs client ID.
export function remoteId(slot: number) {
  return -(slot || MAX_WRITERS);
}

export function updateRoster(awareness: Awareness, self: number, writers: Writer[]) {
  const keep = new Set(writers.filter((w) => w.id !== self).map((w) => remoteId(w.id)));
  const gone = [...awareness.states.keys()].filter((id) => id < 0 && !keep.has(id));
  removeAwarenessStates(awareness, gone, 'remote');
  for (const member of writers) {
    if (member.id !== self && !awareness.states.has(remoteId(member.id))) updatePresence(awareness, member, {});
  }
}

function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function position(value: unknown) {
  if (!value || typeof value !== 'object' || !('tname' in value) || value.tname !== 'source' || !('item' in value))
    return;
  const assoc = 'assoc' in value && value.assoc === -1 ? -1 : 0;
  const item = value.item;
  if (item === null) return new Y.RelativePosition(null, 'source', null, assoc);
  if (
    !item ||
    typeof item !== 'object' ||
    !('client' in item) ||
    !('clock' in item) ||
    !count(item.client) ||
    !count(item.clock)
  )
    return;
  return new Y.RelativePosition(null, 'source', Y.createID(item.client, item.clock), assoc);
}

export function updatePresence(awareness: Awareness, member: Writer, message: Record<string, unknown>) {
  const id = remoteId(member.id);
  const added = !awareness.states.has(id);
  const anchor = position(message.anchor);
  const head = position(message.head);
  const state = {
    user: user(member),
    cursor: anchor && head ? { anchor, head } : null,
    pointer: position(message.pointer) ?? null,
  };
  awareness.states.set(id, state);
  awareness.meta.set(id, { clock: 0, lastUpdated: Date.now() });
  awareness.emit('change', [{ added: added ? [id] : [], updated: added ? [] : [id], removed: [] }, 'remote']);
  return state;
}

// Send only document-relative positions. The host derives identity from the link itself.
export function cursor(id: number, state: ReturnType<Awareness['getLocalState']> | undefined) {
  return { type: 'cursor', id, anchor: state?.cursor?.anchor, head: state?.cursor?.head, pointer: state?.pointer };
}
