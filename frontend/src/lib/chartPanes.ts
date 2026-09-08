export interface ChartPaneVisibility {
	showPrice:    boolean;
	showVolume: boolean;
	showMc:     boolean;
	showOption: boolean;
}

export interface ChartPaneLayout {
	spy:    number | null;
	volume: number | null;
	mcFast: number | null;
	mcMid:  number | null;
	mcSlow: number | null;
	option: number | null;
}

export function chartPaneLayout(visibility: ChartPaneVisibility): ChartPaneLayout {
	let nextPane = 0;

	const spy    = visibility.showPrice    ? nextPane++ : null;
	const volume = visibility.showVolume ? nextPane++ : null;
	const mcFast = visibility.showMc     ? nextPane++ : null;
	const mcMid  = visibility.showMc     ? nextPane++ : null;
	const mcSlow = visibility.showMc     ? nextPane++ : null;
	const option = visibility.showOption ? nextPane++ : null;

	return { spy, volume, mcFast, mcMid, mcSlow, option };
}

export interface ComparePaneVisibility {
	showSymbolPrice: boolean;
	showIndexPrice:  boolean;
	showSymbolMc:    boolean;
	showIndexMc:     boolean;
	showOption:      boolean;
}

export interface ComparePaneLayout {
	symbolPrice: number | null;
	indexPrice:  number | null;
	symbolMc:    number | null;
	indexMc:     number | null;
	option:      number | null;
}

export function comparePaneLayout(visibility: ComparePaneVisibility): ComparePaneLayout {
	let nextPane = 0;

	const symbolPrice = visibility.showSymbolPrice ? nextPane++ : null;
	const indexPrice  = visibility.showIndexPrice  ? nextPane++ : null;
	const symbolMc    = visibility.showSymbolMc    ? nextPane++ : null;
	const indexMc     = visibility.showIndexMc     ? nextPane++ : null;
	const option      = visibility.showOption      ? nextPane++ : null;

	return { symbolPrice, indexPrice, symbolMc, indexMc, option };
}

/** The slice of `IChartApi` that paneTops needs, so it is testable without a chart. */
export interface PaneGeometrySource {
	panes(): unknown[];
	paneSize(index: number): { height: number };
}

/**
 * Cumulative top offset of every pane, or `null` when the geometry is not ready
 * yet. The returned array has `panes().length + 1` entries: the top of each pane,
 * followed by the total height after the last one.
 *
 * `panes()` reads the chart MODEL, but `paneSize()` reads the pane WIDGET, which
 * is not created until the chart's next draw. In the frame a pane is added the
 * two disagree and `paneSize()` throws "Value is undefined". Thrown from a
 * mounted hook, that exception escapes into Vue's scheduler and stalls the flush
 * queue — every component in the app stops re-rendering, not just this chart —
 * so it is caught here and the caller retries on the next frame.
 */
export function paneTops(chart: PaneGeometrySource, separatorHeight: number): number[] | null {
	const tops: number[] = [];
	let top = 0;
	const count = chart.panes().length;
	for (let i = 0; i < count; i += 1) {
		tops.push(top);
		let height: number;
		try {
			height = chart.paneSize(i).height;
		} catch {
			return null;
		}
		top += height + separatorHeight;
	}
	tops.push(top);
	return tops;
}
