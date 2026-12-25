import tailwindcss from '@tailwindcss/postcss';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { packagedFrameGrain } from './tools/frame-grain';

const projectRoot = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: path.join(projectRoot, 'desktop'),
  base: './',
  publicDir: path.join(projectRoot, 'public'),
  css: { postcss: { plugins: [tailwindcss()] } },
  plugins: [react(), packagedFrameGrain()],
  optimizeDeps: { include: ['codemirror', '@codemirror/lang-markdown', '@codemirror/state', '@codemirror/commands', '@codemirror/view', '@codemirror/search', 'highlight.js/lib/common', 'markdown-it-footnote', 'mermaid'] },
  resolve: { alias: { '@': projectRoot } },
  build: {
    outDir: path.join(projectRoot, 'desktop-dist'),
    emptyOutDir: true,
  },
});
