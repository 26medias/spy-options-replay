import { describe, expect, it } from 'vitest';
import { chartPaneLayout } from './chartPanes';

describe('chartPaneLayout', () => {
	it('keeps option below SPY, volume, and MarketCycle panes when all plots are visible', () => {
		expect(chartPaneLayout({ showPrice: true, showVolume: true, showMc: true, showOption: true })).toEqual({
			spy: 0,
			volume: 1,
			mcFast: 2,
			mcMid: 3,
			mcSlow: 4,
			option: 5,
		});
	});

	it('compacts panes when SPY is hidden so re-enabling cannot share an MC scale', () => {
		expect(chartPaneLayout({ showPrice: false, showVolume: true, showMc: true, showOption: true })).toEqual({
			spy: null,
			volume: 0,
			mcFast: 1,
			mcMid: 2,
			mcSlow: 3,
			option: 4,
		});
	});

	it('moves option below SPY when MarketCycle panes are hidden', () => {
		expect(chartPaneLayout({ showPrice: true, showVolume: false, showMc: false, showOption: true })).toEqual({
			spy: 0,
			volume: null,
			mcFast: null,
			mcMid: null,
			mcSlow: null,
			option: 1,
		});
	});

	it('places volume directly after SPY and before MC panes', () => {
		expect(chartPaneLayout({ showPrice: true, showVolume: true, showMc: true, showOption: false })).toEqual({
			spy: 0,
			volume: 1,
			mcFast: 2,
			mcMid: 3,
			mcSlow: 4,
			option: null,
		});
	});

	it('volume is null when showVolume is false', () => {
		expect(chartPaneLayout({ showPrice: true, showVolume: false, showMc: false, showOption: false })).toEqual({
			spy: 0,
			volume: null,
			mcFast: null,
			mcMid: null,
			mcSlow: null,
			option: null,
		});
	});

	it('volume gets pane 0 when spy is hidden and volume is the only visible pane', () => {
		expect(chartPaneLayout({ showPrice: false, showVolume: true, showMc: false, showOption: false })).toEqual({
			spy: null,
			volume: 0,
			mcFast: null,
			mcMid: null,
			mcSlow: null,
			option: null,
		});
	});
});

import { comparePaneLayout } from './chartPanes';

describe('comparePaneLayout', () => {
	it('numbers all four panes in order when everything is shown', () => {
		expect(comparePaneLayout({
			showSymbolPrice: true, showIndexPrice: true, showSymbolMc: true, showIndexMc: true,
			showOption: false,
		})).toEqual({ symbolPrice: 0, indexPrice: 1, symbolMc: 2, indexMc: 3, option: null });
	});
	it('renumbers the survivors rather than leaving a gap', () => {
		expect(comparePaneLayout({
			showSymbolPrice: false, showIndexPrice: true, showSymbolMc: false, showIndexMc: true,
			showOption: false,
		})).toEqual({ symbolPrice: null, indexPrice: 0, symbolMc: null, indexMc: 1, option: null });
	});
	it('nulls everything when all four are hidden', () => {
		expect(comparePaneLayout({
			showSymbolPrice: false, showIndexPrice: false, showSymbolMc: false, showIndexMc: false,
			showOption: false,
		})).toEqual({ symbolPrice: null, indexPrice: null, symbolMc: null, indexMc: null, option: null });
	});
	it('allocates the option pane last, and renumbers when earlier panes are off', () => {
		expect(comparePaneLayout({
			showSymbolPrice: true, showIndexPrice: true, showSymbolMc: true,
			showIndexMc: true, showOption: true,
		})).toEqual({ symbolPrice: 0, indexPrice: 1, symbolMc: 2, indexMc: 3, option: 4 });

		expect(comparePaneLayout({
			showSymbolPrice: true, showIndexPrice: false, showSymbolMc: false,
			showIndexMc: false, showOption: true,
		})).toEqual({ symbolPrice: 0, indexPrice: null, symbolMc: null, indexMc: null, option: 1 });
	});
});

import { paneTops } from './chartPanes';

describe('paneTops', () => {
	/** Mirrors lightweight-charts: panes() reads the model, paneSize() the widget. */
	function chartWith(heights: (number | 'missing')[], modelPanes = heights.length) {
		return {
			panes: () => new Array(modelPanes).fill(null),
			paneSize: (i: number) => {
				const h = heights[i];
				// ensureDefined()'s message, verbatim, so the test fails the same way.
				if (h === undefined || h === 'missing') throw new Error('Value is undefined');
				return { height: h };
			},
		};
	}

	it('accumulates each pane top and appends the total', () => {
		expect(paneTops(chartWith([100, 50, 25]), 1)).toEqual([0, 101, 152, 178]);
	});

	it('returns [0] for a chart with no panes', () => {
		expect(paneTops(chartWith([]), 1)).toEqual([0]);
	});

	it('returns null when a pane the model reports has no widget yet', () => {
		// The real failure: panes() already counts the pane added this tick, but
		// its widget appears only on the next draw. Without the guard this throws
		// out of a mounted hook and stalls Vue's flush queue for the whole app.
		expect(paneTops(chartWith([100, 50], 3), 1)).toBeNull();
	});
});
