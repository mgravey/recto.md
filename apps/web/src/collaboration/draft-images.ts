import { markdown } from '@codemirror/lang-markdown';
import { resolveWorkspaceReference, throwIfAborted, workspacePath } from '@recto/core';
import { findFrontmatter } from '@recto/metadata';
import { DocumentSession } from '@recto/document';
import { documentResourceReferences, type DocumentResourceReference } from '@recto/rendering';
import type { GuardedWorkspace } from '@recto/workspace';
import type { ExportResource } from '@recto/export';
import { mediaTypeForPath } from '../document-resources.js';
import { renderPdfFigurePreview } from '../pdf-preview.js';
import { svgBlobFromBytes } from '../svg-figure.js';
import type { DraftChannel } from './draft-channel.js';
import { MAX_EDGE, rasterizePreview } from './shared-image-resources.js';

// Memory limits apply to both routes. The relay approval threshold is separate.
export const MAX_IMAGES = 256;
const MAX_INPUT = 128 * 1024 * 1024;
const MAX_BYTES = 128 * 1024 * 1024;
export const RELAY_APPROVAL_BYTES = 20_000_000;
const LEGACY_BYTES = 4 * 1024 * 1024;
const MAX_PATH = 1024;
const INVALID = 'Invalid shared image preview.';

export function formatBytes(bytes: number) {
  return bytes >= 1_000_000 ? (bytes / 1_000_000).toFixed(2) + ' MB' : Math.ceil(bytes / 1000) + ' kB';
}

export interface SharedImage {
  readonly reference: string;
  readonly bytes: Uint8Array;
  readonly sourceBytes?: number;
}

export interface ImageOffer {
  readonly bytes: number;
  readonly largestSource: number;
  readonly send: (() => void) | undefined;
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
export function sharedImageReferences(
  path: string,
  source: string,
  workspacePaths: readonly string[] = [],
): readonly DocumentResourceReference[] {
  const chunks = workspacePaths.length > 0 && source.includes('fig-');
  if (!chunks && !source.includes('![')) return [];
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
  // The solo renderer also knows about saved, visible Quarto figure
  // outputs. Keep Markdown selection syntax-aware and never execute code.
  if (chunks) {
    const snapshot = new DocumentSession(document, source).snapshot();
    for (const item of documentResourceReferences(snapshot, workspacePaths, { chunksOnly: true })) {
      if (refs.size >= MAX_IMAGES) break;
      if (allowed(item)) refs.set(item.reference, item);
    }
  }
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
  return { bytes: data, sourceBytes: bytes.length };
}

export async function prepareSharedImages(
  workspace: GuardedWorkspace,
  references: readonly DocumentResourceReference[],
  signal?: AbortSignal,
): Promise<readonly SharedImage[]> {
  const images: SharedImage[] = [];
  const files = new Map<string, Awaited<ReturnType<typeof prepareImage>>>();
  let remaining = MAX_BYTES;
  for (const ref of references.slice(0, MAX_IMAGES)) {
    if (!allowed(ref)) continue;
    signal?.throwIfAborted();
    if (!files.has(ref.path)) {
      // A damaged or missing figure should not prevent sharing other images.
      const image = await prepareImage(workspace, ref.path, signal).catch(() => undefined);
      signal?.throwIfAborted();
      if (image && image.bytes.length <= remaining) {
        remaining -= image.bytes.length;
        files.set(ref.path, image);
      } else files.set(ref.path, undefined);
    }
    const image = files.get(ref.path);
    if (image) images.push({ reference: ref.reference, ...image });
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

function decode(packet: Uint8Array<ArrayBuffer>): readonly ExportResource[] {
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
    const bytes = packet.subarray(offset, offset + size);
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
  private readonly peers = new Map<DraftChannel, () => void>();
  private largestSource = 0;
  private size = 0;
  get transferBytes() {
    return this.size;
  }
  private legacyCompatible = true;
  private packet: Uint8Array | undefined;
  private incoming: { channel: DraftChannel; packet?: Uint8Array<ArrayBuffer>; offset: number } | undefined;

  getSnapshot = () => this.resources;
  subscribe = (callback: () => void) => {
    this.subscribers.add(callback);
    return () => this.subscribers.delete(callback);
  };

  private publish(packet: Uint8Array<ArrayBuffer>) {
    this.resources = decode(packet);
    this.size = packet.length;
    for (const notify of this.subscribers) notify();
  }

  share(images: readonly SharedImage[]) {
    if (this.packet || !images.length) return;
    const packet = encode(images);
    this.publish(packet);
    this.packet = packet;
    this.largestSource = Math.max(...images.map(({ sourceBytes }) => sourceBytes ?? 0));
    const total = [...new Set(images.map((image) => image.bytes))].reduce((n, bytes) => n + bytes.length, 0);
    this.legacyCompatible = images.length <= 32 && total <= LEGACY_BYTES;
    for (const offer of this.peers.values()) offer();
  }

  send(channel: DraftChannel, extended = true, onOffer?: (offer: ImageOffer) => void) {
    if (this.peers.has(channel)) return;
    let sent = false;
    const offer = () => {
      const packet = this.packet;
      if (!packet) return;
      const send = () => {
        if (sent || this.peers.get(channel) !== offer) return;
        sent = true;
        channel.sendImages(packet);
      };
      const compatible = extended || this.legacyCompatible;
      if (onOffer)
        onOffer({ bytes: packet.length, largestSource: this.largestSource, send: compatible ? send : undefined });
      else if (compatible) send();
    };
    this.peers.set(channel, offer);
    offer();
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
    this.size = 0;
    this.subscribers.clear();
  }
}
