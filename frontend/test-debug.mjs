import { chartPaneLayout } from './src/lib/chartPanes.ts';

const result = chartPaneLayout({
  showSpy: true,
  showVolume: true,
  showMc: true,
  showOption: true,
  showOrderflow: false
});

console.log('Actual result:');
console.log(JSON.stringify(result, null, 2));
console.log('');
console.log('Expected result:');
console.log(JSON.stringify({
  spy: 0, volume: 1, mcFast: 2, mcMid: 3, mcSlow: 4, option: 5, orderflow: null
}, null, 2));
console.log('');
console.log('Match:', JSON.stringify(result) === JSON.stringify({
  spy: 0, volume: 1, mcFast: 2, mcMid: 3, mcSlow: 4, option: 5, orderflow: null
}));
