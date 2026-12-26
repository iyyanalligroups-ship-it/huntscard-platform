const test = require('node:test');
const assert = require('node:assert/strict');
const { MAGIC_BUTTON_THEMES, DEFAULT_MAGIC_BUTTON_THEME, isMagicButtonTheme } = require('../utils/magicThemes');

test('themes: the default is one of the list and unknown names are refused', () => {
  assert.ok(MAGIC_BUTTON_THEMES.includes(DEFAULT_MAGIC_BUTTON_THEME));
  assert.equal(isMagicButtonTheme('neon'), true);
  assert.equal(isMagicButtonTheme('<script>'), false);
  assert.equal(isMagicButtonTheme(undefined), false);
  assert.equal(new Set(MAGIC_BUTTON_THEMES).size, MAGIC_BUTTON_THEMES.length);
});
