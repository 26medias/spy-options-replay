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
