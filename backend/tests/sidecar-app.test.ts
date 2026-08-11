import { describe, it, expect } from 'vitest';
import { app } from '../src/app.js';

describe('sidecar app shape', () => {
    it('no longer serves /watchlists', async () => {
        const res = await app.request('/watchlists');
        expect(res.status).toBe(404);
    });

    it('answers the health probe', async () => {
        const res = await app.request('/');
        expect(res.status).toBe(200);
        expect(await res.text()).toBe('findata-api ok');
    });

    it('sends CORS headers for the Tauri webview origin', async () => {
        const res = await app.request('/', {
            headers: { Origin: 'tauri://localhost' },
        });
        expect(res.headers.get('access-control-allow-origin')).toBe('tauri://localhost');
    });
});
