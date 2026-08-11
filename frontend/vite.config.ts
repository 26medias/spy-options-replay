/// <reference types="vitest" />
import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

export default defineConfig({
    plugins: [vue()],
    server: {
        port: 5173,
        strictPort: true,
    },
    build: {
        // WebKitGTK 4.1 lags Chromium; the default esbuild target can emit syntax
        // it rejects, which shows up as a blank window rather than an error.
        target: 'safari13',
    },
    test: {
        // jsdom, not node: useDesktop's browser-fallback store and useTabs are
        // localStorage-backed, and Node does not expose localStorage.
        environment: 'jsdom',
        include: ['src/**/*.test.ts'],
    },
});
