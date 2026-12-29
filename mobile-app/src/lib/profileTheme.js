// The card page's three accent themes -- the same colours as the website's PublicProfile.css ([data-accent="teal|violet|amber"]):
// accent / accent2 (buttons, highlights), holo (the 3-colour ring and gradient), glows (the four soft radial lights behind the card),
// and the two decoration colours. `swatch` is the dot shown in the theme picker (as on the website).
export const THEMES = [
  { id: 'teal', label: 'HuntsTAG Teal', swatch: '#0d9394', accent: '#0d9394', accent2: '#13aaa5', holo: ['#5eead4', '#13aaa5', '#0d9394'], magenta: '#f472b6',
    glows: [[10, 10, '94,234,212', 0.14, 40], [90, 15, '167,139,250', 0.14, 45], [50, 90, '244,114,182', 0.08, 50], [80, 80, '94,234,212', 0.06, 40]] },
  { id: 'violet', label: 'Royal Violet', swatch: '#7367f0', accent: '#7367f0', accent2: '#9b8ff8', holo: ['#a78bfa', '#7367f0', '#818cf8'], magenta: '#c084fc',
    glows: [[10, 10, '115,103,240', 0.16, 42], [90, 15, '167,139,250', 0.15, 45], [50, 90, '192,132,252', 0.1, 50], [80, 80, '115,103,240', 0.08, 40]] },
  { id: 'amber', label: 'Warm Amber', swatch: '#e58a16', accent: '#f59e0b', accent2: '#ff8a3d', holo: ['#fbbf24', '#f59e0b', '#ea580c'], magenta: '#ef4444',
    glows: [[10, 10, '245,158,11', 0.16, 42], [90, 15, '234,88,12', 0.14, 45], [50, 90, '251,191,36', 0.1, 50], [80, 80, '245,158,11', 0.08, 40]] },
];

export const DEFAULT_THEME = THEMES[0];
export const themeById = (id) => THEMES.find((t) => t.id === id) || DEFAULT_THEME;
