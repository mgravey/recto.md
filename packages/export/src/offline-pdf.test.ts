import { readFile } from 'node:fs/promises';
import { afterEach, expect, it, vi } from 'vitest';
import { BrowserDocumentExporter } from './index.js';

// Use the real Typst compiler. Its Node loader can open the installed WASM
// directly when no browser URL is supplied. Only Pandoc output is simulated.
vi.mock('@myriaddreamin/typst-ts-web-compiler/wasm?url', () => ({ default: undefined }));
vi.mock('pandoc-wasm', () => ({
  convert: async () => ({
    stdout: '#set text(font: "Source Serif 4")\n= Paper\nData `x` and $sum_(i=1)^n i^2$.',
    warnings: [],
    files: {},
  }),
}));

afterEach(() => vi.restoreAllMocks());

it('compiles a PDF with text, code and math using only locally bundled fonts', async () => {
  const requests = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, options) => {
    const url = new URL(String(input), import.meta.url);
    if (url.protocol !== 'file:' || options?.mode !== 'same-origin') throw new Error('Unexpected request: ' + url);
    const asset = url.pathname.split('/assets/').at(-1);
    const data = await readFile(new URL('./assets/' + asset, import.meta.url));
    return new Response(data);
  });
  const result = await new BrowserDocumentExporter().export({ format: 'pdf', source: '# Paper', filename: 'paper.md' });
  expect(await result.blob.slice(0, 5).text()).toBe('%PDF-');
  expect(new Set(requests.mock.calls.map(([url]) => String(url))).size).toBe(18);
});
