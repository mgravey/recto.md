import sourceSerifUrl from './assets/SourceSerif4-Regular.ttf?url';

// Keep the same fallback faces and order as typst.ts 0.7.0. Its default
// loader otherwise requests these from a CDN, even with a local main font.
const typstFonts = [
  'DejaVuSansMono-Bold.ttf',
  'DejaVuSansMono-BoldOblique.ttf',
  'DejaVuSansMono-Oblique.ttf',
  'DejaVuSansMono.ttf',
  'LibertinusSerif-Bold.otf',
  'LibertinusSerif-BoldItalic.otf',
  'LibertinusSerif-Italic.otf',
  'LibertinusSerif-Regular.otf',
  'LibertinusSerif-Semibold.otf',
  'LibertinusSerif-SemiboldItalic.otf',
  'NewCM10-Bold.otf',
  'NewCM10-BoldItalic.otf',
  'NewCM10-Italic.otf',
  'NewCM10-Regular.otf',
  'NewCMMath-Bold.otf',
  'NewCMMath-Book.otf',
  'NewCMMath-Regular.otf',
];

export async function loadPdfFonts() {
  // Vite emits each face as a versioned asset in the offline manifest.
  const urls = [sourceSerifUrl, ...typstFonts.map((name) => new URL(`./assets/typst/${name}`, import.meta.url).href)];
  return Promise.all(
    urls.map(async (url) => {
      const response = await fetch(url, { mode: 'same-origin' });
      if (!response.ok) throw new Error(`Bundled PDF font could not be loaded (${response.status}).`);
      return new Uint8Array(await response.arrayBuffer());
    }),
  );
}
