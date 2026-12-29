import { StyleSheet, View } from 'react-native';
import Svg, { Circle, Defs, LinearGradient, RadialGradient, Rect, Stop } from 'react-native-svg';

// What sits behind the card page, like the website: the dark base with four soft accent-coloured lights, plus the two faint dashed
// vector shapes (a circle and a rounded square) in the corners. Changes colour with the chosen theme.
export default function ProfileBackdrop({ theme }) {
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <Svg width="100%" height="100%">
        <Defs>
          {theme.glows.map(([x, y, rgb, a, r], i) => (
            <RadialGradient key={i} id={`glow${i}`} cx={`${x}%`} cy={`${y}%`} r={`${r * 1.4}%`} gradientUnits="objectBoundingBox">
              <Stop offset="0" stopColor={`rgb(${rgb})`} stopOpacity={a} />
              <Stop offset="1" stopColor={`rgb(${rgb})`} stopOpacity={0} />
            </RadialGradient>
          ))}
        </Defs>
        {theme.glows.map((_, i) => <Rect key={i} x="0" y="0" width="100%" height="100%" fill={`url(#glow${i})`} />)}
      </Svg>
      {/* the two decorative shapes, as on the website (opacity .18) */}
      <Svg style={{ position: 'absolute', top: '8%', left: '4%', opacity: 0.18 }} width={150} height={150} viewBox="0 0 200 200">
        <Defs><LinearGradient id="vec1" x1="0" y1="0" x2="1" y2="1"><Stop offset="0" stopColor={theme.accent} /><Stop offset="1" stopColor={theme.accent2} /></LinearGradient></Defs>
        <Circle cx="100" cy="100" r="80" stroke="url(#vec1)" strokeWidth="1.5" strokeDasharray="6 6" fill="none" />
        <Circle cx="100" cy="100" r="50" stroke="url(#vec1)" strokeWidth="1" fill="none" />
      </Svg>
      <Svg style={{ position: 'absolute', bottom: '10%', right: '3%', opacity: 0.18 }} width={170} height={170} viewBox="0 0 240 240">
        <Defs><LinearGradient id="vec2" x1="0" y1="0" x2="1" y2="1"><Stop offset="0" stopColor={theme.accent2} /><Stop offset="1" stopColor={theme.magenta} /></LinearGradient></Defs>
        <Rect x="20" y="20" width="200" height="200" rx="30" stroke="url(#vec2)" strokeWidth="1.5" strokeDasharray="8 8" fill="none" />
        <Rect x="50" y="50" width="140" height="140" rx="20" stroke="url(#vec2)" strokeWidth="1" fill="none" />
      </Svg>
    </View>
  );
}
