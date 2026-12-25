import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { createOfflineManifest } from '../vite-plugin-offline.js';

let dir: string | undefined;
afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

async function dist(files: Record<string, string>) {
  dir = await mkdtemp(join(tmpdir(), 'recto-dist-'));
  for (const [name, content] of Object.entries(files)) {
    await mkdir(join(dir, name, '..'), { recursive: true });
    await writeFile(join(dir, name), content);
  }
  return dir;
}

it('precaches UI fonts, defers WASM engines and PDF fonts and skips its own outputs', async () => {
  const out = await dist({
    'index.html': '<html>build 1</html>',
    'assets/index-abc.js': 'js',
    'assets/ui.woff2': 'interface',
    'assets/SourceSerif4-Regular-abc.ttf': 'paper',
    'assets/text.ttf': 'ttf',
    'assets/math.otf': 'otf',
    'assets/pandoc-abc.wasm': 'wasm-bytes',
    'brand/icon.png': 'png',
    'sw.js': 'old worker',
    'offline-manifest.json': '{}',
    '.DS_Store': '',
    'assets/index-abc.js.map': '{}',
  });
  const manifest = await createOfflineManifest(out);
  expect(manifest.shell).toEqual([
    'assets/SourceSerif4-Regular-abc.ttf',
    'assets/index-abc.js',
    'assets/ui.woff2',
    'brand/icon.png',
    'index.html',
    'offline-manifest.json',
  ]);
  expect(manifest.engines).toEqual([
    { url: 'assets/math.otf', bytes: 3, label: expect.stringMatching(/Typst/) },
    { url: 'assets/pandoc-abc.wasm', bytes: 10, label: expect.stringMatching(/Pandoc/) },
    { url: 'assets/text.ttf', bytes: 3, label: expect.stringMatching(/Typst/) },
  ]);
  expect(manifest.version).toMatch(/^[0-9a-f]{12}$/);
});

it('changes version when the build changes', async () => {
  const first = await createOfflineManifest(await dist({ 'index.html': 'build 1' }));
  await rm(dir!, { recursive: true });
  const second = await createOfflineManifest(await dist({ 'index.html': 'build 2' }));
  expect(first.version).not.toBe(second.version);
});
