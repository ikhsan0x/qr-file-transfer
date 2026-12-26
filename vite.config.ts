import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig, type Plugin } from 'vite';

/**
 * `connect-src 'self'` is the important part: the page can load its own files
 * but has no way to send anything to another server.
 */
const POLICY = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' blob: data:",
  "connect-src 'self'",
  "worker-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

/** Adds the content policy and a service worker that keeps the whole site offline. */
function staticSite(): Plugin {
  return {
    name: 'static-site',
    apply: 'build',
    transformIndexHtml: () => [
      { tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: POLICY }, injectTo: 'head-prepend' },
    ],
    generateBundle: {
      order: 'post',
      handler(_, bundle) {
        const files = new Map<string, string | Uint8Array>();
        for (const item of Object.values(bundle)) {
          files.set(item.fileName, item.type === 'chunk' ? item.code : item.source);
        }
        for (const name of readdirSync('public')) {
          if (!name.startsWith('_')) files.set(name, readFileSync(`public/${name}`));
        }
        const version = createHash('sha256');
        for (const [name, content] of [...files].sort(([a], [b]) => (a < b ? -1 : 1))) {
          version.update(name).update(content);
        }
        const names = [...files.keys()].filter((name) => name !== 'index.html').sort();
        const source = readFileSync('src/sw.js', 'utf8')
          .replace('__VERSION__', version.digest('hex').slice(0, 16))
          .replace('__FILES__', JSON.stringify(['./', ...names.map((name) => `./${name}`)]));
        this.emitFile({ type: 'asset', fileName: 'sw.js', source });
      },
    },
  };
}

export default defineConfig({
  // Relative addresses work at a domain root and under a path like GitHub Pages.
  base: './',
  plugins: [svelte(), staticSite()],
  worker: { format: 'es' },
  build: { target: 'es2023', assetsInlineLimit: 0, modulePreload: { polyfill: false } },
});
