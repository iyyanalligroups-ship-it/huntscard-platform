import { PillFace, pillVars } from '../lib/brandIcons.jsx';
import { MAGIC_THEMES, pillClass, themeOf } from '../lib/magicThemes.js';

// The "Button style" tiles, shared by the Magic Business Card page and the AR Layout page.
export default function MagicThemePicker({ value, onChoose, disabled }) {
  const current = themeOf(value);
  return (
    <div className="magic-theme-grid" role="radiogroup" aria-label="Button style">
      {MAGIC_THEMES.map((t) => {
        const on = current === t.id;
        return (
          <button key={t.id} type="button" role="radio" aria-checked={on} className={`magic-theme-tile${on ? ' on' : ''}`} disabled={disabled} onClick={() => onChoose(t.id)}>
            <span className="magic-pill-group">
              {(t.id === 'classic' ? [['contact', 'Call'], ['social', 'Social']] : [['instagram', 'Instagram'], ['whatsapp', 'WhatsApp'], ['contact', 'Call']]).map(([k, l]) => (
                <span key={k} className={pillClass(t.id)} style={pillVars(k)}>
                  <PillFace kind={k} label={l} classic={t.id === 'classic'} />
                </span>
              ))}
            </span>
            <span className="magic-theme-name">{t.label}</span>
            <span className="magic-theme-check">{on ? '✓ In use' : ''}</span>
          </button>
        );
      })}
    </div>
  );
}
