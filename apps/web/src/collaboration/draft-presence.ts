import * as Y from 'yjs';
import { removeAwarenessStates, type Awareness } from 'y-protocols/awareness';

const colors = ['#00766c', '#b45221', '#4358be', '#a33268', '#61740b', '#7242ab', '#067696', '#b03335'] as const;
export const MAX_WRITERS = colors.length;

export interface Writer {
  id: number;
  name: string;
  color: string;
}

// Text offsets are in local line heights from the caret's midpoint. Image
// offsets are fractions of the approved preview, measured from its top left.
export type PointerDetail =
  { kind: 'text' | 'image' | 'table'; x: number; y: number } | { kind: 'math'; part: number; x: number; y: number };

function readPointerDetail(value: unknown): PointerDetail | null {
  if (!value || typeof value !== 'object' || !('kind' in value && 'x' in value && 'y' in value)) return null;
  const { kind, x, y } = value;
  if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) return null;
  // Rebuild these untrusted fields before the host forwards them to other writers.
  if (
    kind === 'math' &&
    'part' in value &&
    count(value.part) &&
    value.part <= 4096 &&
    x >= 0 &&
    x <= 1 &&
    y >= 0 &&
    y <= 1
  )
    return { kind, part: value.part, x, y };
  // Allow a narrow margin for circling the table.
  if (kind === 'table' && x >= -0.15 && x <= 1.15 && y >= -0.15 && y <= 1.15) return { kind, x, y };
  if (kind === 'image' && x >= 0 && x <= 1 && y >= 0 && y <= 1) return { kind, x, y };
  if (kind === 'text' && Math.abs(x) <= 128 && Math.abs(y) <= 0.5) return { kind, x, y };
  return null;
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

export interface SharedViewport {
  session: string;
  anchor: Y.RelativePosition;
  alignment: 'center' | 'reveal';
}

// A fresh session for every presentation prevents a reused seat from
// silently acquiring the previous presenter's followers.
function viewport(value: unknown): SharedViewport | undefined {
  if (!value || typeof value !== 'object' || !('session' in value && 'anchor' in value && 'alignment' in value)) return;
  const { session, alignment } = value;
  if (
    typeof session !== 'string' ||
    !/^[a-f0-9-]{36}$/.test(session) ||
    (alignment !== 'center' && alignment !== 'reveal')
  )
    return;
  const anchor = position(value.anchor);
  if (anchor) return { session, alignment, anchor };
}

export function updatePresence(awareness: Awareness, member: Writer, message: Record<string, unknown>) {
  const id = remoteId(member.id);
  const added = !awareness.states.has(id);
  const anchor = position(message.anchor);
  const head = position(message.head);
  const pointer = position(message.pointer) ?? null;
  const detail = pointer && readPointerDetail(message.pointerDetail);
  const state = {
    user: user(member),
    cursor: anchor && head ? { anchor, head } : null,
    pointer,
    pointerDetail: detail,
    viewport: viewport(message.viewport),
  };
  awareness.states.set(id, state);
  awareness.meta.set(id, { clock: 0, lastUpdated: Date.now() });
  awareness.emit('change', [{ added: added ? [id] : [], updated: added ? [] : [id], removed: [] }, 'remote']);
  return state;
}

// Send only document-relative positions. The host derives identity from the link itself.
export function cursor(id: number, state: ReturnType<Awareness['getLocalState']> | undefined) {
  return {
    type: 'cursor',
    viewport: viewport(state?.viewport),
    id,
    anchor: state?.cursor?.anchor,
    head: state?.cursor?.head,
    pointer: state?.pointer,
    pointerDetail: state?.pointer ? (readPointerDetail(state.pointerDetail) ?? undefined) : undefined,
  };
}
