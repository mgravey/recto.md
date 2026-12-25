import { useEffect, useMemo, useRef, type ComponentProps } from 'react';
import type { DocumentSnapshot } from '@recto/document';
import type { RenderArtifact, RenderDependency } from '@recto/rendering';
import type { RectoSettings } from '@recto/settings';
import DOMPurify from 'dompurify';
import { Preview } from '../components/Preview.js';
import { previewLayout, trustedDoiUrl } from '../components/preview-utils.js';
import type { ScrollState } from '../hooks/scroll-store.js';
import { mathAttributes, mathTags } from './shared-math.js';
import type { SharedDraft } from './draft.js';
import type { MovePointer } from './pointers.js';
import { bindRenderedPresence, publishSelection, type TableMapping } from './rendered-presence.js';

const empty = [] as const;
// Fenced divs can specify CSS classes. They must not impersonate viewer controls or comment cards.
const contentClass =
  /^(?:mr-[\w-]+|math-inline|math-display|katex|section-number|equation-number|citation(?:-[\w-]+)?|references(?:-explicit)?|figure-[\w-]+|table-[\w-]+|layout-cols-[234]|inline-expression|computed-caption|chunk-[\w-]+|image-missing|remote-resource-placeholder)$/;

// Constrain even same-origin resource attributes. Preview markup from a peer must be inert.
export function safePreview(
  html: string,
  images: readonly RenderDependency[] = empty,
  snapshot?: DocumentSnapshot,
  outline: RenderArtifact['outline'] = empty,
) {
  const body = DOMPurify.sanitize(html, {
    RETURN_DOM: true,
    ALLOWED_TAGS: [
      'a',
      'article',
      'aside',
      'header',
      'section',
      'div',
      'span',
      'p',
      'h1',
      'h2',
      'h3',
      'h4',
      'h5',
      'h6',
      'em',
      'i',
      'b',
      'strong',
      'sup',
      'sub',
      's',
      'del',
      'ins',
      'pre',
      'code',
      'kbd',
      'br',
      'hr',
      'ul',
      'ol',
      'li',
      'blockquote',
      'table',
      'thead',
      'tbody',
      'th',
      'tr',
      'td',
      'caption',
      'figure',
      'img',
      'figcaption',
      'dl',
      'dt',
      'dd',
      ...mathTags,
    ],
    ALLOWED_ATTR: [
      'alt',
      'id',
      'class',
      'data-doi-url',
      'data-image-source',
      'data-block-id',
      'data-source-offset',
      'data-source-end',
      'data-caption-from',
      'data-caption-to',
      'data-caption-location',
      'data-figure-width',
      'data-figure-height',
      ...mathAttributes,
    ],
    ADD_FORBID_CONTENTS: ['annotation'],
    ALLOW_ARIA_ATTR: false,
    ALLOW_DATA_ATTR: false,
  });
  // Keep the normal explicit Ctrl/Cmd-click action on a citation. No
  // navigable links or peer-provided resource addresses survive.
  for (const node of body.querySelectorAll('[data-doi-url]')) {
    const url = trustedDoiUrl(node.getAttribute('data-doi-url') ?? '');
    node.removeAttribute('data-doi-url');
    if (url && node.matches('.citation a') && url.startsWith('https://doi.org/')) {
      const label = body.ownerDocument.createElement('span');
      label.dataset.doiUrl = url;
      label.title = 'Ctrl/Cmd-click to open DOI in a new tab';
      label.append(...node.childNodes);
      node.replaceWith(label);
    }
  }
  for (const link of body.querySelectorAll('a')) link.replaceWith(...link.childNodes);
  // No src survives sanitization. Restore only URLs created for this room.
  const allowed = new Map<string, string>();
  for (const { path, objectUrl } of images)
    if (objectUrl?.startsWith('blob:')) {
      const key = path.replace(/^\.\//, '');
      allowed.set(key, objectUrl);
      allowed.set(encodeURI(key), objectUrl);
    }
  for (const image of body.querySelectorAll('img')) {
    const name = image.getAttribute('data-image-source');
    const url = name && allowed.get(name.replace(/^\.\//, ''));
    if (url) image.setAttribute('src', url);
    else image.remove();
  }
  for (const node of body.querySelectorAll('[data-image-source]')) node.removeAttribute('data-image-source');
  for (const node of body.querySelectorAll('[class]')) {
    for (const token of [...node.classList]) {
      if (!contentClass.test(token) || (token === 'mr-hidden' && node.localName !== 'section'))
        node.classList.remove(token);
    }
    if (!node.classList.length) node.removeAttribute('class');
  }

  // Preview maps text selections, math and comment pins using the local renderer's section
  // boundaries. Keep only top-level blocks present in this exact LF snapshot.
  const blocks = new Map(snapshot?.blocks.map((block) => [block.id, block]));
  for (const section of body.querySelectorAll<HTMLElement>('[data-block-id]')) {
    const block = blocks.get(section.getAttribute('data-block-id') ?? '');
    if (!block || section.parentElement !== body || section.localName !== 'section') {
      section.removeAttribute('data-block-id');
      continue;
    }
    section.setAttribute('data-source-from', String(block.from));
    section.setAttribute('data-source-to', String(block.to));
  }
  const anchors = new Map(outline.map((item) => [item.id, item.blockId]));
  for (const node of body.querySelectorAll('[id]')) {
    const blockId = node.closest('[data-block-id]')?.getAttribute('data-block-id');
    if (!blockId || anchors.get(node.id) !== blockId) node.removeAttribute('id');
  }
  for (const node of body.querySelectorAll(
    '[data-source-offset], [data-source-end], [data-caption-from], [data-caption-to]',
  )) {
    const block = blocks.get(node.closest<HTMLElement>('[data-block-id]')?.dataset.blockId ?? '');
    for (const key of ['data-source-offset', 'data-source-end', 'data-caption-from', 'data-caption-to']) {
      const value = Number(node.getAttribute(key));
      if (!block || !Number.isInteger(value) || value < block.from || value > block.to) node.removeAttribute(key);
    }
  }
  return body.innerHTML;
}

type Props = Pick<
  ComponentProps<typeof Preview>,
  | 'search'
  | 'regularExpression'
  | 'comments'
  | 'commenting'
  | 'activeCommentId'
  | 'privateThreadIds'
  | 'onCommentActivate'
  | 'onSelect'
  | 'onScroll'
  | 'pointerStore'
  | 'pairedPointerEnabled'
  | 'anchorTarget'
  | 'dark'
> & {
  rendered: RenderArtifact | undefined;
  renderedSnapshot: DocumentSnapshot | undefined;
  current: boolean;
  draft?: SharedDraft | undefined;
  pointers?: boolean;
  movePointer?: MovePointer;
  tablePointers?: TableMapping | undefined;
  sharedImages?: readonly RenderDependency[];
  images: readonly RenderDependency[];
  settings: RectoSettings;
  position: ScrollState;
};

export function SharedPreview({
  rendered,
  renderedSnapshot,
  current,
  images,
  settings,
  position,
  draft,
  pointers = true,
  movePointer,
  tablePointers,
  sharedImages = empty,
  onSelect,
  comments,
  anchorTarget,
  pointerStore,
  ...viewer
}: Props) {
  const html = useMemo(
    () => safePreview(rendered?.html ?? '', images, renderedSnapshot, rendered?.outline),
    [rendered, images, renderedSnapshot],
  );
  const urls = useMemo(
    () => images.flatMap(({ objectUrl }) => (objectUrl?.startsWith('blob:') ? [objectUrl] : [])),
    [images],
  );
  // Keep the pointer tracker and the overlay alive while an edit is rendering.
  // Only a matching snapshot may translate between DOM and Yjs positions.
  const surface = useRef<HTMLDivElement>(null);
  const presence = useRef<ReturnType<typeof bindRenderedPresence> | undefined>(undefined);
  const shared = useMemo(
    () => new Set(sharedImages.flatMap(({ objectUrl }) => (objectUrl ? [objectUrl] : []))),
    [sharedImages],
  );
  useEffect(() => {
    if (!draft || !surface.current) return;
    const binding = bindRenderedPresence(surface.current, draft, pointers, pointerStore, movePointer, tablePointers);
    presence.current = binding;
    return () => {
      binding.destroy();
      presence.current = undefined;
    };
  }, [draft, pointers, pointerStore, movePointer, tablePointers]);
  useEffect(() => {
    presence.current?.update(current ? renderedSnapshot?.blocks : undefined, shared);
  }, [
    draft,
    pointers,
    movePointer,
    tablePointers,
    pointerStore,
    current,
    renderedSnapshot,
    shared,
    html,
    settings,
    viewer.search,
    viewer.regularExpression,
  ]);
  const select: Props['onSelect'] = (range) => {
    if (!current) return;
    if (draft) publishSelection(draft, range);
    onSelect(range);
  };
  return (
    <Preview
      {...viewer}
      {...previewLayout(settings, position)}
      html={html}
      objectUrls={urls}
      warnings={rendered?.warnings ?? empty}
      allowRemoteResources={false}
      blocks={current ? (renderedSnapshot?.blocks ?? empty) : empty}
      pointerStore={current ? pointerStore : undefined}
      anchorTarget={current ? anchorTarget : undefined}
      comments={current ? comments : undefined}
      ref={surface}
      onSelect={select}
      selectOnClick
      onNavigate={() => {
        // Outline jumps already positioned the source. Only user selections are public.
      }}
    />
  );
}
