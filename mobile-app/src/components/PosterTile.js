import { Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { TapToPlayMedia } from './Media.js';
import { Badges, LikeButton } from './PosterBits.js';
import { isSet, onSale, totalPieces } from '../lib/posters.js';
import { colors } from '../theme/colors.js';

// The poster card, same as the website's (PosterShopCard in client-app/src/pages/MagicArt.jsx): picture with the heart,
// then centred badge, title, sub line, price and a full-width button. Used by Magic Poster, Street Art and Liked posters.
export default function PosterTile({ piece, name, navigation, onAdd, added }) {
  const sale = onSale(piece);
  const openDetail = () => navigation.navigate('Poster Detail', { id: piece._id, kind: piece.kind });
  const button = (label, onPress) => (
    <Pressable onPress={onPress} accessibilityRole="button">
      <LinearGradient colors={['#2196f3', '#0d47a1']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.addBtn}>
        <Text style={styles.addText}>{label}</Text>
      </LinearGradient>
    </Pressable>
  );
  return <View style={styles.tile}>
    <View>
      <TapToPlayMedia imageUrl={piece.imageUrl} videoUrl={piece.overlays?.[0]?.videoUrl} style={{ aspectRatio: 4 / 5 }} />
      {piece.kind !== 'street' ? <LikeButton piece={piece} navigation={navigation} floating /> : null}
    </View>
    <Badges piece={piece} style={styles.badges} />
    {piece.kind === 'street' ? <Text style={styles.name}>{name}</Text> : <Pressable onPress={openDetail}><Text style={styles.name}>{name}</Text></Pressable>}
    {piece.kind === 'street' ? <>
      {piece.location ? <Text style={styles.subLine}>{piece.location}</Text> : null}
      <View style={{ marginTop: 10 }}>{piece.mapUrl ? button('View on map', () => Linking.openURL(piece.mapUrl)) : null}</View>
    </> : <>
    <Text style={styles.subLine}>{isSet(piece) ? `Set of ${totalPieces(piece)} pieces` : 'Single poster'}{piece.location ? ` · ${piece.location}` : ''}</Text>
    {piece.chargeAmount ? <>
      <Text style={styles.price}>{sale ? <Text style={styles.strike}>₹{piece.priceAmount}  </Text> : null}<Text style={styles.priceNow}>₹{piece.chargeAmount}</Text></Text>
      {button(added ? 'Added ✓' : `Add to cart · ₹${piece.chargeAmount}`, onAdd)}
      <Pressable onPress={openDetail} accessibilityRole="button" style={styles.detailBtn}>
        <Text style={styles.detailText}>View details</Text>
      </Pressable>
    </> : <View style={{ marginTop: 10 }}>{button('View details', openDetail)}</View>}
    </>}
  </View>;
}

const styles = StyleSheet.create({
  tile: { alignItems: 'stretch', gap: 6, marginBottom: 18 },
  badges: { justifyContent: 'center', marginTop: 8 },
  name: { color: colors.text, fontWeight: '600', fontSize: 16, textAlign: 'center', marginTop: 6 },
  subLine: { color: colors.textDim, fontSize: 12.5, textAlign: 'center' },
  price: { textAlign: 'center', marginTop: 2, marginBottom: 6 },
  priceNow: { color: '#0d47a1', fontWeight: '800', fontSize: 16 },
  strike: { color: colors.textDim, fontSize: 13, textDecorationLine: 'line-through', fontWeight: '400' },
  addBtn: { minHeight: 46, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12, shadowColor: '#0d47a1', shadowOpacity: 0.25, shadowRadius: 10, shadowOffset: { width: 0, height: 6 }, elevation: 4 },
  detailBtn: { minHeight: 44, alignItems: 'center', justifyContent: 'center', borderWidth: 1.5, borderColor: '#2196f3', marginTop: 8 },
  detailText: { color: '#0d47a1', fontSize: 15, fontWeight: '700' },
  addText: { color: '#fff', fontSize: 15, fontWeight: '700' },
});
