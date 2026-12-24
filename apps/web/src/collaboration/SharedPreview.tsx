import { useEffect, useMemo, useState, type MouseEvent } from 'react';
import { workspacePath, type SourceRange } from '@recto/core';
import type { RenderDependency } from '@recto/rendering';
import type { CitationRecord } from '@recto/citations';
import { DocumentSession } from '@recto/document';
import DOMPurify from 'dompurify';
import { mapRenderedOffset } from '../components/preview-utils.js';
import { usePreviewRender } from '../hooks/usePreviewRender.js';
import { mathAttributes, mathTags } from './shared-math.js';

const empty = [] as const;

// Constrain even same-origin resource attributes. Preview markup from a peer must be inert.
function previewContent(html: string, images: readonly RenderDependency[] = empty) {
  const body = DOMPurify.sanitize(html, {
    RETURN_DOM: true,
    ALLOWED_TAGS: [
      'article',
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
    ALLOWED_ATTR: ['alt', 'data-image-source', 'data-block-id', 'data-source-offset', ...mathAttributes],
    ADD_FORBID_CONTENTS: ['annotation'],
    ALLOW_ARIA_ATTR: false,
    ALLOW_DATA_ATTR: false,
  });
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
  // The renderer can omit a metadata block. Keep its actual section order for
  // navigation, stripping even the block IDs before mounting the preview.
  const ids = Array.from(body.children, (node) => node.getAttribute('data-block-id'));
  const equations = Array.from(body.querySelectorAll('math'), (math) => {
    const wrapper = math.closest('span[data-source-offset]');
    if (math.getAttribute('display') === 'block') wrapper?.classList.add('math-display');
    return Number(wrapper?.getAttribute('data-source-offset'));
  });
  for (const node of body.querySelectorAll('[data-block-id]')) node.removeAttribute('data-block-id');
  for (const node of body.querySelectorAll('[data-source-offset]')) node.removeAttribute('data-source-offset');
  return { ids, equations, markup: { __html: body.innerHTML } };
}

export function safePreview(html: string) {
  return previewContent(html).markup.__html;
}

function clickedOffset(section: Element, { clientX, clientY }: MouseEvent) {
  const doc = section.ownerDocument;
  const caret = doc.caretPositionFromPoint?.(clientX, clientY);
  const legacy = !caret
    ? (doc as Document & { caretRangeFromPoint?(x: number, y: number): Range | null }).caretRangeFromPoint?.(
        clientX,
        clientY,
      )
    : undefined;
  const node = caret?.offsetNode ?? legacy?.startContainer;
  const offset = caret?.offset ?? legacy?.startOffset;
  if (!node || offset === undefined || !section.contains(node)) return 0;
  const range = doc.createRange();
  range.selectNodeContents(section);
  range.setEnd(node, offset);
  return range.toString().length;
}

interface Props {
  source: string;
  extension: string;
  images?: readonly RenderDependency[];
  citations?: readonly CitationRecord[] | undefined;
  onRange?: (range: SourceRange) => void;
  onEdit?: ((offset: number) => void) | undefined;
}

export function SharedPreview({ source, extension, onEdit, images = empty, citations = empty, onRange }: Props) {
  const [delayed, setDelayed] = useState(source);
  useEffect(() => {
    const timer = window.setTimeout(() => setDelayed(source), 160);
    return () => window.clearTimeout(timer);
  }, [source]);
  const previewSnapshot = useMemo(
    // CodeMirror and Y.Text use LF offsets even for a CRLF project file.
    () => new DocumentSession(workspacePath('draft.' + extension), delayed.replaceAll('\r\n', '\n')).snapshot(),
    [delayed, extension],
  );
  const [error, setError] = useState<unknown>();
  const { rendered, renderedCurrent, renderedSnapshot } = usePreviewRender({
    previewSnapshot,
    workspace: undefined,
    citations,
    sharedImages: images,
    allowRemoteResources: false,
    baseSource: undefined,
    reportError: setError,
  });
  const { markup, ids, equations } = useMemo(() => previewContent(rendered?.html ?? '', images), [rendered, images]);
  if (error && !renderedCurrent) return <p role="alert">This version could not be rendered.</p>;
  const edit = renderedCurrent && delayed === source ? onEdit : undefined;
  function selectPassage(paper: HTMLElement) {
    if (!onRange || !edit) return;
    const selection = paper.ownerDocument.getSelection();
    if (!selection?.rangeCount || selection.isCollapsed) return;
    const range = selection.getRangeAt(0);
    function offset(node: Node, position: number) {
      const index = Array.from(paper.children).findIndex((child) => child.contains(node));
      const section = paper.children[index];
      const block = renderedSnapshot?.blocks.find((item) => item.id === ids[index]);
      if (!block || !section) return;
      const prefix = paper.ownerDocument.createRange();
      prefix.selectNodeContents(section);
      prefix.setEnd(node, position);
      return block.from + mapRenderedOffset(block.text.trimEnd(), section.textContent ?? '', prefix.toString().length);
    }
    const from = offset(range.startContainer, range.startOffset);
    const to = offset(range.endContainer, range.endOffset);
    if (from !== undefined && to !== undefined && from < to) onRange({ from, to });
  }
  const click = (event: MouseEvent<HTMLElement>) => {
    const paper = event.currentTarget;
    const selection = paper.ownerDocument.getSelection();
    if (selection?.rangeCount && !selection.isCollapsed && selection.getRangeAt(0).intersectsNode(paper)) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    const index = Array.from(paper.children).findIndex((child) => child.contains(target));
    const section = paper.children[index];
    if (!section) return;
    const id = ids[index];
    const block = renderedSnapshot?.blocks.find((block) => block.id === id);
    if (!block) return;
    const math = target.closest('math');
    if (math) {
      const from = equations[Array.from(paper.querySelectorAll('math')).indexOf(math)];
      if (from !== undefined && from >= block.from && from < block.to && block.text[from - block.from] === '$') {
        edit?.(from + (block.text[from - block.from + 1] === '$' ? 2 : 1));
        return;
      }
    }
    // Keep an end-of-paragraph click before the source line break. Alignment
    // is navigation only. Edits always go through the live editor.
    const text = block.text.trimEnd();
    const renderedText = section.textContent ?? '';
    const offset = clickedOffset(section, event);
    const anchor = mapRenderedOffset(text, renderedText, offset);
    edit?.(block.from + anchor);
  };
  return (
    <article
      className="shared-paper"
      aria-label="Shared preview"
      title={edit && 'Click text or press Enter to edit in Visual'}
      tabIndex={edit ? 0 : undefined}
      onClick={edit && click}
      onMouseUp={(event) => selectPassage(event.currentTarget)}
      onKeyUp={(event) => selectPassage(event.currentTarget)}
      onKeyDown={(event) => {
        if (edit && event.key === 'Enter' && !event.nativeEvent.isComposing) {
          event.preventDefault();
          edit(0);
        }
      }}
      dangerouslySetInnerHTML={markup}
    />
  );
}
