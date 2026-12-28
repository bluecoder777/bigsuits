import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig, type Plugin } from 'vite';

// pdf.js fetches these at runtime for some PDFs (Asian text, non-embedded
// fonts, JPEG 2000 scans). Serve our own copies so nothing comes from a CDN.
const { version } = JSON.parse(readFileSync('node_modules/pdfjs-dist/package.json', 'utf8'));
const stamp = 'public/pdfjs/version.txt';
if (!existsSync(stamp) || readFileSync(stamp, 'utf8') !== version) {
  for (const dir of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
    cpSync(`node_modules/pdfjs-dist/${dir}`, `public/pdfjs/${dir}`, { recursive: true });
  }
  writeFileSync(stamp, version);
}

// The privacy promise, enforced by the browser: the built page may only talk
// to the site it was loaded from, so no code in it can send a file elsewhere.
const CSP = [
  "default-src 'none'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self' blob:",
  "connect-src 'self'",
  "img-src 'self' blob: data:",
  "font-src 'self' data:",
  "style-src 'self' 'unsafe-inline'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

const csp: Plugin = {
  name: 'csp',
  apply: 'build',
  transformIndexHtml: () => [
    {
      tag: 'meta',
      attrs: { 'http-equiv': 'Content-Security-Policy', content: CSP },
      injectTo: 'head-prepend',
    },
  ],
};

export default defineConfig({
  base: './',
  plugins: [svelte(), csp],
  worker: { format: 'es' },
});
