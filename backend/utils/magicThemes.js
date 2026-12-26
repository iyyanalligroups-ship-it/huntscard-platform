// The look a client can pick for the floating buttons (Call / Portfolio / Social / ...) on their Magic Business Card.
// Purely visual -- the ids here match the CSS in client-app styles.css (`[data-magic-theme="..."]`).
const MAGIC_BUTTON_THEMES = ['classic', 'brand', 'onyx', 'glass', 'ring', 'diamond', 'sticker', 'neon'];
const DEFAULT_MAGIC_BUTTON_THEME = 'classic';
const isMagicButtonTheme = (v) => MAGIC_BUTTON_THEMES.includes(v);
module.exports = { MAGIC_BUTTON_THEMES, DEFAULT_MAGIC_BUTTON_THEME, isMagicButtonTheme };
