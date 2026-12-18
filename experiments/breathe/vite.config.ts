/**
 * Copyright (c) Meta Platforms, Inc. and affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import { iwsdkDev } from '@iwsdk/vite-plugin-dev';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';

/**
 * Dev-server endpoint for breath recordings (like a tiny Flask route):
 *   POST /__breathe/rec   {session, from, meta, rows} -> appends to recordings/<session>.json
 *   GET  /__breathe/rec   -> list of recordings
 *   GET  /__breathe/rec/<name> -> the recording (for ?breath=replay:<name>)
 */
function breathRecordings(): Plugin {
  const dir = path.resolve(__dirname, 'recordings');
  return {
    name: 'breathe-recordings',
    configureServer(server) {
      server.middlewares.use('/__breathe/rec', (req, res) => {
        if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
        const name = decodeURIComponent((req.url ?? '/').slice(1)).replace(/[^\w.-]/g, '');
        if (req.method === 'GET') {
          res.setHeader('content-type', 'application/json');
          if (!name) {
            res.end(JSON.stringify(readdirSync(dir).filter((f) => f.endsWith('.json'))));
            return;
          }
          const f = path.join(dir, name.endsWith('.json') ? name : `${name}.json`);
          if (!existsSync(f)) { res.statusCode = 404; res.end('{}'); return; }
          res.end(readFileSync(f));
          return;
        }
        if (req.method !== 'POST') { res.statusCode = 405; res.end(); return; }
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => {
          try {
            const { session, from, meta, rows } = JSON.parse(body);
            const f = path.join(dir, `${String(session).replace(/[^\w-]/g, '')}.json`);
            const rec = existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : { version: 1, startedAt: session, samples: [] };
            rec.samples.length = Math.min(rec.samples.length, from);
            rec.samples.push(...rows);
            rec.meta = meta;
            rec.userAgent = meta?.userAgent ?? '';
            writeFileSync(f, JSON.stringify(rec));
            res.end('{"ok":true}');
          } catch (e) {
            res.statusCode = 400;
            res.end(String(e));
          }
        });
      });
    },
  };
}

export default defineConfig({
  plugins: [iwsdkDev(), breathRecordings()],
  server: { host: '0.0.0.0', port: 8085, open: false, watch: { ignored: ['**/recordings/**'] } },
  build: {
    outDir: 'dist',
    sourcemap: process.env.NODE_ENV !== 'production',
    target: 'esnext',
    rollupOptions: { input: './index.html' },
  },
  esbuild: { target: 'esnext' },
  // @drawcall/uikitml otherwise pulls a second three/@pmndrs/uikit graph
  // (its own three vs the app's super-three alias). Duplicate Component classes break
  // instanceof checks → "Only pmndrs/uikit components can be added as children".
  resolve: {
    dedupe: [
      'three',
      '@pmndrs/uikit',
      '@pmndrs/uikit-horizon',
      '@pmndrs/uikit-lucide',
    ],
  },
  optimizeDeps: {
    exclude: ['@babylonjs/havok'],
    include: [
      'three',
      '@pmndrs/uikit',
      '@pmndrs/uikit-horizon',
      '@pmndrs/uikit-lucide',
      '@drawcall/uikitml',
    ],
    esbuildOptions: { target: 'esnext' },
  },
  publicDir: 'public',
  base: './',
});
