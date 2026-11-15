import { defineConfig } from 'vite';
import path from 'path';

export default defineConfig({
  server: { port: 3001, host: '127.0.0.1' },
  publicDir: 'public',
  assetsInclude: ['**/*.wgsl', '**/*.ply'],
  resolve: {
    alias: { '@': path.resolve(__dirname, './src') },
  },
});
