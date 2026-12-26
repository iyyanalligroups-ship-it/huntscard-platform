import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { api } from '../api/client.js';
import { useCart } from '../cart/CartContext.js';
import { Button, Empty, Loading, Message, Screen, Tabs, Title } from '../components/ui.js';
import PosterTile from '../components/PosterTile.js';
import { colors } from '../theme/colors.js';

export function MagicArtGallery({ navigation, embedded = false }) {
  const cart = useCart();
  const [kind, setKind] = useState('magic'); // 'magic' | 'street'
  const [lists, setLists] = useState({ magic: null, street: null });
  const [error, setError] = useState('');
  const [addedId, setAddedId] = useState('');

  useEffect(() => {
    const keep = (list, k) => (Array.isArray(list) ? list : []).filter((p) => p.active).map((p) => ({ ...p, kind: k }));
    api.getPublicMagicArt().then((list) => setLists((l) => ({ ...l, magic: keep(list, 'magic') }))).catch((err) => setError(err.message));
    api.getPublicStreetArtShop().then((list) => setLists((l) => ({ ...l, street: keep(list, 'street') }))).catch(() => setLists((l) => ({ ...l, street: [] })));
  }, []);
  const pieces = lists[kind];

  function add(piece) {
    cart.addItem(piece, 1);
    api.trackPosterEvent(piece._id, 'cart');
    setAddedId(piece._id);
    setTimeout(() => setAddedId((id) => (id === piece._id ? '' : id)), 1500);
  }

  return <>
    <View style={styles.head}>
      <Text style={styles.sub}>Open Magic Camera -- no login needed -- and point it at one of the images below to see it come alive.</Text>
      {cart.totalCount > 0 ? <Button compact kind="secondary" icon="cart" title={`Cart (${cart.totalCount}) · ₹${cart.totalAmount}`} onPress={() => navigation.navigate('Magic Poster Cart')} style={{ alignSelf: 'flex-start' }} /> : null}
      <Button compact icon="magic" title="Open Magic Camera" onPress={() => navigation.navigate('Magic Camera')} style={{ alignSelf: 'flex-start' }} />
    </View>
    <Tabs value={kind} onChange={setKind} tabs={[{ key: 'magic', label: 'Magic Poster' }, { key: 'street', label: 'Street Art' }]} />
    <Message>{error}</Message>
    {!pieces && !error ? <Loading /> : null}
    {pieces && pieces.length === 0 ? <Empty>{kind === 'street' ? 'No Street Art for sale yet — check back soon.' : 'Nothing here yet — check back soon.'}</Empty> : null}
    {pieces?.map((piece, i) => (
      <PosterTile key={piece._id} piece={piece} navigation={navigation} name={piece.name || `${kind === 'street' ? 'Street Art' : 'Art'} ${i + 1}`} onAdd={() => add(piece)} added={addedId === piece._id} />
    ))}
  </>;
}

export default function MagicArtScreen({ navigation }) {
  return <Screen>
    <Title>Magic Poster</Title>
    <MagicArtGallery navigation={navigation} />
  </Screen>;
}

const styles = StyleSheet.create({
  head: { gap: 10 }, sub: { color: colors.textDim, lineHeight: 20, fontSize: 13 },
});
