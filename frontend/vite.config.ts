/// <reference types="vitest" />
import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

export default defineConfig({
    plugins: [vue()],
    server: {
        port: 5173,
    },
    test: {
        // Pure-TS tests only — no JSDOM environment needed.
        environment: 'node',
        include: ['src/**/*.test.ts'],
    },
});
