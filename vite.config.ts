import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  build: {
    target: 'es2022',
    outDir: 'dist',
    sourcemap: false,
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'three', test: /node_modules[\\/]three/ },
            { name: 'mediapipe', test: /node_modules[\\/]@mediapipe[\\/]tasks-vision/ },
          ],
        },
      },
    },
  },
  server: {
    port: 5173,
    open: false,
  },
});
