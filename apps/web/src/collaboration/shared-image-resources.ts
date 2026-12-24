import { useEffect, useState, useSyncExternalStore } from 'react';
import type { ExportResource } from '@recto/export';
import { IMAGE_REFERENCE, type RenderDependency } from '@recto/rendering';
import { PreviewUrlCache } from '../document-resources.js';
import type { DraftImages } from './draft-images.js';

const empty = [] as const;
const noSnapshot = () => empty;
const noSubscription = () => () => {};

/** A session owns one set of URLs. Typing and pane switches don't recreate it. */
export function useSharedImages(images?: DraftImages): readonly RenderDependency[] {
  const resources = useSyncExternalStore(images?.subscribe ?? noSubscription, images?.getSnapshot ?? noSnapshot);
  const [active, setActive] = useState<{ resources: typeof resources; dependencies: readonly RenderDependency[] }>();
  useEffect(() => {
    if (!resources.length) return;
    const lease = new PreviewUrlCache().acquire(resources);
    setActive({ resources, dependencies: lease.dependencies });
    return lease.release;
  }, [resources]);
  return active?.resources === resources ? active.dependencies : empty;
}

export const MAX_EDGE = 1536;

/** Decode as an inert image and send only re-encoded pixels. Original metadata,
 * SVG source, animation, and additional pages of a PDF stay on this device. */
export async function rasterizePreview(blob: Blob, type: 'image/webp' | 'image/png'): Promise<Blob> {
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const edge = Math.max(image.naturalWidth, image.naturalHeight);
    if (!edge) throw new Error('Empty image.');
    const scale = Math.min(blob.type === 'image/svg+xml' ? 4 : 1, MAX_EDGE / edge);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Image conversion is unavailable.');
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    // Browsers without a WebP encoder return PNG.
    const preview = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.9));
    if (!preview) throw new Error('Could not convert a shared image.');
    return preview;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Export only approved references still present in the draft. Re-encode the
 * received previews to PNG for consistent Pandoc, Word and Typst support. */
export async function sharedExportImages(source: string, images: readonly ExportResource[], signal: AbortSignal) {
  const resources: ExportResource[] = [];
  if (!images.length) return resources;
  const references = new Set<string>();
  for (const match of source.matchAll(IMAGE_REFERENCE)) references.add(match[1]!.replace(/^<(.+)>$/, '$1'));
  const converted = new Map<Blob, Blob>();
  for (const { path, content } of images) {
    if (!references.has(path) || !(content instanceof Blob)) continue;
    signal.throwIfAborted();
    const png = converted.get(content) ?? (await rasterizePreview(content, 'image/png'));
    signal.throwIfAborted();
    converted.set(content, png);
    resources.push({ path, content: png });
  }
  return resources;
}
