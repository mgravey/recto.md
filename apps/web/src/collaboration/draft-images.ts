import { markdown } from '@codemirror/lang-markdown';
import { resolveWorkspaceReference, throwIfAborted, workspacePath } from '@recto/core';
import { findFrontmatter } from '@recto/metadata';
import type { DocumentResourceReference } from '@recto/rendering';
import type { GuardedWorkspace } from '@recto/workspace';
import type { ExportResource } from '@recto/export';
import { mediaTypeForPath } from '../document-resources.js';
import { renderPdfFigurePreview } from '../pdf-preview.js';
import { svgBlobFromBytes } from '../svg-figure.js';
import type { DraftChannel } from './draft-channel.js';
import { MAX_EDGE, rasterizePreview } from './shared-image-resources.js';

const MAX_IMAGES = 32;
const MAX_INPUT = 16 * 1024 * 1024;
const MAX_BYTES = 4 * 1024 * 1024;
const MAX_PATH = 1024;
const INVALID = 'Invalid shared image preview.';

export interface SharedImage {
  readonly reference: string;
  readonly bytes: Uint8Array;
}

function allowed({ path, reference }: DocumentResourceReference) {
  return (
    reference.length <= MAX_PATH &&
    /\.(?:png|gif|jpe?g|avif|webp|svg|pdf)$/i.test(path) &&
    !/(?:^|\/)\.|[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(path)
  );
}

/** Only the host's starting file can supply the approval list. Do not look up
 * new references in the live draft, accept peer requests or enumerate files. */
export function sharedImageReferences(path: string, source: string): readonly DocumentResourceReference[] {
  if (!source.includes('![')) return [];
  const document = workspacePath(path);
  const refs = new Map<string, DocumentResourceReference>();
  const body = source.slice(findFrontmatter(source)?.to ?? 0);
  // Match actual image nodes, excluding inline code, fences, examples in
  // comments and YAML. Use the same literal spellings as the Visual editor.
  markdown()
    .language.parser.parse(body)
    .iterate({
      enter(ref) {
        if (refs.size >= MAX_IMAGES) return false;
        if (ref.name !== 'Image') return;
        const url = ref.node.getChild('URL');
        if (!url) return false;
        const reference = body.slice(url.from, url.to).replace(/^<(.+)>$/, '$1');
        if (/^(?:[a-z][\w+.-]*:|#|\/\/)/i.test(reference)) return false;
        try {
          const resource = { reference, path: resolveWorkspaceReference(document, reference) };
          if (allowed(resource)) refs.set(reference, resource);
        } catch {
          // Unresolvable URL or a path outside the selected folder.
        }
        return false;
      },
    });
  return [...refs.values()];
}

async function prepareImage(
  workspace: GuardedWorkspace,
  path: DocumentResourceReference['path'],
  signal?: AbortSignal,
) {
  const context = signal ? { signal } : undefined;
  const stat = await workspace.stat(path, context);
  if (stat.kind !== 'file' || stat.size > MAX_INPUT) return;
  throwIfAborted(context);
  const bytes = await workspace.readBytes(path, context);
  throwIfAborted(context);
  if (bytes.length > MAX_INPUT) return;
  const type = mediaTypeForPath(path);
  const file = type === 'image/svg+xml' ? svgBlobFromBytes(bytes).blob : new Blob([bytes.slice()], { type });
  // A path + version cache key is not unique across projects.
  const blob = type === 'application/pdf' ? await renderPdfFigurePreview(file, crypto.randomUUID()) : file;
  const preview = await rasterizePreview(blob, 'image/webp');
  if (preview.size > MAX_BYTES) return;
  const data = new Uint8Array(await preview.arrayBuffer());
  rasterType(data);
  return data;
}

export async function prepareSharedImages(
  workspace: GuardedWorkspace,
  references: readonly DocumentResourceReference[],
  signal?: AbortSignal,
): Promise<readonly SharedImage[]> {
  const images: SharedImage[] = [];
  const files = new Map<string, Uint8Array | undefined>();
  let remaining = MAX_BYTES;
  for (const ref of references.slice(0, MAX_IMAGES)) {
    if (!allowed(ref)) continue;
    signal?.throwIfAborted();
    if (!files.has(ref.path)) {
      // A damaged or missing figure should not prevent sharing other images.
      const bytes = await prepareImage(workspace, ref.path, signal).catch(() => undefined);
      signal?.throwIfAborted();
      if (bytes && bytes.length <= remaining) {
        remaining -= bytes.length;
        files.set(ref.path, bytes);
      } else files.set(ref.path, undefined);
    }
    const bytes = files.get(ref.path);
    if (bytes) images.push({ reference: ref.reference, bytes });
  }
  return images;
}

// Check type and declared size before creating an object URL. Never take a MIME
// type from a filename or allow the remote peer to supply a URL.
function rasterType(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const bounded = (n: number) => n > 0 && n <= MAX_EDGE;
  if (
    bytes.length >= 24 &&
    view.getUint32(0) === 0x89504e47 &&
    view.getUint32(4) === 0x0d0a1a0a &&
    view.getUint32(12) === 0x49484452 &&
    bounded(view.getUint32(16)) &&
    bounded(view.getUint32(20))
  )
    return 'image/png';
  if (bytes.length >= 30 && view.getUint32(0) === 0x52494646 && view.getUint32(8) === 0x57454250) {
    // Opaque VP8, extended VP8X (alpha), and lossless VP8L. Reject animation.
    if (
      view.getUint32(12) === 0x56503820 &&
      bounded(view.getUint16(26, true) & 0x3fff) &&
      bounded(view.getUint16(28, true) & 0x3fff)
    )
      return 'image/webp';
    if (
      view.getUint32(12) === 0x56503858 &&
      !(bytes[20]! & 2) &&
      !bytes[26] &&
      !bytes[29] &&
      bounded(view.getUint16(24, true) + 1) &&
      bounded(view.getUint16(27, true) + 1)
    )
      return 'image/webp';
    if (view.getUint32(12) === 0x5650384c && bytes[20] === 0x2f) {
      const dimensions = view.getUint32(21, true);
      if (bounded((dimensions & 0x3fff) + 1) && bounded(((dimensions >>> 14) & 0x3fff) + 1)) return 'image/webp';
    }
  }
  throw new Error(INVALID);
}

// [total length, manifest length, UTF-8 manifest, unique raster bytes]. Multiple
// document-relative spellings of a single file reuse the same preview.
const MAX_PACKET = MAX_BYTES + MAX_IMAGES * (MAX_PATH * 6 + 64);
function encode(images: readonly SharedImage[]) {
  const groups = new Map<Uint8Array, string[]>();
  let total = 0;
  for (const { reference, bytes } of images) {
    const paths = groups.get(bytes);
    if (paths) paths.push(reference);
    else {
      groups.set(bytes, [reference]);
      total += bytes.length;
    }
  }
  const manifest = new TextEncoder().encode(JSON.stringify([...groups].map(([data, paths]) => [data.length, paths])));
  const size = 8 + manifest.length + total;
  if (size > MAX_PACKET) throw new Error(INVALID);
  const packet = new Uint8Array(size);
  const view = new DataView(packet.buffer);
  view.setUint32(0, size);
  view.setUint32(4, manifest.length);
  packet.set(manifest, 8);
  let offset = 8 + manifest.length;
  for (const bytes of groups.keys()) {
    packet.set(bytes, offset);
    offset += bytes.length;
  }
  return packet;
}

function decode(packet: Uint8Array): readonly ExportResource[] {
  const length = new DataView(packet.buffer, packet.byteOffset, packet.length).getUint32(4);
  let offset = 8 + length;
  if (offset > packet.length || packet.length - offset > MAX_BYTES || length > MAX_PACKET - MAX_BYTES)
    throw new Error(INVALID);
  const manifest: unknown = JSON.parse(new TextDecoder().decode(packet.subarray(8, offset)));
  if (!Array.isArray(manifest) || !manifest.length || manifest.length > MAX_IMAGES) throw new Error(INVALID);
  const resources = new Map<string, Blob>();
  for (const item of manifest) {
    if (!Array.isArray(item)) throw new Error(INVALID);
    const [size, paths] = item;
    if (
      !Number.isSafeInteger(size) ||
      size <= 0 ||
      offset + size > packet.length ||
      !Array.isArray(paths) ||
      !paths.length ||
      paths.length + resources.size > MAX_IMAGES
    )
      throw new Error(INVALID);
    const bytes = packet.slice(offset, offset + size);
    const content = new Blob([bytes], { type: rasterType(bytes) });
    for (const path of paths) {
      if (
        typeof path !== 'string' ||
        !path ||
        path.length > MAX_PATH ||
        /[\ud800-\udfff]/u.test(path) ||
        resources.has(path) ||
        /^(?:[a-z][\w+.-]*:|#|\/\/)/i.test(path)
      )
        throw new Error(INVALID);
      resources.set(path, content);
    }
    offset += size;
  }
  if (offset !== packet.length) throw new Error(INVALID);
  return [...resources].map(([path, content]) => ({ path, content }));
}

/** One bounded, optional bundle per verified connection. No guest can request
 * more data. The host keeps it in memory to serve late arrivals. */
export class DraftImages {
  private readonly subscribers = new Set<() => void>();
  private resources: readonly ExportResource[] = [];
  private readonly peers = new Set<DraftChannel>();
  private packet: Uint8Array | undefined;
  private incoming: { channel: DraftChannel; packet?: Uint8Array; offset: number } | undefined;

  getSnapshot = () => this.resources;
  subscribe = (callback: () => void) => {
    this.subscribers.add(callback);
    return () => this.subscribers.delete(callback);
  };

  private publish(packet: Uint8Array) {
    this.resources = decode(packet);
    for (const notify of this.subscribers) notify();
  }

  share(images: readonly SharedImage[]) {
    if (this.packet || !images.length) return;
    const packet = encode(images);
    this.publish(packet);
    this.packet = packet;
    for (const peer of this.peers) peer.sendImages(packet);
  }

  send(channel: DraftChannel) {
    if (this.peers.has(channel)) return;
    this.peers.add(channel);
    if (this.packet) channel.sendImages(this.packet);
  }

  receive(channel: DraftChannel, part: Uint8Array) {
    if (!this.incoming) {
      if (part.length < 8) throw new Error(INVALID);
      const size = new DataView(part.buffer, part.byteOffset, part.length).getUint32(0);
      if (size < part.length || size > MAX_PACKET) throw new Error(INVALID);
      this.incoming = { channel, packet: new Uint8Array(size), offset: 0 };
    }
    const transfer = this.incoming;
    const packet = transfer.packet;
    if (!packet || transfer.channel !== channel || !part.length || transfer.offset + part.length > packet.length)
      throw new Error(INVALID);
    packet.set(part, transfer.offset);
    transfer.offset += part.length;
    if (transfer.offset === packet.length) {
      delete transfer.packet;
      this.publish(packet);
      return true;
    }
    return false;
  }

  disconnect(channel: DraftChannel) {
    this.peers.delete(channel);
    if (channel === this.incoming?.channel) this.incoming = undefined;
  }

  dispose() {
    this.peers.clear();
    this.packet = this.incoming = undefined;
    this.resources = [];
    this.subscribers.clear();
  }
}
