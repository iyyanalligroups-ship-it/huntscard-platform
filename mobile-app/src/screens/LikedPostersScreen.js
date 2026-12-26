import { useEffect, useState } from 'react';
import { Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { api, resolveAssetUrl } from '../api/client.js';
import { Badges, LikeButton } from '../components/PosterBits.js';
import { Button, Card, Empty, Loading, Message, Screen, Title } from '../components/ui.js';
import { useLikedIds } from '../lib/posterLikes.js';
import { colors } from '../theme/colors.js';

// Menu > Shop & orders > Liked Posters: every Magic Poster and Street Art piece this account has hearted. Un-hearting
// one here removes it from the list straight away.
export default function LikedPostersScreen({ navigation }) {
  const likedIds = useLikedIds();
  const [lists, setLists] = useState({ magic: null, street: null });
  const [error, setError] = useState('');

  useEffect(() => {
    const keep = (list, kind) => (Array.isArray(list) ? list : []).filter((p) => p.active).map((p) => ({ ...p, kind }));
    api.getPublicMagicArt().then((l) => setLists((s) => ({ ...s, magic: keep(l, 'magic') }))).catch((e) => setError(e.message));
    api.getPublicStreetArtShop().then((l) => setLists((s) => ({ ...s, street: keep(l, 'street') }))).catch(() => setLists((s) => ({ ...s, street: [] })));
  }, []);

  const loading = lists.magic === null || lists.street === null;
  const liked = [...(lists.magic || []), ...(lists.street || [])].filter((p) => likedIds.has(String(p._id)));

  return <Screen>
    <Title subtitle="The Magic Posters and Street Art you have hearted. Tap a heart to remove it from this list.">Liked posters</Title>
    <Message>{error}</Message>
    {loading && !error ? <Loading /> : null}
    {!loading && liked.length === 0 ? <Card style={{ gap: 10, alignItems: 'center' }}>
      <Empty>You haven't liked any poster yet.</Empty>
      <Button title="Browse Magic Posters" onPress={() => navigation.navigate('Magic Poster')} />
    </Card> : null}
    {liked.map((piece) => <Card key={piece._id} style={{ gap: 10 }}>
      <Pressable onPress={() => navigation.navigate('Poster Detail', { id: piece._id, kind: piece.kind })} style={{ gap: 10 }}>
        <View>
          {piece.imageUrl ? <Image source={{ uri: resolveAssetUrl(piece.imageUrl) }} style={[styles.img, { aspectRatio: piece.imageWidth && piece.imageHeight ? piece.imageWidth / piece.imageHeight : 4 / 5 }]} resizeMode="cover" /> : null}
          <LikeButton piece={piece} navigation={navigation} floating />
        </View>
        <Badges piece={piece} />
        <Text style={styles.name}>{piece.name || (piece.kind === 'street' ? 'Street Art' : 'Magic Poster')}</Text>
        {piece.chargeAmount ? <Text style={styles.price}>₹{piece.chargeAmount}</Text> : null}
      </Pressable>
    </Card>)}
  </Screen>;
}

const styles = StyleSheet.create({
  img: { width: '100%', borderRadius: 12, backgroundColor: colors.panelRaised },
  name: { color: colors.text, fontWeight: '800', fontSize: 18 },
  price: { color: colors.holoCyan, fontWeight: '900', fontSize: 16 },
});
