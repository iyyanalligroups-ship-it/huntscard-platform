import { useEffect, useRef, useState } from 'react';

// The number between a control's - and + buttons, typeable: type a value and press Enter (or click away) to apply it. `onSet`
// gets the typed number; the caller clamps it with the same rules the +/- buttons use. Escape or a non-number puts the old value back.
export default function StepValueInput({ value, suffix = '', decimals = 0, onSet, label }) {
  const show = (v) => (decimals ? Number(v).toFixed(decimals) : String(Math.round(v)));
  const [text, setText] = useState(show(value));
  const [editing, setEditing] = useState(false);
  const cancelled = useRef(false);
  useEffect(() => { if (!editing) setText(show(value)); }, [value, editing]); // eslint-disable-line react-hooks/exhaustive-deps

  // Only a number can be typed: digits, one leading minus, and one dot when the control has decimals.
  function clean(raw) {
    let t = String(raw).replace(decimals ? /[^0-9.-]/g : /[^0-9-]/g, '');
    const neg = t.startsWith('-');
    t = t.replace(/-/g, '');
    if (decimals) { const i = t.indexOf('.'); if (i >= 0) t = t.slice(0, i + 1) + t.slice(i + 1).replace(/\./g, ''); }
    return (neg ? '-' : '') + t;
  }

  function commit() {
    setEditing(false);
    if (cancelled.current) { cancelled.current = false; setText(show(value)); return; }
    const n = Number(String(text).replace(/[^0-9.+-]/g, ''));
    if (text.trim() === '' || !Number.isFinite(n)) { setText(show(value)); return; }
    if (n !== Number(value)) onSet(n);
    else setText(show(value));
  }

  return (
    <span className="mbc-step-input-wrap">
      <input
        className="mbc-step-input"
        type="text"
        inputMode="decimal"
        aria-label={label ? `${label} value` : 'Value'}
        value={text}
        onFocus={(e) => { setEditing(true); e.target.select(); }}
        onChange={(e) => setText(clean(e.target.value))}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
          if (e.key === 'Escape') { cancelled.current = true; e.currentTarget.blur(); }
        }}
      />
      {suffix ? <span className="mbc-step-suffix">{suffix}</span> : null}
    </span>
  );
}
