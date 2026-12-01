import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Relative base so the built bundle works behind the FastAPI proxy at any path.
export default defineConfig({
  base: './',
  plugins: [react()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
  server: {
    // Dev only: proxy the engine so `npm run dev` can talk to a real dongle.
    proxy: {
      '/pb': {
        target: 'http://127.0.0.1:8080',
        rewrite: (p) => p.replace(/^\/pb/, ''),
        changeOrigin: true,
      },
    },
  },
});