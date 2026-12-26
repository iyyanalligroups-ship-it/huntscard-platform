/* global describe, test, expect */
const posters = require('../src/lib/posters.js');

describe('poster helpers', () => {
  test('badges: own label, automatic ones, then Save', () => {
    const chips = posters.cardBadges({ badgeLabel: ' New ', badgeTone: 'blue', autoBadges: [{ key: 'top', text: 'Top seller', tone: 'dark' }], priceAmount: 400, discountPriceAmount: 200 });
    expect(chips.map((c) => c.text)).toEqual(['New', 'Top seller', 'Save ₹200']);
    expect(chips[2].tone).toBe('green');
    expect(posters.cardBadges({ priceAmount: 400, discountPriceAmount: 200, showSaving: false })).toEqual([]);
    expect(posters.cardBadges({ priceAmount: 400 })).toEqual([]);
  });

  test('pack rows: the admin rows win, a single poster gets one row', () => {
    expect(posters.packRows({ packType: 'single' })[0].label).toBe('Single poster');
    const set = { packType: 'set', packContents: [{ label: 'A', quantity: 2, pieces: 3 }, { label: 'B', quantity: 1, pieces: 1 }] };
    expect(posters.isSet(set)).toBe(true);
    expect(posters.totalPieces(set)).toBe(7);
    expect(posters.totalPieces({})).toBe(1);
  });

  test('page text: own text, then shared, then built-in; lists follow the admin', () => {
    const builtIn = posters.resolvePageText(null, null);
    expect(builtIn.packaging.en).toMatch(/packed carefully/);
    expect(builtIn.faqs.length).toBe(posters.FAQS.length);
    const t = posters.resolvePageText({ packaging: { en: 'Shared' } }, { shipping: { en: 'Own' }, bullets: [{ en: 'One' }], faqs: [] });
    expect(t.packaging.en).toBe('Shared');
    expect(t.shipping.en).toBe('Own');
    expect(t.bullets).toEqual([{ en: 'One' }]);
    expect(t.faqs).toEqual([]);
  });

  test('fixed text has no prices, delivery times or ranking claims', () => {
    const all = JSON.stringify([posters.SCAN_STEPS, posters.SET_STEPS, posters.SINGLE_STEPS, posters.STICK_NOTE, posters.DELIVERY_NOTE_STRIP, posters.FAQS, posters.DEFAULT_PAGE_TEXT]);
    expect(all).not.toMatch(/₹|\b\d+\s*(days?|hours?|hrs?)\b|free shipping|award|\bbest\b/i);
  });

  test('hearts: the visitor id from an account is accepted by the server rule', () => {
    const { visitorIdFor } = require('../src/lib/posterLikes.js');
    expect(visitorIdFor('6a8e8930a8f0dabd56137718')).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    expect(visitorIdFor('')).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
  });
});

jest.mock('expo-video', () => ({ useVideoPlayer: () => ({}), VideoView: () => null }));
jest.mock('react-native-webview', () => ({ WebView: () => null }));

describe('screens load', () => {
  test('gallery, detail and liked screens import and are routed', () => {
    expect(typeof require('../src/screens/PosterDetailScreen.js').default).toBe('function');
    expect(typeof require('../src/screens/LikedPostersScreen.js').default).toBe('function');
    expect(typeof require('../src/screens/MagicArtScreen.js').MagicArtGallery).toBe('function');
    const { MEMBER_MENU } = require('../src/screens/MenuScreen.js');
    expect(MEMBER_MENU.flatMap((g) => g.items.map((i) => i.name))).toContain('Liked Posters');
  });
});
