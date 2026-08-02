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

/**
 * Fold the stylesheet into the document.
 *
 * The whole sheet is ~3 kB gzipped, so as bytes it is noise - but as a `<link>`
 * it is a render-blocking request, and on a cold connection that is a round trip
 * the page cannot paint through. Inlining costs nothing measurable locally and
 * removes one blocking hop everywhere else.
 */
function inlineCss() {
  return {
    name: 'inline-css',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const sheets = Object.values(bundle).filter((a) => a.type === 'asset' && a.fileName.endsWith('.css'));
      if (!sheets.length) return;
      const html = Object.values(bundle).find((a) => a.fileName.endsWith('.html'));
      if (!html) return;

      let source = html.source;
      for (const sheet of sheets) {
        source = source.replace(
          new RegExp(`\\s*<link[^>]+href="[^"]*${sheet.fileName.split('/').pop()}"[^>]*>`),
          `\n    <style>${sheet.source}</style>`,
        );
        delete bundle[sheet.fileName];
      }
      html.source = source;
    },
  };
}

export default defineConfig({
  plugins: [inlineCss(), precompress()],
  build: {
    target: 'esnext',
    // One stylesheet to fold in rather than one per chunk.
    cssCodeSplit: false,
  },
});
