/* global describe, test, expect, jest */
jest.mock('expo-video', () => ({ useVideoPlayer: () => ({}), VideoView: () => null }));
jest.mock('react-native-webview', () => ({ WebView: () => null }));
jest.mock('react-native-qrcode-svg', () => () => null);

const zing = require('../src/native/zing.js');

describe('Zing helpers', () => {
  test('opening a card link records how it was opened (QR scan vs link, or what the link says)', () => {
    const { parseCardTarget } = require('../src/screens/OpenCardScreen.js');
    expect(parseCardTarget('https://huntstag.com/c/ABC?card=2&src=qr')).toEqual({ clientId: 'ABC', cardNumber: '2', src: 'qr' });
    expect(parseCardTarget('https://huntstag.com/c/ABC')).toEqual({ clientId: 'ABC', cardNumber: undefined });
  });

  test('the shared link is the profile page; only a non-main card adds ?card=', () => {
    expect(zing.zingLink('https://huntstag.com', 'abc123', 1, 1)).toBe('https://huntstag.com/c/abc123');
    expect(zing.zingLink('https://huntstag.com/', 'abc123', 2, 1)).toBe('https://huntstag.com/c/abc123?card=2');
    expect(zing.zingLink('https://huntstag.com', 'abc123', null, null)).toBe('https://huntstag.com/c/abc123');
    // src tells the dashboard's tap count how the page was reached
    expect(zing.zingLink('https://huntstag.com', 'abc123', 1, 1, 'nfc')).toBe('https://huntstag.com/c/abc123?src=nfc');
    expect(zing.zingLink('https://huntstag.com', 'abc123', 2, 1, 'qr')).toBe('https://huntstag.com/c/abc123?card=2&src=qr');
  });

  test('without the Android module every call says "not supported" instead of throwing', async () => {
    expect(zing.zingSupported).toBe(false);
    expect((await zing.getZingStatus()).unavailable).toBe(true);
    await expect(zing.startZing('https://huntstag.com/c/x')).rejects.toThrow(/Android app/);
    await expect(zing.stopZing()).resolves.toBe(true);
  });

  test('the menu has Zing Configure directly below Profile Settings, marked Android only; the screen is routed', () => {
    const { MEMBER_MENU } = require('../src/screens/MenuScreen.js');
    const items = MEMBER_MENU.flatMap((g) => g.items);
    const i = items.findIndex((x) => x.name === 'Profile Settings');
    expect(items[i + 1].name).toBe('Zing Configure');
    expect(items[i + 1].androidOnly).toBe(true);
    expect(typeof require('../src/screens/ZingConfigureScreen.js').default).toBe('function');
  });
});
