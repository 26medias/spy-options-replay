/**
 * MarketCycle indicator — TS port of `ress/marketcycle.py`.
 *
 * All functions are pure: input `number[]` (NaN allowed), output `number[]`
 * of the same length with NaN where the value cannot be computed yet.
 */

export function rollingMin(xs: number[], period: number): number[] {
    const out = new Array<number>(xs.length).fill(NaN);
    for (let i = period - 1; i < xs.length; i++) {
        let m = Infinity;
        let hasNaN = false;
        for (let j = i - period + 1; j <= i; j++) {
            const x = xs[j];
            if (Number.isNaN(x)) { hasNaN = true; break; }
            if (x < m) m = x;
        }
        out[i] = hasNaN ? NaN : m;
    }
    return out;
}

export function rollingMax(xs: number[], period: number): number[] {
    const out = new Array<number>(xs.length).fill(NaN);
    for (let i = period - 1; i < xs.length; i++) {
        let m = -Infinity;
        let hasNaN = false;
        for (let j = i - period + 1; j <= i; j++) {
            const x = xs[j];
            if (Number.isNaN(x)) { hasNaN = true; break; }
            if (x > m) m = x;
        }
        out[i] = hasNaN ? NaN : m;
    }
    return out;
}

export function sma(xs: number[], period: number): number[] {
    const out = new Array<number>(xs.length).fill(NaN);
    for (let i = period - 1; i < xs.length; i++) {
        let s = 0;
        let hasNaN = false;
        for (let j = i - period + 1; j <= i; j++) {
            const x = xs[j];
            if (Number.isNaN(x)) { hasNaN = true; break; }
            s += x;
        }
        out[i] = hasNaN ? NaN : s / period;
    }
    return out;
}

/**
 * EWM mean matching `pandas.Series.ewm(span=N, adjust=True, ignore_na=False).mean()`.
 *
 * adjust=True: y[t] = sum_i w_i * x[i] / sum_i w_i, with w_i = (1-alpha)^(t-i).
 * ignore_na=False: NaN positions still consume a weight slot (numerator and
 * denominator are scaled by (1-alpha)) but contribute no value; output is NaN
 * at NaN positions and at any position before the first valid input.
 */
export function ewm(xs: number[], span: number): number[] {
    const alpha = 2 / (span + 1);
    const out = new Array<number>(xs.length).fill(NaN);
    let num = 0;
    let denom = 0;
    let started = false;
    for (let i = 0; i < xs.length; i++) {
        const x = xs[i];
        if (Number.isNaN(x)) {
            num *= 1 - alpha;
            denom *= 1 - alpha;
            // out[i] stays NaN
            continue;
        }
        num = num * (1 - alpha) + x;
        denom = denom * (1 - alpha) + 1;
        started = true;
        out[i] = started ? num / denom : NaN;
    }
    return out;
}

/**
 * RSI matching ress/marketcycle.py:HelperTA.RSI:
 *   delta = data.diff()
 *   up   = max(delta, 0); up   = ewm(span=period).mean()
 *   down = max(-delta, 0); down = ewm(span=period).mean()
 *   RSI  = 100 - 100 / (1 + up/down)
 */
export function rsi(xs: number[], period = 14): number[] {
    const n = xs.length;
    const up = new Array<number>(n).fill(NaN);
    const down = new Array<number>(n).fill(NaN);
    // delta[0] is NaN; from index 1 onward, delta = xs[i] - xs[i-1]
    for (let i = 1; i < n; i++) {
        const d = xs[i] - xs[i - 1];
        up[i] = d > 0 ? d : 0;
        down[i] = d < 0 ? -d : 0;
    }
    const rollUp = ewm(up, period);
    const rollDown = ewm(down, period);
    const out = new Array<number>(n).fill(NaN);
    for (let i = 0; i < n; i++) {
        const u = rollUp[i];
        const dn = rollDown[i];
        if (Number.isNaN(u) || Number.isNaN(dn)) continue;
        if (dn === 0) {
            out[i] = u === 0 ? 50 : 100;
            continue;
        }
        const rs = u / dn;
        out[i] = 100 - 100 / (1 + rs);
    }
    return out;
}

/**
 * Stochastic %K matching ress/marketcycle.py:HelperTA.Stochastic.
 *
 * 100 * (data - rollingMin(data, period)) / (rollingMax(data, period) - rollingMin(data, period))
 */
export function stochastic(xs: number[], period: number): number[] {
    const lo = rollingMin(xs, period);
    const hi = rollingMax(xs, period);
    const out = new Array<number>(xs.length).fill(NaN);
    for (let i = 0; i < xs.length; i++) {
        const lv = lo[i];
        const hv = hi[i];
        const x = xs[i];
        if (Number.isNaN(lv) || Number.isNaN(hv) || Number.isNaN(x)) continue;
        const range = hv - lv;
        if (range === 0) {
            out[i] = 50;
            continue;
        }
        out[i] = (100 * (x - lv)) / range;
    }
    return out;
}

/**
 * Donchian Channel Oscillator + smoothed copy.
 * Returns [DCO, sma(DCO, smaPeriod)].
 */
export function dco(
    xs: number[],
    donchianPeriod = 14,
    smaPeriod = 3,
): [number[], number[]] {
    const lo = rollingMin(xs, donchianPeriod);
    const hi = rollingMax(xs, donchianPeriod);
    const dcoVal = new Array<number>(xs.length).fill(NaN);
    for (let i = 0; i < xs.length; i++) {
        const lv = lo[i];
        const hv = hi[i];
        const x = xs[i];
        if (Number.isNaN(lv) || Number.isNaN(hv) || Number.isNaN(x)) continue;
        const range = hv - lv;
        if (range === 0) {
            dcoVal[i] = 50;
            continue;
        }
        dcoVal[i] = ((x - lv) / range) * 100;
    }
    return [dcoVal, sma(dcoVal, smaPeriod)];
}

/**
 * StockRSI = stochastic-of-RSI, smoothed K and D lines.
 * Matches ress/marketcycle.py:HelperTA.stockRSI.
 */
export function stockRSI(
    xs: number[],
    K = 5,
    D = 5,
    rsiPeriod = 20,
    stochPeriod = 3,
): [number[], number[]] {
    const r = rsi(xs, rsiPeriod);
    const stoch = stochastic(r, stochPeriod);
    const k = sma(stoch, K);
    const d = sma(k, D);
    return [k, d];
}

/**
 * MarketCycle indicator on an Open-only series.
 * Returns aggr ∈ [0, 100], NaN where any input is still in warmup.
 *
 * Mirrors MarketCycle.mc(a=14, b=20) in ress/marketcycle.py:
 *   weights: dco=1, rsi=0.5, srsi=1
 *   divisor: 2 * (1 + 0.5 + 1) = 5
 */
export function marketCycle(opens: number[], a = 14, b = 20): number[] {
    const [dcoVal, dcos] = dco(opens, a, 3);
    const rsiVal = rsi(opens, a);
    const rsiK = sma(rsiVal, 3);
    const [k, d] = stockRSI(opens, 5, 5, b, 3);

    const out = new Array<number>(opens.length).fill(NaN);
    for (let i = 0; i < opens.length; i++) {
        const dcoSum = dcoVal[i] + dcos[i];
        const rsiSum = rsiVal[i] + rsiK[i];
        const srsiSum = k[i] + d[i];
        if (
            Number.isNaN(dcoSum) ||
            Number.isNaN(rsiSum) ||
            Number.isNaN(srsiSum)
        ) {
            continue;
        }
        out[i] = (dcoSum * 1 + rsiSum * 0.5 + srsiSum * 1) / 5;
    }
    return out;
}
