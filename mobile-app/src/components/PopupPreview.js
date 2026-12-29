import Svg, { Circle, Defs, G, Line, LinearGradient, Path, Rect, Stop, Text as SvgText } from 'react-native-svg';

// Little phone pictures of the two incoming-call popups (kind = 'classic' | 'full'). Same drawing as the website's
// client-app/src/components/PopupPreview.jsx, so the choice looks identical in both places.
export default function PopupPreview({ kind = 'classic', height = 170 }) {
  const full = kind === 'full';
  const id = `pp-${kind}`;
  const t = (x, y, size, fill, text, extra = {}) => <SvgText x={x} y={y} fontSize={size} fill={fill} textAnchor="middle" {...extra}>{text}</SvgText>;
  return (
    <Svg viewBox="0 0 120 210" height={height} width={(height * 120) / 210}>
      <Defs>
        <LinearGradient id={`${id}-bg`} x1="0" y1="0" x2="0" y2="1">
          {full ? <><Stop offset="0" stopColor="#1d4fb8" /><Stop offset="1" stopColor="#08142f" /></> : <><Stop offset="0" stopColor="#3a3a44" /><Stop offset="1" stopColor="#16161c" /></>}
        </LinearGradient>
      </Defs>
      <Rect x="4" y="2" width="112" height="206" rx="16" fill="#0b1220" stroke="#2a3550" strokeWidth="2" />
      <Rect x="9" y="7" width="102" height="196" rx="12" fill={`url(#${id}-bg)`} />
      <Rect x="48" y="10" width="24" height="4" rx="2" fill="#0b1220" />
      {full ? (
        <G>
          {t(60, 27, 6, '#a9bbe0', 'Incoming call · HuntsTAG ID')}
          <Circle cx="60" cy="56" r="21" fill="#1565ff" opacity="0.35" />
          <Circle cx="60" cy="56" r="17" fill="#1565ff" />
          {t(60, 61, 13, '#fff', 'PS', { fontWeight: '800' })}
          {t(60, 92, 10, '#fff', 'Priya Sharma', { fontWeight: '800' })}
          {t(60, 102, 6, '#a9bbe0', '+91 98XXX XXXXX')}
          <Rect x="24" y="110" width="72" height="14" rx="7" fill="#eef4ff" />
          {t(60, 119.5, 6.5, '#1565ff', 'View Profile', { fontWeight: '700' })}
          <Rect x="16" y="130" width="27" height="11" rx="5.5" fill="#16a34a" />{t(29.5, 137.6, 5.5, '#fff', 'Call', { fontWeight: '700' })}
          <Rect x="46.5" y="130" width="27" height="11" rx="5.5" fill="#ffffff" opacity="0.22" />{t(60, 137.6, 5.5, '#fff', 'Message', { fontWeight: '700' })}
          <Rect x="77" y="130" width="27" height="11" rx="5.5" fill="#25d366" />{t(90.5, 137.6, 5, '#fff', 'WhatsApp', { fontWeight: '700' })}
          <Line x1="14" y1="152" x2="106" y2="152" stroke="#ffffff" strokeOpacity="0.15" strokeDasharray="2 2" />
          <Circle cx="36" cy="180" r="11" fill="#ef4444" /><Path d="M31 175l10 10M41 175l-10 10" stroke="#fff" strokeWidth="2" strokeLinecap="round" />
          <Circle cx="84" cy="180" r="11" fill="#22c55e" /><Path d="M80 184c3-1 5-4 6-8l3 2c-1 5-4 8-9 8z" fill="#fff" />
        </G>
      ) : (
        <G>
          <Rect x="14" y="19" width="92" height="52" rx="10" fill="#101820" stroke="#2c3a4a" />
          <Circle cx="29" cy="35" r="9" fill="#1565ff" />{t(29, 38, 7, '#fff', 'PS', { fontWeight: '800' })}
          <SvgText x="43" y="33" fontSize="8" fontWeight="800" fill="#fff">Priya Sharma</SvgText>
          <SvgText x="43" y="42" fontSize="5" fill="#9fe8e0">HuntsTAG member</SvgText>
          {t(99, 31, 8, '#fff', '✕')}
          <Rect x="20" y="52" width="24" height="12" rx="6" fill="#16a34a" />{t(32, 60.4, 5.5, '#fff', 'Call', { fontWeight: '700' })}
          <Rect x="48" y="52" width="24" height="12" rx="6" fill="#ffffff" opacity="0.22" />{t(60, 60.4, 5.5, '#fff', 'Message', { fontWeight: '700' })}
          <Rect x="76" y="52" width="24" height="12" rx="6" fill="#25d366" />{t(88, 60.4, 5, '#fff', 'WhatsApp', { fontWeight: '700' })}
          <Circle cx="60" cy="112" r="17" fill="#6b7280" /><Circle cx="60" cy="107" r="6" fill="#9ca3af" /><Path d="M47 123c2-8 24-8 26 0z" fill="#9ca3af" />
          {t(60, 144, 6.5, '#cbd5e1', 'INCOMING CALL')}
          {t(60, 154, 7, '#e5e7eb', '+91 98765 43210', { fontWeight: '700' })}
          <Circle cx="36" cy="182" r="11" fill="#22c55e" /><Path d="M32 186c3-1 5-4 6-8l3 2c-1 5-4 8-9 8z" fill="#fff" />
          <Circle cx="84" cy="182" r="11" fill="#ef4444" /><Path d="M79 177l10 10M89 177l-10 10" stroke="#fff" strokeWidth="2" strokeLinecap="round" />
        </G>
      )}
    </Svg>
  );
}
