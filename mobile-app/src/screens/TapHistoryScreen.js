import { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { api } from '../api/client.js';
import { Button, Card, Empty, Loading, Message, Screen, Title } from '../components/ui.js';
import { colors } from '../theme/colors.js';

// Dashboard > Card taps: every open of the account's public page -- when, how (card tap / QR / link), card number and
// device kind, 10 per page. The three boxes show the counts for the chosen range and double as filters.
const SOURCES = { nfc: { label: 'Card tap', plural: 'Card taps', color: '#0e9a94' }, qr: { label: 'QR scan', plural: 'QR scans', color: '#4f8ef7' }, link: { label: 'Link', plural: 'Link opens', color: '#d98a0a' } };
const RANGES = [{ days: 7, label: '7 days' }, { days: 30, label: '30 days' }, { days: 365, label: '12 months' }];
const DEVICE_LABEL = { android: 'Android phone', iphone: 'iPhone', desktop: 'Computer', other: 'Other device' };
const PAGE = 10;

const dayKey = (d) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
const timeOf = (iso) => new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
function dayHeading(iso) {
  const d = new Date(iso);
  if (dayKey(d) === dayKey(new Date())) return 'Today';
  if (dayKey(d) === dayKey(new Date(Date.now() - 864e5))) return 'Yesterday';
  return d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
}

export default function TapHistoryScreen() {
  const [source, setSource] = useState('');
  const [days, setDays] = useState(30);
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => { setPage(1); }, [source, days]);

  useEffect(() => {
    let off = false;
    setLoading(true); setError('');
    api.getTapHistory({ days, page, pageSize: PAGE, source })
      .then((r) => !off && setData(r))
      .catch((e) => !off && setError(e.message || 'Could not load history'))
      .finally(() => !off && setLoading(false));
    return () => { off = true; };
  }, [source, days, page]);

  const groups = useMemo(() => {
    const g = [];
    for (const it of data?.items || []) {
      const h = dayHeading(it.at);
      if (!g.length || g[g.length - 1].heading !== h) g.push({ heading: h, rows: [] });
      g[g.length - 1].rows.push(it);
    }
    return g;
  }, [data]);

  const pages = data?.pages || 1;
  const items = data?.items || [];

  return <Screen>
    <Title subtitle="See when and how people opened your profile. History starts from the day this feature went live.">Tap history</Title>
    <View style={styles.chips}>
      {RANGES.map((r) => <Pressable key={r.days} onPress={() => setDays(r.days)} style={[styles.chip, days === r.days && styles.chipOn]}>
        <Text style={[styles.chipText, days === r.days && { color: '#fff' }]}>{r.label}</Text>
      </Pressable>)}
    </View>
    <View style={styles.tiles}>
      {Object.entries(SOURCES).map(([key, s]) => <Pressable key={key} onPress={() => setSource(source === key ? '' : key)} style={[styles.tile, source === key && styles.tileOn]}>
        <Text style={[styles.tileNum, { color: s.color }]}>{data ? data.bySource?.[key] ?? 0 : '–'}</Text>
        <Text style={styles.tileLabel}>{s.plural}</Text>
      </Pressable>)}
    </View>
    <Text style={styles.note}>{source ? `Showing only ${SOURCES[source].plural.toLowerCase()}. Tap the box again to show all.` : 'Tap a box to see only that kind of open.'}</Text>
    <Message>{error}</Message>
    {!data && loading ? <Loading /> : null}
    {data ? <View style={{ gap: 10, opacity: loading ? 0.5 : 1 }}>
      {items.length === 0 ? <Card><Empty>Nothing here yet. When someone taps your card, scans your QR or opens your link, it will show up here.</Empty></Card> : groups.map((g) => <View key={g.heading} style={{ gap: 6 }}>
        <Text style={styles.heading}>{g.heading}</Text>
        <Card style={{ padding: 0 }}>
          {g.rows.map((it, i) => <View key={it.at + it.source} style={[styles.row, i > 0 && styles.rowLine]}>
            <View style={{ flex: 1 }}>
              <Text style={[styles.rowTitle, { color: SOURCES[it.source].color }]}>{SOURCES[it.source].label}{it.cardNumber ? ` · Card #${it.cardNumber}` : ''}</Text>
              <Text style={styles.rowSub}>{DEVICE_LABEL[it.device] || 'Other device'}</Text>
            </View>
            <Text style={styles.time}>{timeOf(it.at)}</Text>
          </View>)}
        </Card>
      </View>)}
      {pages > 1 ? <View style={{ gap: 8 }}>
        <Text style={styles.note}>Showing {(page - 1) * PAGE + 1}–{(page - 1) * PAGE + items.length} of {data.total} · Page {page} of {pages}</Text>
        <View style={styles.pager}>
          <View style={{ flex: 1 }}><Button title="‹ Previous" kind="secondary" disabled={page <= 1 || loading} onPress={() => setPage(page - 1)} /></View>
          <View style={{ flex: 1 }}><Button title="Next ›" kind="secondary" disabled={page >= pages || loading} onPress={() => setPage(page + 1)} /></View>
        </View>
      </View> : null}
    </View> : null}
  </Screen>;
}

const styles = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { borderWidth: 1, borderColor: colors.panelBorder, borderRadius: 999, paddingVertical: 8, paddingHorizontal: 14, backgroundColor: colors.panel },
  chipOn: { backgroundColor: colors.holoCyan, borderColor: colors.holoCyan },
  chipText: { color: colors.text, fontWeight: '700', fontSize: 13 },
  tiles: { flexDirection: 'row', gap: 8 },
  tile: { flex: 1, borderWidth: 2, borderColor: colors.panelBorder, borderRadius: 14, backgroundColor: colors.panel, padding: 12, gap: 2 },
  tileOn: { borderColor: colors.holoCyan, backgroundColor: '#e8f8f6' },
  tileNum: { fontSize: 24, fontWeight: '900' },
  tileLabel: { color: colors.text, fontSize: 12, fontWeight: '700' },
  note: { color: colors.text, opacity: 0.65, fontSize: 12 },
  heading: { color: colors.text, opacity: 0.6, fontSize: 12, fontWeight: '800', textTransform: 'uppercase', marginTop: 4 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 14 },
  rowLine: { borderTopWidth: 1, borderTopColor: colors.panelBorder },
  rowTitle: { fontWeight: '800', fontSize: 14 },
  rowSub: { color: colors.text, opacity: 0.65, fontSize: 12 },
  time: { color: colors.text, fontWeight: '700', fontSize: 13 },
  pager: { flexDirection: 'row', gap: 10 },
});
