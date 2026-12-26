import { useEffect, useState } from 'react';
import { StyleSheet, Text } from 'react-native';
import { api } from '../api/client.js';
import { useCart } from '../cart/CartContext.js';
import PosterTile from '../components/PosterTile.js';
import { Button, Card, Empty, Loading, Message, Screen, Title } from '../components/ui.js';
import { useLikedIds } from '../lib/posterLikes.js';
import { colors } from '../theme/colors.js';

// Menu > Shop & orders > Liked Posters: every Magic Poster and Street Art piece this account has hearted, on the same card as the
// shop (and grouped like the website). Un-hearting one here removes it from the list straight away.
export default function LikedPostersScreen({ navigation }) {
  const cart = useCart();
  const likedIds = useLikedIds();
  const [lists, setLists] = useState({ magic: null, street: null });
  const [error, setError] = useState('');
  const [addedId, setAddedId] = useState('');

  useEffect(() => {
    const keep = (list, kind) => (Array.isArray(list) ? list : []).filter((p) => p.active).map((p) => ({ ...p, kind }));
    api.getPublicMagicArt().then((l) => setLists((s) => ({ ...s, magic: keep(l, 'magic') }))).catch((e) => setError(e.message));
    api.getPublicStreetArtShop().then((l) => setLists((s) => ({ ...s, street: keep(l, 'street') }))).catch(() => setLists((s) => ({ ...s, street: [] })));
  }, []);

  function add(piece) {
    cart.addItem(piece, 1);
    api.trackPosterEvent(piece._id, 'cart');
    setAddedId(piece._id);
    setTimeout(() => setAddedId((id) => (id === piece._id ? '' : id)), 1500);
  }

  const loading = lists.magic === null || lists.street === null;
  const likedMagic = (lists.magic || []).filter((p) => likedIds.has(String(p._id)));
  const likedStreet = (lists.street || []).filter((p) => likedIds.has(String(p._id)));
  const empty = !loading && likedMagic.length + likedStreet.length === 0;
  const tiles = (list, fallback) => list.map((piece, i) => (
    <PosterTile key={piece._id} piece={piece} navigation={navigation} name={piece.name || `${fallback} ${i + 1}`} onAdd={() => add(piece)} added={addedId === piece._id} />
  ));

  return <Screen>
    <Title subtitle="The Magic Posters and Street Art you have hearted. Tap a heart to remove it from this list.">Liked posters</Title>
    <Message>{error}</Message>
    {loading && !error ? <Loading /> : null}
    {empty ? <Card style={{ gap: 10, alignItems: 'center' }}>
      <Empty>You haven't liked any poster yet.</Empty>
      <Button title="Browse Magic Posters" onPress={() => navigation.navigate('Magic Poster')} />
    </Card> : null}
    {likedMagic.length > 0 ? <>
      <Text style={styles.section}>Magic Posters</Text>
      {tiles(likedMagic, 'Art')}
    </> : null}
    {likedStreet.length > 0 ? <>
      <Text style={styles.section}>Street Art</Text>
      {tiles(likedStreet, 'Street Art')}
    </> : null}
  </Screen>;
}

const styles = StyleSheet.create({
  section: { color: colors.text, fontWeight: '800', fontSize: 20, marginTop: 6 },
});
