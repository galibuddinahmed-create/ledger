import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Production builds load from file://, so assets use relative paths and a strict CSP is added.
const csp = "default-src 'self'; img-src 'self' data: blob: ledger:; style-src 'self' 'unsafe-inline'; script-src 'self'; font-src 'self' data:; connect-src 'self' ledger:";

export default defineConfig(({ command }) => ({
  base: './',
  plugins: [react(), {
    name: 'csp',
    transformIndexHtml: html => (command === 'build' ? html.replace('<head>', `<head>\n<meta http-equiv="Content-Security-Policy" content="${csp}">`) : html),
  }],
  server: { port: 5173, strictPort: true },
  build: { outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 2000 },
}));
