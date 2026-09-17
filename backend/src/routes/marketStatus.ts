import { Hono } from 'hono';
import { massive } from '../massive.js';

export const marketStatus = new Hono();

export type MarketStatus = {
    market: string;
    earlyHours: boolean;
    afterHours: boolean;
    serverTime: string;
};

/**
 * The same upstream call `/quotes` already makes, exposed on its own path.
 *
 * It exists because market status used to reach the frontend ONLY as a field on
 * a `/quotes` response, and that poll is gated on the user's auto-refresh toggle,
 * on a watchlist panel being open, and on at least one symbol being selected —
 * so a tab that only wants to know whether the market is open would sit on its
 * seeded 'closed' indefinitely and refresh at the overnight cadence at 10am.
 * Live refresh needs the answer without wanting any quotes, so it asks here.
 *
 * Deliberately uncached and unbatched: it is one small call and it gates the
 * cadence of everything else.
 */
marketStatus.get('/', async (c) => {
    const status = await massive('/v1/marketstatus/now', {}) as unknown as MarketStatus;
    return c.json({
        market: status.market,
        earlyHours: status.earlyHours,
        afterHours: status.afterHours,
        serverTime: status.serverTime,
    });
});
