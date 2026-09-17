import { describe, it, expect, beforeEach, vi } from 'vitest';
import { app } from '../src/app.js';

const STATUS = {
    market: 'open',
    earlyHours: false,
    afterHours: false,
    serverTime: '2026-09-07T10:31:04-04:00',
};

describe('/market-status', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        process.env.MASSIVE_API_KEY = 'test-key';
    });

    it('returns the upstream market status', async () => {
        // An implementation, not mockResolvedValue: a Response body reads once,
        // so a shared Response throws "Body is unusable" on a second read.
        const spy = vi.spyOn(global, 'fetch').mockImplementation(
            async () => new Response(JSON.stringify(STATUS), { status: 200 }),
        );

        const res = await app.request('/market-status');
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual(STATUS);

        // The whole point of the route: it asks upstream directly rather than
        // arriving as a side effect of a /quotes poll that may be switched off.
        expect(String(spy.mock.calls[0][0])).toContain('/v1/marketstatus/now');
    });

    it('does NOT require any symbols', async () => {
        // useWatchlists.refresh() returns early on an empty symbol union BEFORE
        // it writes `market`, which is why market status went stale whenever no
        // watchlist symbols were selected. This route must have no such gate.
        vi.spyOn(global, 'fetch').mockImplementation(
            async () => new Response(JSON.stringify(STATUS), { status: 200 }),
        );
        const res = await app.request('/market-status');
        expect(res.status).toBe(200);
        expect((await res.json()).market).toBe('open');
    });

    it('surfaces an upstream failure rather than reporting a closed market', async () => {
        // Reporting "closed" on a failed lookup would silently halve the live
        // cadence for a whole session; the frontend needs to see the failure so
        // it can keep its last known status.
        vi.spyOn(global, 'fetch').mockImplementation(
            async () => new Response('upstream boom', { status: 502 }),
        );
        const res = await app.request('/market-status');
        expect(res.status).toBe(502);
        // 15s, not the 5s default: massive() retries 5xx four times with
        // exponential backoff (~4.8s), which is the behaviour under test. The
        // default fits it in isolation and not under parallel load.
    }, 15_000);
});
