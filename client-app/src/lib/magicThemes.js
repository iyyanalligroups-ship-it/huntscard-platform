// Looks a client can give the floating buttons on their Magic Business Card. The ids match backend/utils/magicThemes.js and the
// `.mp-<id>` rules in styles.css. `classic` is the original blue text pill; every other theme is icon-only (logo, no text),
// and Social becomes one button per platform (Instagram, X, WhatsApp, ...).
export const MAGIC_THEMES = [
  { id: 'classic', label: 'Classic (with text)' },
  { id: 'brand', label: 'Brand Colour' },
  { id: 'onyx', label: 'Black Gloss' },
  { id: 'glass', label: 'Glass Tile' },
  { id: 'ring', label: 'Soft Ring' },
  { id: 'diamond', label: 'Diamond' },
  { id: 'sticker', label: 'Sticker' },
  { id: 'neon', label: 'Neon Ring' },
];

export const isMagicTheme = (id) => MAGIC_THEMES.some((t) => t.id === id);
export const themeOf = (id) => (isMagicTheme(id) ? id : 'classic');
export const isIconTheme = (id) => themeOf(id) !== 'classic';

// className for a button in the given theme.
export const pillClass = (id) => `magic-pill-btn mp-${themeOf(id)}${isIconTheme(id) ? ' mp-icon' : ''}`;
