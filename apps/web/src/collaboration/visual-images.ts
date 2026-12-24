import { Facet, type EditorState, type Extension } from '@codemirror/state';
import { Decoration, WidgetType, EditorView } from '@codemirror/view';
import type { RenderDependency } from '@recto/rendering';

export const approvedImages = Facet.define<ReadonlyMap<string, string>>();

export function visualImages(dependencies: readonly RenderDependency[]): Extension {
  if (!dependencies.length) return [];
  const urls = new Map<string, string>();
  for (const { path, objectUrl } of dependencies) {
    if (objectUrl?.startsWith('blob:')) urls.set(path, objectUrl);
  }
  return [
    approvedImages.of(urls),
    EditorView.baseTheme({
      '.cm-writerImage': {
        maxWidth: '100%',
        maxHeight: '50vh',
        verticalAlign: 'middle',
        cursor: 'text',
      },
    }),
  ];
}

class ImageWidget extends WidgetType {
  constructor(
    readonly url: string,
    readonly alt: string,
  ) {
    super();
  }

  override eq(other: ImageWidget) {
    return this.url === other.url && this.alt === other.alt;
  }

  toDOM(view: EditorView) {
    const img = view.dom.ownerDocument.createElement('img');
    img.src = this.url;
    img.alt = this.alt;
    img.title = 'Edit image reference';
    img.className = 'cm-writerImage';
    img.draggable = false;
    img.addEventListener('load', () => view.requestMeasure());
    img.addEventListener('click', () => {
      if (view.state.readOnly) return;
      const anchor = view.posAtDOM(img) + 2;
      view.focus();
      view.dispatch({ selection: { anchor }, scrollIntoView: true });
    });
    return img;
  }
}

/** Markdown chooses an entry in the approved list, never a URL to be fetched. */
export function imageDecoration(state: EditorState, from: number, urlFrom: number, urlTo: number) {
  const images = state.facet(approvedImages)[0];
  if (!images) return;
  const path = state.doc.sliceString(urlFrom, urlTo).replace(/^<(.+)>$/, '$1');
  const url = images.get(path);
  if (!url) return;
  const alt = state.doc.sliceString(from + 2, urlFrom).replace(/\]\(\s*$/, '');
  return Decoration.replace({ widget: new ImageWidget(url, alt) });
}
