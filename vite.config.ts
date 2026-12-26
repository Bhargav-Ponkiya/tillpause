import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';

interface Vercel {
  headers: { source: string; headers: { key: string; value: string }[] }[];
}
const { headers } = JSON.parse(readFileSync(new URL('vercel.json', import.meta.url), 'utf8')) as Vercel;
/** The preview sends the same security headers as the live page, so the browser tests notice anything they block. */
const live = Object.fromEntries(headers.find((h) => h.source === '/(.*)')!.headers.map((h) => [h.key, h.value]));

/** The public page: static files only. It has no server and calls no model. */
export default defineConfig({
  root: 'site',
  build: { outDir: '../dist', emptyOutDir: true },
  server: { port: 4305, strictPort: true },
  preview: { port: 4306, strictPort: true, headers: live },
});
