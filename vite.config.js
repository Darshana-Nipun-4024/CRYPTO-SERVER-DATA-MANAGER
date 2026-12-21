import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    host: '0.0.0.0',
    allowedHosts: true,
    proxy: {
      '/api/v1': { target: 'http://127.0.0.1:8000', changeOrigin: false, ws: true },
      '/api': { target: 'http://127.0.0.1:3001', changeOrigin: false, ws: true }
    }
  },
  preview: {
    host: '0.0.0.0',
    allowedHosts: true
  }
});
