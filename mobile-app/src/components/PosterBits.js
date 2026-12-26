import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Glyph } from './Glyph.js';
import { BADGE_TONES, cardBadges } from '../lib/posters.js';
import { usePosterLike } from '../lib/posterLikes.js';
import { colors } from '../theme/colors.js';

// Coloured chips under a poster picture: the admin's own label, automatic ones, then "Save ₹X".
export function Badges({ piece, style }) {
  const chips = cardBadges(piece);
  if (!chips.length) return null;
  return <View style={[styles.badges, style]}>
    {chips.map((chip) => {
      const [bg, fg] = BADGE_TONES[chip.tone] || BADGE_TONES.gold;
      return <Text key={chip.key} style={[styles.badge, { backgroundColor: bg, color: fg }]}>{chip.text}</Text>;
    })}
  </View>;
}

// The heart + count. A logged-out visitor is sent to the Login screen. `floating` pins it to the corner of a picture.
export function LikeButton({ piece, navigation, floating = false }) {
  const like = usePosterLike(piece, navigation);
  return <Pressable
    onPress={like.toggle}
    accessibilityRole="button"
    accessibilityLabel={like.liked ? 'Remove from liked posters' : 'Like this poster'}
    hitSlop={8}
    style={[styles.like, floating && styles.likeFloating, like.liked && styles.likeOn]}
  >
    <Glyph name="heart" size={16} color={like.liked ? '#e0245e' : '#444'} fill={like.liked ? '#e0245e' : 'none'} />
    {like.count > 0 ? <Text style={[styles.likeText, like.liked && { color: '#e0245e' }]}>{like.count}</Text> : null}
  </Pressable>;
}

const styles = StyleSheet.create({
  badges: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  badge: { fontSize: 10.5, fontWeight: '800', letterSpacing: 0.4, textTransform: 'uppercase', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999, overflow: 'hidden' },
  like: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 11, paddingVertical: 7, borderRadius: 999, backgroundColor: 'rgba(255,255,255,0.95)', borderWidth: 1, borderColor: 'rgba(17,17,17,0.12)' },
  likeFloating: { position: 'absolute', top: 10, right: 10, shadowColor: '#000', shadowOpacity: 0.15, shadowRadius: 6, shadowOffset: { width: 0, height: 2 }, elevation: 3 },
  likeOn: { borderColor: 'rgba(224,36,94,0.35)' },
  likeText: { fontSize: 12.5, fontWeight: '700', color: '#444' },
});
