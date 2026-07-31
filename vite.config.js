import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { gzipSync, brotliCompressSync, constants } from 'node:zlib';
import { defineConfig } from 'vite';

const require = createRequire(import.meta.url);

/**
 * Emit .gz and .br next to every text asset.
 *
 * The bundle is ~620 kB raw but ~130 kB brotli, so whether the host negotiates
 * compression is worth far more than any amount of code trimming. Precompressing
 * at build time lets a static host serve it with `brotli_static` / `gzip_static`
 * (nginx) or equivalent, without recompressing on every request. Uses node's own
 * zlib, so it adds no dependency.
 */
function precompress() {
  const COMPRESSIBLE = /\.(js|css|html|svg|json)$/;
  return {
    name: 'precompress',
    apply: 'build',
    // writeBundle, not generateBundle: Vite finalises CSS after generateBundle,
    // so compressing the in-memory asset there produces files that do not match
    // what is actually served. Read back from disk instead.
    writeBundle(options, bundle) {
      const dir = options.dir ?? 'dist';
      for (const fileName of Object.keys(bundle)) {
        if (!COMPRESSIBLE.test(fileName)) continue;
        const path = join(dir, fileName);
        if (!existsSync(path)) continue;
        const buf = readFileSync(path);
        if (buf.length < 1024) continue;

        writeFileSync(`${path}.gz`, gzipSync(buf, { level: 9 }));
        writeFileSync(`${path}.br`, brotliCompressSync(buf, {
          params: {
            [constants.BROTLI_PARAM_QUALITY]: 11,
            [constants.BROTLI_PARAM_SIZE_HINT]: buf.length,
          },
        }));
      }
    },
  };
}

export default defineConfig({
  plugins: [precompress()],
  resolve: {
    // three's package entry is a prebundled single file; its `src` entry is the
    // same code as a real module graph, which shakes slightly better and lets
    // the bundle analyser attribute bytes per subsystem. Exact match only, so
    // `three/addons/*` still resolves normally.
    alias: [{ find: /^three$/, replacement: require.resolve('three/src/Three.js') }],
  },
  build: {
    target: 'esnext',
    // The OGL spike builds as a second entry so its bundle can be measured
    // against the three.js one in the same run.
    // three barely changes between deploys while the game code changes often, so
    // splitting it out means shipping a game fix does not invalidate ~500 kB of
    // already-cached vendor code.
    rollupOptions: {
      input: { main: 'index.html', prototype: 'prototype.html' },
      output: {
        manualChunks(id) {
          if (id.includes('/three/')) return 'three';
          return undefined;
        },
      },
    },
  },
});
