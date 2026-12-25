import { execFileSync } from 'node:child_process';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { offlineServiceWorker } from './vite-plugin-offline.js';

const pandocWasmAsAsset = {
  name: 'pandoc-wasm-as-asset',
  enforce: 'pre' as const,
  transform(code: string, id: string) {
    if (!id.includes('/pandoc-wasm/') || !id.endsWith('/src/index.browser.js')) return undefined;
    return code.replace('import("./pandoc.wasm")', 'import("./pandoc.wasm?url")');
  },
};

export default defineConfig(({ command }) => {
  const timestamp = new Date().toISOString();
  let commit = process.env.GITHUB_SHA?.trim().slice(0, 7);
  if (!commit) {
    try {
      commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
    } catch {
      /* Source archives can be built without Git metadata. */
    }
  }
  const build = {
    date: command === 'serve' ? 'dev' : timestamp.slice(0, 10),
    timestamp,
    ...(commit ? { commit } : {}),
  };
  // Local testing only. Match the production same-origin path and keep Worker secrets out of Vite.
  const proxy = {
    ...(process.env.RECTO_LOCAL_GITHUB_OAUTH === '1' && { '^/api/github-oauth$': 'http://127.0.0.1:8787' }),
    ...(process.env.RECTO_LOCAL_PAIRING === '1' && {
      '^/api/pair(?:[?]|$)': { target: 'ws://127.0.0.1:8789', ws: true, changeOrigin: false },
    }),
  };
  return {
    preview: { proxy },
    server: {
      proxy,
      // Extend Vite's default exclusions to cover Wrangler's local secrets and generated files.
      fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '.dev.vars', '.dev.vars.*', '**/.wrangler/**'] },
    },
    define: { __RECTO_BUILD__: JSON.stringify(build) },
    plugins: [
      pandocWasmAsAsset,
      react(),
      offlineServiceWorker(),
      {
        name: 'recto-build-meta',
        transformIndexHtml: () => [
          {
            tag: 'meta',
            attrs: {
              name: 'recto-build',
              content: [build.date, build.timestamp, commit].filter(Boolean).join(' · '),
            },
            injectTo: 'head' as const,
          },
        ],
      },
    ],
    base: './',
    assetsInclude: ['**/*.wasm'],
    build: {
      target: 'es2022',
      assetsInlineLimit: 0,
      rollupOptions: {
        input: { index: 'index.html', join: 'join.html', follow: 'follow.html' },
        output: {
          manualChunks(id: string) {
            if (/\/node_modules\/(?:react|react-dom|scheduler)\//.test(id)) return 'react';
            if (/\/node_modules\/@codemirror\/(?:state|view)\//.test(id)) return 'codemirror-core';
            if (/\/node_modules\/(?:@codemirror|@lezer)\//.test(id)) return 'codemirror';
            if (id.includes('/node_modules/katex/')) return 'katex';
            if (id.includes('/node_modules/yaml/')) return 'yaml';
            if (id.includes('/node_modules/dompurify/')) return 'dompurify';
            return undefined;
          },
        },
      },
    },
    worker: { format: 'es' },
  };
});
