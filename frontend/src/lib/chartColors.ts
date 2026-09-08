/**
 * Every candlestick pane in the app, on both bases.
 *
 * The aggregate pane used to be drawn in a muted blue/violet so an index would
 * read as context beside the symbol rather than as a second instrument. It made
 * hue carry "which pane is this" when a candle body already means "did this
 * close above or below its open", and the two readings fought: a falling index
 * came out violet, which is not a colour anyone reads as down.
 */
export const CANDLE_COLORS = {
    upColor: '#22c55e', downColor: '#ef4444',
    wickUpColor: '#22c55e', wickDownColor: '#ef4444',
};
