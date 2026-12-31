import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/** The text font is named inside the CSS: with this the browser asks for it at the same time, not after. */
const preloadFont = (): Plugin => ({
  name: 'preload-font',
  transformIndexHtml: {
    order: 'post',
    handler(_html, { bundle }) {
      const file = Object.keys(bundle ?? {}).find((f) => /archivo-latin-wdth-normal-.*\.woff2$/.test(f));
      if (!bundle) return [];
      if (!file) throw new Error('The font to preload is not in the build');
      const attrs = { rel: 'preload', as: 'font', type: 'font/woff2', href: `/${file}`, crossorigin: '' };
      return [{ tag: 'link', attrs, injectTo: 'head' }];
    },
  },
});

// In development the API runs on :8080; Vite forwards it so everything is same-origin (cookies and CSRF).
export default defineConfig({
  plugins: [react(), preloadFont()],
  server: { port: 5173, proxy: { '/api': { target: 'http://localhost:8080', changeOrigin: false } } },
  build: { outDir: 'dist', sourcemap: true },
});
