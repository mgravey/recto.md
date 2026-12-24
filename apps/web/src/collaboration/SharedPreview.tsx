import { useEffect, useMemo, useState, type MouseEvent } from 'react';
import { workspacePath } from '@recto/core';
import { DocumentSession } from '@recto/document';
import DOMPurify from 'dompurify';
import { mapRenderedOffset } from '../components/preview-utils.js';
import { usePreviewRender } from '../hooks/usePreviewRender.js';

const empty = [] as const;

// Constrain even same-origin resource attributes. Preview markup from a peer must be inert.
function previewContent(html: string) {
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
      'figcaption',
      'dl',
      'dt',
      'dd',
    ],
    ALLOWED_ATTR: ['data-block-id'],
    ALLOW_ARIA_ATTR: false,
    ALLOW_DATA_ATTR: false,
  });
  // The renderer can omit a metadata block. Keep its actual section order for
  // navigation, stripping even the block IDs before mounting the preview.
  const ids = Array.from(body.children, (node) => node.getAttribute('data-block-id'));
  for (const node of body.querySelectorAll('[data-block-id]')) node.removeAttribute('data-block-id');
  return { ids, markup: { __html: body.innerHTML } };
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
  onEdit?: ((offset: number) => void) | undefined;
}

export function SharedPreview({ source, extension, onEdit }: Props) {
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
    citations: empty,
    allowRemoteResources: false,
    baseSource: undefined,
    reportError: setError,
  });
  const { markup, ids } = useMemo(() => previewContent(rendered?.html ?? ''), [rendered]);
  if (error && !renderedCurrent) return <p role="alert">This version could not be rendered.</p>;
  const edit = renderedCurrent && delayed === source ? onEdit : undefined;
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
