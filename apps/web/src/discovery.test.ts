// @vitest-environment jsdom
import { readdir, readFile } from 'node:fs/promises';
import { URL } from 'node:url';
import { expect, it } from 'vitest';

const webFile = (file: string) => new URL('../' + file, import.meta.url);
const read = (file: string) => readFile(webFile(file), 'utf8');

it('describes the editor and links to the guides before JavaScript runs', async () => {
  const page = new DOMParser().parseFromString(await read('index.html'), 'text/html');
  expect(page.title).toMatch(/Markdown.*Quarto/);
  expect(page.querySelector('#root h1')?.textContent).toContain('Recto');
  for (const path of ['getting-started.html', 'llms.txt', 'agent-guide.md', '?example']) {
    expect(page.querySelector(`#root a[href$="${path}"]`)).toBeTruthy();
  }
  const metadata = JSON.parse(page.querySelector('script[type="application/ld+json"]')!.textContent);
  expect(metadata).toMatchObject({ '@type': 'WebApplication', url: 'https://recto.md/' });
  expect(page.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(metadata.url);
  expect(page.querySelector('meta[property="og:url"]')?.getAttribute('content')).toBe(metadata.url);
});

it('lists the public site and guide while keeping the sign-in callback out of search', async () => {
  expect(await read('public/robots.txt')).toContain('Sitemap: https://recto.md/sitemap.xml');
  const map = new DOMParser().parseFromString(await read('public/sitemap.xml'), 'application/xml');
  const urls = Array.from(map.querySelectorAll('loc'), (loc) => loc.textContent);
  expect(map.documentElement.namespaceURI).toBe('http://www.sitemaps.org/schemas/sitemap/0.9');
  const site = 'https://recto.md/';
  const expected = [site + 'agent-guide.md'];
  const files = await readdir(webFile('public/'), { recursive: true });
  for (const file of [
    'index.html',
    ...files.filter((name) => name.endsWith('.html')).map((name) => 'public/' + name),
  ]) {
    const page = new DOMParser().parseFromString(await read(file), 'text/html');
    if (page.querySelector('meta[name="robots"]')?.getAttribute('content')?.includes('noindex')) continue;
    const url = site + (file === 'index.html' ? '' : file.slice('public/'.length).replaceAll('\\', '/'));
    expected.push(url);
    expect(page.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(url);
    expect(page.querySelector('meta[property="og:url"]')?.getAttribute('content')).toBe(url);
    expect(page.title).toBeTruthy();
    expect(page.querySelector('meta[name="description"]')?.getAttribute('content')).toBeTruthy();
    expect(page.querySelector('h1')?.textContent).toBeTruthy();
  }
  expect(urls.sort()).toEqual(expected.sort());
  for (const filename of ['oauth-callback.html', 'github-callback.html']) {
    expect(urls).not.toContain('https://recto.md/' + filename);
    const callback = new DOMParser().parseFromString(await read('public/' + filename), 'text/html');
    expect(callback.querySelector('meta[name="robots"]')?.getAttribute('content')).toContain('noindex');
    expect(callback.querySelector('meta[name="referrer"]')?.getAttribute('content')).toBe('no-referrer');
  }
});
