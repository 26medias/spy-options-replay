import { useStorage } from '@vueuse/core';
import { todayISO } from '../lib/time';

export type Timeframe = 'minute' | 'daily';
export type ContractType = 'call' | 'put';

export interface Settings {
    date: string;
    timeframe: Timeframe;
    ctype: ContractType;
}

const DEFAULTS: Settings = {
    date: todayISO(),
    timeframe: 'minute',
    ctype: 'call',
};

export function useSettings() {
    // useStorage gives us a reactive ref auto-synced to localStorage.
    return useStorage<Settings>('findata.settings', DEFAULTS, localStorage, {
        mergeDefaults: true, // restore any missing fields when loading older shapes
    });
}
