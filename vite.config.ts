import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

function precacheServiceWorkerPlugin(): Plugin {
  return {
    name: 'sanchaya-precache-sw',
    apply: 'build',
    closeBundle() {
      const distDir = path.resolve(process.cwd(), 'dist');
      const swPath = path.join(distDir, 'sw.js');
      if (!fs.existsSync(swPath)) return;

      const assets = new Set<string>(['./', './index.html', './manifest.webmanifest']);
      const walk = (dir: string) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            walk(full);
            continue;
          }
          const rel = './' + path.relative(distDir, full).split(path.sep).join('/');
          if (rel === './sw.js' || rel === './oauth-bridge.html') continue;
          if (/\.(?:html|js|mjs|css|svg|png|webmanifest|woff2?)$/i.test(rel)) {
            assets.add(rel);
          }
        }
      };
      walk(distDir);

      const swSrc = fs.readFileSync(swPath, 'utf8');
      const precacheList = JSON.stringify(Array.from(assets).sort());
      const patched = swSrc.replace('/*__PRECACHE_ASSETS__*/[]', precacheList);
      fs.writeFileSync(swPath, patched, 'utf8');
      console.log(`[sanchaya-precache-sw] Injected ${assets.size} offline shell assets into dist/sw.js`);
    },
  };
}

export default defineConfig({
  plugins: [react(), precacheServiceWorkerPlugin()],
  base: './',
  resolve: {
    alias: [
      {
        find: /^pdfjs-dist\/build\/pdf\.worker\.min\.mjs(\?.*)?$/,
        replacement: 'pdfjs-dist/legacy/build/pdf.worker.min.mjs$1',
      },
      {
        find: /^pdfjs-dist$/,
        replacement: 'pdfjs-dist/legacy/build/pdf.mjs',
      },
    ],
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
  },
  optimizeDeps: {
    exclude: ['pdfjs-dist'],
  },
});
