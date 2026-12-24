// @vitest-environment jsdom
import { readFile } from 'node:fs/promises';
import { URL } from 'node:url';
import { expect, it } from 'vitest';

const read = (file: string) => readFile(new URL('../' + file, import.meta.url), 'utf8');

it('describes the editor and links to the guides before JavaScript runs', async () => {
  const page = new DOMParser().parseFromString(await read('index.html'), 'text/html');
  expect(page.title).toMatch(/Markdown.*Quarto/);
  expect(page.querySelector('#root h1')?.textContent).toContain('Recto');
  for (const path of ['llms.txt', 'agent-guide.md', '?example']) {
    expect(page.querySelector(`#root a[href$="${path}"]`)).toBeTruthy();
  }
  const metadata = JSON.parse(page.querySelector('script[type="application/ld+json"]')!.textContent);
  expect(metadata).toMatchObject({ '@type': 'WebApplication', url: 'https://recto.md/' });
  expect(page.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(metadata.url);
  expect(page.querySelector('meta[property="og:url"]')?.getAttribute('content')).toBe(metadata.url);
});

it('lists the public site and guide in the sitemap', async () => {
  expect(await read('public/robots.txt')).toContain('Sitemap: https://recto.md/sitemap.xml');
  const map = new DOMParser().parseFromString(await read('public/sitemap.xml'), 'application/xml');
  const urls = Array.from(map.querySelectorAll('loc'), (loc) => loc.textContent);
  expect(urls).toContain('https://recto.md/');
  expect(urls).toContain('https://recto.md/agent-guide.md');
});
