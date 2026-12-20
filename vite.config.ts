import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

function stampServiceWorkerPlugin(): Plugin {
  return {
    name: 'meridian-stamp-sw',
    apply: 'build',
    closeBundle() {
      const swPath = path.resolve(rootDir, 'dist/client/sw.js');
      if (!fs.existsSync(swPath)) {
        return;
      }
      const buildStamp = new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14);
      const nextCacheName = `meridian-static-${buildStamp}`;
      const raw = fs.readFileSync(swPath, 'utf8');
      const updated = raw.replace(
        /const CACHE_NAME = 'meridian-static-[^']*';/,
        `const CACHE_NAME = '${nextCacheName}';`,
      );
      if (updated !== raw) {
        fs.writeFileSync(swPath, updated, 'utf8');
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), stampServiceWorkerPlugin()],
  root: path.resolve(rootDir, 'client'),
  resolve: {
    alias: {
      '@shared': path.resolve(rootDir, 'shared/src'),
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3001',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: '../dist/client',
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (id.includes('/d3-') || id.includes('victory-vendor')) {
            return 'vendor-d3';
          }
          if (id.includes('recharts')) {
            return 'vendor-charts';
          }
          if (
            id.includes('/react/') ||
            id.includes('/react-dom/') ||
            id.includes('/react-router') ||
            id.includes('/scheduler/')
          ) {
            return 'vendor-react';
          }
          if (id.includes('/lucide-react/')) {
            return 'vendor-icons';
          }
          return undefined;
        },
      },
    },
  },
});
