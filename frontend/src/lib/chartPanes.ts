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
