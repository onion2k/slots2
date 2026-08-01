import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync, brotliCompressSync, constants } from 'node:zlib';
import { defineConfig } from 'vite';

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
  build: {
    target: 'esnext',
    rollupOptions: {
      input: { main: 'index.html', prototype: 'prototype.html' },
    },
  },
});
