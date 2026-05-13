import { describe, expect, it } from 'vitest';
import { chartPaneLayout } from './chartPanes';

describe('chartPaneLayout', () => {
	it('keeps option below SPY, volume, and MarketCycle panes when all plots are visible', () => {
		expect(chartPaneLayout({
			showSpy: true, showVolume: true, showMc: true, showOption: true, showOrderflow: false,
		})).toEqual({
			spy: 0, volume: 1, mcFast: 2, mcMid: 3, mcSlow: 4, option: 5, orderflow: null,
		});
	});

	it('compacts panes when SPY is hidden so re-enabling cannot share an MC scale', () => {
		expect(chartPaneLayout({
			showSpy: false, showVolume: true, showMc: true, showOption: true, showOrderflow: false,
		})).toEqual({
			spy: null, volume: 0, mcFast: 1, mcMid: 2, mcSlow: 3, option: 4, orderflow: null,
		});
	});

	it('moves option below SPY when MarketCycle panes are hidden', () => {
		expect(chartPaneLayout({
			showSpy: true, showVolume: false, showMc: false, showOption: true, showOrderflow: false,
		})).toEqual({
			spy: 0, volume: null, mcFast: null, mcMid: null, mcSlow: null, option: 1, orderflow: null,
		});
	});

	it('places volume directly after SPY and before MC panes', () => {
		expect(chartPaneLayout({
			showSpy: true, showVolume: true, showMc: true, showOption: false, showOrderflow: false,
		})).toEqual({
			spy: 0, volume: 1, mcFast: 2, mcMid: 3, mcSlow: 4, option: null, orderflow: null,
		});
	});

	it('volume is null when showVolume is false', () => {
		expect(chartPaneLayout({
			showSpy: true, showVolume: false, showMc: false, showOption: false, showOrderflow: false,
		})).toEqual({
			spy: 0, volume: null, mcFast: null, mcMid: null, mcSlow: null, option: null, orderflow: null,
		});
	});

	it('volume gets pane 0 when spy is hidden and volume is the only visible pane', () => {
		expect(chartPaneLayout({
			showSpy: false, showVolume: true, showMc: false, showOption: false, showOrderflow: false,
		})).toEqual({
			spy: null, volume: 0, mcFast: null, mcMid: null, mcSlow: null, option: null, orderflow: null,
		});
	});

	it('orderflow is slotted after option when both are visible', () => {
		expect(chartPaneLayout({
			showSpy: true, showVolume: false, showMc: false, showOption: true, showOrderflow: true,
		})).toEqual({
			spy: 0, volume: null, mcFast: null, mcMid: null, mcSlow: null, option: 1, orderflow: 2,
		});
	});

	it('orderflow gets pane 0 when it is the only visible pane', () => {
		expect(chartPaneLayout({
			showSpy: false, showVolume: false, showMc: false, showOption: false, showOrderflow: true,
		})).toEqual({
			spy: null, volume: null, mcFast: null, mcMid: null, mcSlow: null, option: null, orderflow: 0,
		});
	});

	it('all seven panes visible produces a contiguous 0-6 range', () => {
		expect(chartPaneLayout({
			showSpy: true, showVolume: true, showMc: true, showOption: true, showOrderflow: true,
		})).toEqual({
			spy: 0, volume: 1, mcFast: 2, mcMid: 3, mcSlow: 4, option: 5, orderflow: 6,
		});
	});
});
