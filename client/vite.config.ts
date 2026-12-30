import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function copySpessaSynthWorklet(): Plugin {
  const copyFile = () => {
    const candidates = [
      path.resolve(__dirname, '../node_modules/spessasynth_lib/dist/spessasynth_processor.min.js'),
      path.resolve(__dirname, 'node_modules/spessasynth_lib/dist/spessasynth_processor.min.js'),
      path.resolve(__dirname, '../node_modules/spessasynth_lib/synthetizer/worklet_system/spessasynth_processor.min.js'),
    ];
    const src = candidates.find((p) => fs.existsSync(p));
    if (!src) return;
    const publicDir = path.resolve(__dirname, 'public');
    fs.mkdirSync(publicDir, { recursive: true });
    const dest = path.join(publicDir, 'spessasynth_processor.min.js');
    fs.copyFileSync(src, dest);
  };

  return {
    name: 'copy-spessasynth-worklet',
    buildStart() {
      copyFile();
    },
    configureServer() {
      copyFile();
    },
  };
}

export default defineConfig({
  plugins: [react(), copySpessaSynthWorklet()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3000',
        changeOrigin: true,
      },
      '/soundfonts': {
        target: 'http://127.0.0.1:3000',
        changeOrigin: true,
      },
      '/ws': {
        target: 'ws://127.0.0.1:3000',
        ws: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
  },
});
