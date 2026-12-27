import { useEffect, useState } from 'react';
import { Linking, StyleSheet, Text, View } from 'react-native';
import { api } from '../api/client.js';
import { useCart } from '../cart/CartContext.js';
import { TapToPlayMedia } from '../components/Media.js';
import { Badges, LikeButton } from '../components/PosterBits.js';
import { Accordion, Button, Card, Empty, Loading, Message, Screen, Stepper } from '../components/ui.js';
import {
  DELIVERY_NOTE_STRIP, SCAN_STEPS, SET_STEPS, SINGLE_STEPS, STICK_NOTE,
  isSet, onSale, packRows, resolvePageText, totalPieces,
} from '../lib/posters.js';
import { colors } from '../theme/colors.js';

// English first, then the Hindi (Hinglish) line in a quieter style, same as the website.
function Bi({ t, style }) {
  if (!t) return null;
  return <View style={{ gap: 2 }}>
    {t.en ? <Text style={[styles.body, style]}>{t.en}</Text> : null}
    {t.hi ? <Text style={styles.hi}>{t.hi}</Text> : null}
  </View>;
}

function Steps({ steps }) {
  return <View style={{ gap: 12 }}>
    {steps.map((step, i) => <View key={i} style={styles.step}>
      <Text style={styles.stepNo}>{i + 1}</Text>
      <View style={{ flex: 1 }}><Bi t={step} /></View>
    </View>)}
  </View>;
}

// One poster's page (Magic Poster or Street Art): everything comes from the admin's fields for that piece, with the
// built-in wording behind it -- the same page as the website's /magic-art/:id.
export default function PosterDetailScreen({ route, navigation }) {
  const { id, kind = 'magic' } = route.params || {};
  const cart = useCart();
  const [piece, setPiece] = useState(undefined); // undefined = loading, null = not found
  const [shared, setShared] = useState(null);
  const [error, setError] = useState('');
  const [qty, setQty] = useState(1);
  const [added, setAdded] = useState(false);

  useEffect(() => {
    let alive = true;
    const load = kind === 'street' ? api.getPublicStreetArtShop() : api.getPublicMagicArt();
    load.then((list) => {
      if (!alive) return;
      const found = (Array.isArray(list) ? list : []).find((p) => String(p._id) === String(id) && p.active);
      setPiece(found ? { ...found, kind } : null);
      if (found) api.trackPosterEvent(found._id, 'view');
    }).catch((err) => { if (alive) { setError(err.message); setPiece(null); } });
    api.getMagicPosterPage().then((res) => { if (alive) setShared(res?.content || null); }).catch(() => {}); // keep the built-in text
    return () => { alive = false; };
  }, [id, kind]);

  useEffect(() => { if (piece?.name) navigation.setOptions({ title: piece.name }); }, [piece?.name, navigation]);

  if (piece === undefined) return <Screen><Loading /></Screen>;
  if (!piece) return <Screen><Message>{error}</Message><Empty>We couldn't find this poster. It may have been removed.</Empty></Screen>;

  const text = resolvePageText(shared, piece.pageText);
  const set = isSet(piece);
  const rows = packRows(piece);
  const buyable = Boolean(piece.chargeAmount);
  const descriptionText = piece.description ? { en: piece.description, hi: '' } : (set ? text.descriptionSet : text.descriptionSingle);

  function addToCart() {
    cart.addItem(piece, qty);
    api.trackPosterEvent(piece._id, 'cart');
    setAdded(true);
    setTimeout(() => setAdded(false), 1800);
  }

  return <Screen>
    <View>
      <TapToPlayMedia
        withSound
        imageUrl={piece.imageUrl}
        videoUrl={piece.overlays?.[0]?.videoUrl}
        style={{ aspectRatio: piece.imageWidth && piece.imageHeight ? piece.imageWidth / piece.imageHeight : 4 / 5 }}
      />
    </View>

    <View style={{ gap: 10 }}>
      <Badges piece={piece} />
      <View style={styles.titleRow}>
        <Text style={styles.title}>{piece.name || (kind === 'street' ? 'Street Art' : 'Magic Poster')}</Text>
        {kind !== 'street' ? <LikeButton piece={piece} navigation={navigation} /> : null}
      </View>
      {piece.location ? <Text style={styles.hi}>{piece.location}</Text> : null}
      {kind === 'street' && piece.mapUrl ? <Button icon="pin" title="View on map" onPress={() => Linking.openURL(piece.mapUrl)} /> : null}
      {kind !== 'street' && buyable ? <>
        <Text style={styles.price}>
          ₹{piece.chargeAmount}{onSale(piece) ? <Text style={styles.strike}>  ₹{piece.priceAmount}</Text> : null}
        </Text>
        <Bi t={text.deliveryNote} />
        <View style={styles.buy}>
          <Text style={styles.qtyLabel}>{text.quantityLabel.en}{text.quantityLabel.hi ? ` · ${text.quantityLabel.hi}` : ''}</Text>
          <Stepper value={qty} min={1} onChange={setQty} />
        </View>
        <Button icon="cart" title={added ? 'Added ✓' : 'Add to cart'} onPress={addToCart} />
        {cart.totalCount > 0 ? <Button compact kind="secondary" icon="cart" title={`Cart (${cart.totalCount}) · ₹${cart.totalAmount}`} onPress={() => navigation.navigate('Magic Poster Cart')} /> : null}
      </> : null}
    </View>

    {kind !== 'street' ? <Card style={{ gap: 6 }}>
      <Text style={styles.stripTitle}>Order placed  →  At your door</Text>
      <Bi t={DELIVERY_NOTE_STRIP} />
    </Card> : null}

    <Card style={{ gap: 4 }}>
      <Accordion title="Product description" defaultOpen>
        <View style={{ gap: 10 }}>
          <Bi t={descriptionText} />
          {text.bullets.map((b, i) => <View key={i} style={styles.bullet}><Text style={styles.dot}>•</Text><View style={{ flex: 1 }}><Bi t={b} /></View></View>)}
          <Bi t={text.colourNote} style={{ fontSize: 12.5 }} />
        </View>
      </Accordion>
      {kind !== 'street' ? <Accordion title="Packaging"><Bi t={text.packaging} /></Accordion> : null}
      {kind !== 'street' ? <Accordion title="Shipping & delivery"><Bi t={text.shipping} /></Accordion> : null}
    </Card>

    <Card style={{ gap: 10 }}>
      <Text style={styles.eyebrow}>MAGIC CAMERA</Text>
      <Text style={styles.h2}>See it come alive</Text>
      <Steps steps={SCAN_STEPS} />
      <Button icon="magic" title="Open Magic Camera" onPress={() => navigation.navigate('Magic Camera')} />
    </Card>

    {kind !== 'street' ? <View style={{ gap: 10 }}>
      <Text style={styles.h2}>What is in the pack</Text>
      <View style={styles.pack}>
        {rows.map((row, i) => (
          <View key={`${row.label}-${i}`} style={styles.packRow}>
            <View style={styles.packIco}>
              {Array.from({ length: Math.min(Math.max(row.pieces || 1, 1), 6) }, (_, n) => <View key={n} style={styles.panel} />)}
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.packName}>{row.label}</Text>
              {row.size ? <Text style={styles.hi}>{row.size}</Text> : null}
            </View>
            <Text style={styles.packQty}>×{row.quantity || 1}</Text>
          </View>
        ))}
        <View style={[styles.packRow, styles.packTotal]}>
          <Text style={[styles.packName, { flex: 1 }]}>Total pieces</Text>
          <Text style={styles.packQty}>{totalPieces(piece)}</Text>
        </View>
      </View>
    </View> : null}

    {kind !== 'street' ? <View style={{ gap: 10 }}>
      <Text style={styles.h2}>Putting it up</Text>
      <Steps steps={set ? SET_STEPS : SINGLE_STEPS} />
      <View style={styles.note}>
        <Text style={styles.noteTitle}>Not self-adhesive.</Text>
        <Bi t={STICK_NOTE} />
      </View>
    </View> : null}

    {text.faqs.length ? <View style={{ gap: 6 }}>
      <Text style={styles.h2}>Common questions</Text>
      <Card style={{ gap: 4 }}>
        {text.faqs.map((f, i) => <Accordion key={i} title={f.q.en || f.q.hi}>
          {f.q.hi && f.q.en ? <Text style={styles.hi}>{f.q.hi}</Text> : null}
          <Bi t={f.a} />
        </Accordion>)}
      </Card>
    </View> : null}
  </Screen>;
}

const styles = StyleSheet.create({
  titleRow: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 },
  title: { flex: 1, color: colors.text, fontWeight: '800', fontSize: 24, lineHeight: 30 },
  price: { color: colors.holoCyan, fontWeight: '900', fontSize: 26 },
  strike: { color: colors.textDim, fontSize: 15, textDecorationLine: 'line-through', fontWeight: '400' },
  buy: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  qtyLabel: { color: colors.text, fontWeight: '700', fontSize: 14 },
  body: { color: colors.text, lineHeight: 21, fontSize: 14 },
  hi: { color: colors.textDim, lineHeight: 19, fontSize: 12.5 },
  stripTitle: { color: colors.text, fontWeight: '800', fontSize: 13 },
  bullet: { flexDirection: 'row', gap: 8 },
  dot: { color: colors.text, fontSize: 16, lineHeight: 21 },
  eyebrow: { color: colors.textDim, fontWeight: '800', fontSize: 11, letterSpacing: 1.2 },
  h2: { color: colors.text, fontWeight: '800', fontSize: 20, lineHeight: 26 },
  step: { flexDirection: 'row', gap: 12, alignItems: 'flex-start' },
  stepNo: { width: 28, height: 28, borderRadius: 14, backgroundColor: colors.holoCyan, color: '#fff', textAlign: 'center', lineHeight: 28, fontWeight: '800', fontSize: 13, overflow: 'hidden' },
  pack: { borderWidth: 1, borderColor: colors.panelBorder, borderRadius: 14, backgroundColor: colors.panel, overflow: 'hidden' },
  packRow: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, borderBottomWidth: 1, borderBottomColor: colors.panelBorder },
  packTotal: { borderBottomWidth: 0, backgroundColor: colors.panelRaised },
  packIco: { width: 54, flexDirection: 'row', flexWrap: 'wrap', gap: 3 },
  panel: { width: 15, height: 20, borderRadius: 3, backgroundColor: '#c9d6f0', borderWidth: 1, borderColor: colors.holoCyan },
  packName: { color: colors.text, fontWeight: '700', fontSize: 14 },
  packQty: { color: colors.text, fontWeight: '800', fontSize: 14 },
  note: { gap: 4, padding: 14, borderRadius: 12, backgroundColor: '#fff4e5', borderWidth: 1, borderColor: '#f6dcb4' },
  noteTitle: { color: colors.text, fontWeight: '800', fontSize: 14 },
});
