/* global describe, test, expect, jest */
import { act, create } from 'react-test-renderer';

jest.mock('expo-video', () => ({ useVideoPlayer: () => ({}), VideoView: () => null }));
jest.mock('react-native-webview', () => ({ WebView: () => null }));

const ribbon = require('../src/components/TopRibbon.js');
const TopRibbon = ribbon.default;

function texts(node, out = []) {
  if (typeof node === 'string') out.push(node);
  else if (node && node.children) node.children.forEach((c) => texts(c, out));
  return out;
}

describe('top ribbon', () => {
  test('built-in lines until the admin saves their own; off when switched off', () => {
    expect(ribbon.ribbonLines({ enabled: true })).toEqual(ribbon.BUILT_IN_LINES);
    expect(ribbon.ribbonLines({ enabled: true, items: ['Hello'] })).toEqual(['Hello']);
    expect(ribbon.ribbonLines({ enabled: false, items: ['Hello'] })).toBeNull();
    expect(ribbon.ribbonLines({ enabled: true, items: [] })).toBeNull();
  });

  test('built-in lines have no prices, delivery times, address or phone', () => {
    expect(JSON.stringify(ribbon.BUILT_IN_LINES)).not.toMatch(/₹|\b\d+\s*(days?|hours?|hrs?)\b|free shipping|award|\bbest\b/i);
  });

  test('the ribbon renders every line (twice, so the loop has no gap)', () => {
    let tree;
    act(() => { tree = create(<TopRibbon lines={['One line', 'Another line']} speed="fast" />); });
    const all = texts(tree.toJSON());
    expect(all.filter((t) => t === 'One line').length).toBeGreaterThanOrEqual(2);
    expect(all).toContain('Another line');
    act(() => tree.unmount());
  });
});
