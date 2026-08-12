// Gradient: green → blue → red, anchored at v=10 (low), v=50 (mid), v=90 (high).
// Shared by ChartStack (replay) and CompareChart (watchlist) so the two cannot drift.
const C_LOW:  readonly [number, number, number] = [49, 206, 83];
const C_MID:  readonly [number, number, number] = [38, 92, 153];
const C_HIGH: readonly [number, number, number] = [235, 51, 51];

function lerpColor(
    a: readonly [number, number, number],
    b: readonly [number, number, number],
    t: number,
): string {
    const r = Math.round(a[0] + (b[0] - a[0]) * t);
    const g = Math.round(a[1] + (b[1] - a[1]) * t);
    const bl = Math.round(a[2] + (b[2] - a[2]) * t);
    return `rgb(${r},${g},${bl})`;
}

export function gradientColor(v: number): string {
    if (v <= 10) return `rgb(${C_LOW[0]},${C_LOW[1]},${C_LOW[2]})`;
    if (v >= 90) return `rgb(${C_HIGH[0]},${C_HIGH[1]},${C_HIGH[2]})`;
    if (v <= 50) return lerpColor(C_LOW, C_MID, (v - 10) / 40);
    return lerpColor(C_MID, C_HIGH, (v - 50) / 40);
}
